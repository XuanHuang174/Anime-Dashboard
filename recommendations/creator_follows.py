"""Private follows, strict portable backup, and shared owner-lock ordering."""
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound
from anime.curations import MISSING, lock_owner
from .creator_models import CreatorFollow, CreatorFollowState

CONTRACT = 'creators.follows.v1'
MAX_FOLLOWS = 1000


class FollowChanged(APIException):
    status_code = 409
    default_detail = {'code': 'creator_follows_changed', 'detail': '关注列表已变化，请重新读取后再操作。'}


class StrictSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if not isinstance(data, dict) or set(data) - set(self.fields):
            raise serializers.ValidationError({'non_field_errors': ['包含未知字段或格式无效。']})
        return super().to_internal_value(data)


class StrictInteger(serializers.IntegerField):
    def to_internal_value(self, data):
        if type(data) is not int:
            raise serializers.ValidationError('必须为整数。')
        return super().to_internal_value(data)


class StrictBoolean(serializers.BooleanField):
    def to_internal_value(self, data):
        if type(data) is not bool:
            raise serializers.ValidationError('必须为布尔值。')
        return data


class NoteField(serializers.CharField):
    def to_internal_value(self, data):
        if not isinstance(data, str):
            raise serializers.ValidationError('备注必须为文本。')
        return super().to_internal_value(data)


class FollowFields(StrictSerializer):
    kind = serializers.ChoiceField(choices=('voice_actor', 'studio'))
    person_id = StrictInteger(min_value=1, max_value=2147483647)
    note = NoteField(max_length=2000, allow_blank=True, trim_whitespace=False, default='')
    pinned = StrictBoolean(default=False)


class FollowMutation(StrictSerializer):
    revision = StrictInteger(min_value=0, max_value=9223372036854775807)
    note = NoteField(max_length=2000, allow_blank=True, trim_whitespace=False, required=False)
    pinned = StrictBoolean(required=False)


def version(user):
    return CreatorFollowState.objects.filter(user=user).values_list('revision', flat=True).first() or 0


def serialize(row):
    # No public names, portraits, biographies or work evidence cached privately.
    return {k: getattr(row, k) for k in ('kind', 'person_id', 'note', 'pinned', 'created_at', 'updated_at')}


def export_backup(user):
    from .creator_activity import preference
    return {'version': 1, 'items': list(CreatorFollow.objects.filter(user=user).order_by('kind', 'person_id').values('kind', 'person_id', 'note', 'pinned')),
            'activity_preferences': {'notifications_enabled': preference(user)['notifications_enabled']}}


def validate_backup(raw):
    if raw is MISSING:
        return MISSING
    if (not isinstance(raw, dict) or not {'version', 'items'} <= set(raw) or set(raw) - {'version', 'items', 'activity_preferences'}
            or type(raw['version']) is not int or raw['version'] != 1):
        raise serializers.ValidationError({'creator_follows': '关注备份格式或版本无效。'})
    rows = raw['items']
    if not isinstance(rows, list) or len(rows) > MAX_FOLLOWS:
        raise serializers.ValidationError({'creator_follows': '关注数量不能超过 1000。'})
    check = FollowFields(data=rows, many=True)
    check.is_valid(raise_exception=True)
    values = check.validated_data
    keys = [(r['kind'], r['person_id']) for r in values]
    if len(keys) != len(set(keys)):
        raise serializers.ValidationError({'creator_follows': '关注备份包含重复身份。'})
    result = {'version': 1, 'items': sorted(values, key=lambda r: (r['kind'], r['person_id']))}
    if 'activity_preferences' in raw:
        value = raw['activity_preferences']
        if not isinstance(value, dict) or set(value) != {'notifications_enabled'} or type(value['notifications_enabled']) is not bool:
            raise serializers.ValidationError({'creator_follows': '关注通知设置必须为明确的布尔值。'})
        result['activity_preferences'] = dict(value)
    return result


def restore_impact(user, backup):
    current = {(r['kind'], r['person_id']): r for r in export_backup(user)['items']}
    if backup is MISSING:
        return {'mode': 'preserve', 'preserved': len(current), 'incoming': 0, 'added': 0, 'removed': 0, 'changed': 0}
    incoming = {(r['kind'], r['person_id']): r for r in backup['items']}
    result = {'mode': 'replace', 'preserved': 0, 'incoming': len(incoming),
            'added': len(incoming.keys() - current.keys()), 'removed': len(current.keys() - incoming.keys()),
            'changed': sum(incoming[k] != current[k] for k in incoming.keys() & current.keys())}
    if 'activity_preferences' in backup:
        result['notifications_enabled'] = backup['activity_preferences']['notifications_enabled']
    return result


def apply_restore(user, backup):
    """Called only inside whole-journal restore's transaction with its owner lock."""
    if backup is MISSING:
        return
    desired = {(r['kind'], r['person_id']): r for r in backup['items']}
    for row in CreatorFollow.objects.filter(user=user):
        data = desired.pop((row.kind, row.person_id), None)
        if data is None:
            row.delete()
        elif row.note != data['note'] or row.pinned != data['pinned']:
            row.note, row.pinned = data['note'], data['pinned']
            row.save(update_fields=('note', 'pinned', 'updated_at'))
    CreatorFollow.objects.bulk_create([CreatorFollow(user=user, **r) for r in desired.values()])
    state, _ = CreatorFollowState.objects.get_or_create(user=user)
    state.revision += 1
    state.save(update_fields=('revision',))
    from .creator_activity import reset_follow_baselines
    reset_follow_baselines(user, preferences=backup.get('activity_preferences'))


@transaction.atomic
def mutate(user, kind, person_id, raw, *, action, qualify=None):
    check = FollowMutation(data=raw)
    check.is_valid(raise_exception=True)
    data = check.validated_data
    if action == 'delete' and set(data) != {'revision'}:
        raise serializers.ValidationError('取消关注只接受 revision。')
    lock_owner(user)
    state, _ = CreatorFollowState.objects.get_or_create(user=user)
    if state.revision != data['revision']:
        raise FollowChanged()
    row = CreatorFollow.objects.filter(user=user, kind=kind, person_id=person_id).first()
    if action == 'create':
        qualify()
        if row is None:
            if CreatorFollow.objects.filter(user=user).count() >= MAX_FOLLOWS:
                raise serializers.ValidationError('最多关注 1000 位创作者或公司。')
            from .creator_activity import head
            row = CreatorFollow(user=user, kind=kind, person_id=person_id, activity_after=head())
    elif row is None:
        raise NotFound('未关注此创作者或公司。')
    changed = row.pk is None or any(getattr(row, k) != data[k] for k in ('note', 'pinned') if k in data)
    if action == 'delete':
        row.delete()
        from .creator_activity import State, quiet
        activity = State.objects.filter(user=user).first()
        if activity:
            quiet(activity); activity.save()
        changed = True
    elif changed:
        for key in ('note', 'pinned'):
            if key in data:
                setattr(row, key, data[key])
        row.save()
    if changed:
        state.revision += 1
        state.save(update_fields=('revision',))
    return {'contract_version': CONTRACT, 'revision': state.revision, 'follow': None if action == 'delete' else serialize(row)}
