from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import MethodNotAllowed, NotFound, ValidationError
from rest_framework.response import Response
from anime.throttles import AccountRateThrottle, LoggedScopedRateThrottle
from anime.curations import lock_owner
from .views import OwnRecommendationAPIView
from .credits_views import CreditsView
from .credits_api_contract import KINDS, StrictQuery, require_access
from .content_scope import ensure_scope
from . import creator_follows as follows, creator_profiles as profiles
from .creator_models import CreatorFollow, CreatorProfile
from . import creator_workspace as workspace
from .credits_api_contract import CreditsChanged
from .creator_refresh import stamp


class CreatorProfileView(CreditsView):
    def get(self, request, kind, person_id):
        self.query(request)
        def operation():
            result = profiles.profile(request.user, request.content_scope, kind, person_id)
            expected = CreatorProfile.objects.filter(pk=person_id).values_list('revision', flat=True).first()
            self.private_guard = lambda: CreatorProfile.objects.filter(pk=person_id).values_list('revision', flat=True).first() == expected
            return result
        return self.execute(request, operation)


class CreatorFollowCreateView(CreditsView):
    throttle_scope = 'recommendation_write'

    def post(self, request, kind, person_id):
        self.query(request)
        def qualify():
            require_access(request.user, kind)
            ensure_scope(request.user, request.content_scope)
            profiles.credits_read.entity(request.content_scope, kind, person_id)
        return Response(follows.mutate(request.user, kind, person_id, request.data, action='create', qualify=qualify))


class FollowQuery(StrictQuery):
    page = serializers.IntegerField(min_value=1, max_value=1000, default=1)
    revision = serializers.IntegerField(min_value=0, max_value=9223372036854775807, required=False)
    kind = serializers.ChoiceField(choices=KINDS, required=False)
    pinned = serializers.ChoiceField(choices=('true', 'false'), required=False)


class FollowWorkspaceQuery(FollowQuery):
    q = serializers.CharField(max_length=100, required=False)


class CreatorWorkspaceView(CreditsView):
    def get(self, request, kind, person_id):
        self.query(request)
        session = self.session(request)
        def operation():
            result = workspace.workspace(request.user, request.content_scope, kind, person_id, session)
            result.update(stamp(request.user, request.content_scope, 'entity', session, kind, person_id))
            expected = (workspace.private_revision(request.user, request.content_scope, session), result['profile']['revision'])
            self.private_guard = lambda: (workspace.private_revision(request.user, request.content_scope, session),
                CreatorProfile.objects.filter(pk=person_id).values_list('revision', flat=True).first() or 0) == expected
            return result
        return self.execute(request, operation)


class CreatorFollowsWorkspaceView(OwnRecommendationAPIView):
    scoped = True
    throttle_classes = (AccountRateThrottle, LoggedScopedRateThrottle)
    throttle_scope = 'recommendation_read'

    def get(self, request):
        check = FollowWorkspaceQuery(data=self.query_params(request))
        check.is_valid(raise_exception=True)
        expected = None
        def operation():
            nonlocal expected
            expected = workspace.follow_revision(request.user)
            data = workspace.follow_workspace(request.user, request.content_scope, check.validated_data)
            data.update(stamp(request.user, request.content_scope, 'follows'))
            if 'revision' in check.validated_data and data['revision'] != check.validated_data['revision']:
                raise follows.FollowChanged()
            data['content_scope_context'] = dict(request.content_scope)
            return data
        result = profiles.credits_read.read(operation)
        if expected != workspace.follow_revision(request.user):
            raise CreditsChanged()
        return Response(result)


class CreatorRefreshView(CreatorFollowsWorkspaceView):
    def get(self, request):
        class Query(StrictQuery):
            mode = serializers.ChoiceField(choices=('entity', 'follows', 'activity'))
            kind = serializers.ChoiceField(choices=KINDS, required=False)
            person_id = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)
        check = Query(data=self.query_params(request)); check.is_valid(raise_exception=True)
        data = check.validated_data
        if data['mode'] == 'entity':
            if not {'kind', 'person_id'}.issubset(data):
                raise ValidationError('请明确选择创作者。')
            require_access(request.user, data['kind'])
        elif set(data) != {'mode'}:
            raise ValidationError('刷新检查包含不适用的条件。')
        result = profiles.credits_read.read(lambda: stamp(request.user, request.content_scope,
            **data, session=CreditsView.session(self, request)))
        if data['mode'] == 'entity': require_access(request.user, data['kind'])
        if result != stamp(request.user, request.content_scope, **data, session=CreditsView.session(self, request)):
            raise CreditsChanged()
        return Response({'contract_version': 'creators.refresh.v1', **result})


class PrivateCreatorFollowView(OwnRecommendationAPIView):
    """Available even when public Credits have expired or rollout is disabled."""
    throttle_classes = (AccountRateThrottle, LoggedScopedRateThrottle)
    throttle_scope = 'recommendation_write'

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if kwargs and (kwargs['kind'] not in KINDS or not 1 <= kwargs['person_id'] <= 2147483647):
            raise NotFound()

    def get(self, request, kind=None, person_id=None):
        check = (StrictQuery if kind else FollowQuery)(data=request.query_params)
        check.is_valid(raise_exception=True)
        with transaction.atomic():
            lock_owner(request.user)
            rows = CreatorFollow.objects.filter(user=request.user)
            revision = follows.version(request.user)
            if kind:
                row = rows.filter(kind=kind, person_id=person_id).first()
                return Response({'contract_version': follows.CONTRACT, 'revision': revision, 'follow': follows.serialize(row) if row else None})
            data = check.validated_data
            if 'revision' in data and data['revision'] != revision:
                raise follows.FollowChanged()
            if 'kind' in data:
                rows = rows.filter(kind=data['kind'])
            if 'pinned' in data:
                rows = rows.filter(pinned=data['pinned'] == 'true')
            count, start = rows.count(), (data['page'] - 1) * 20
            return Response({'contract_version': follows.CONTRACT, 'revision': revision, 'count': count,
                             'page': data['page'], 'page_size': 20, 'results': [follows.serialize(r) for r in rows[start:start + 20]]})

    def patch(self, request, kind=None, person_id=None):
        if kind is None:
            raise MethodNotAllowed('PATCH')
        self.validate_query(request)
        return Response(follows.mutate(request.user, kind, person_id, request.data, action='update'))

    def delete(self, request, kind=None, person_id=None):
        if kind is None:
            raise MethodNotAllowed('DELETE')
        self.validate_query(request)
        return Response(follows.mutate(request.user, kind, person_id, request.data, action='delete'))

    def validate_query(self, request):
        if request.query_params:
            raise ValidationError('关注编辑不接受查询参数。')
