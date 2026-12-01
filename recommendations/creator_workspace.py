"""G2 owner-scoped projections; public facts always pass current Credits scope."""
from collections import Counter
import unicodedata
from django.db.models import Subquery
from . import credits_read as reads, creator_follows as follows, creator_profiles as profiles
from .creator_models import CreatorFollow, CreatorProfile
from .credits_models import CreditsPerson
from .credits_api_contract import capabilities, rollout_revision
from .credits_source import digest
from .resolution import resolved_records


def private_revision(user, scope, session):
    rev, _, _ = reads.live_revision(user, scope, session)
    # Credits browse revisions deliberately omit personal scores; G2 statistics do not.
    from anime.models import UserAnimeRecord
    scores = list(UserAnimeRecord.objects.filter(user=user).order_by('pk').values_list('pk', 'personal_score'))
    return digest([rev, follows.version(user), [(pk, str(score)) for pk, score in scores]])


def workspace(user, scope, kind, person_id, session):
    result = profiles.profile(user, scope, kind, person_id)
    _, facts = reads.entity(scope, kind, person_id)
    _, states, excluded = reads.live_revision(user, scope, session)
    ids = set(facts.values_list('observation__bangumi_id', flat=True)) - excluded
    counts = Counter(states[i] for i in ids if i in states)
    adult = ids if scope['content_scope'] == 'include_adult' else ()
    rows = resolved_records(user, allowed_adult_ids=adult, max_rows=reads.MAX_WORKS)
    scores = {}
    for row in rows:  # PK order: latest completed record supplies one score per work.
        identity = row['resolved_bangumi_id']
        if identity in ids and row['watch_status'] == 'completed':
            scores[identity] = row['personal_score']
    rated = [float(v) for v in scores.values() if v is not None and v > 0]
    follow = CreatorFollow.objects.filter(user=user, kind=kind, person_id=person_id).first()
    private = follows.serialize(follow) if follow else None
    if private:
        for key in ('created_at', 'updated_at'):
            private[key] = private[key].isoformat()
    return {**result, 'contract_version': 'creators.workspace.v1', 'follow_revision': follows.version(user), 'follow': private,
            'statistics': {'total': len(ids), 'recorded': sum(counts.values()),
                **{k: counts[k] for k in ('completed', 'watching', 'plan', 'on_hold')},
                'rated_completed': len(rated), 'average_score': round(sum(rated) / len(rated), 1) if rated else None,
                'detail': '仅统计当前内容范围内、未隐藏且身份已确认的作品，每部作品计一次；平均分仅含已看完且已评分的作品。不代表完整观看经历。'}}


def follow_revision(user):
    ids = CreatorFollow.objects.filter(user=user).values('person_id')
    return digest([follows.version(user), reads.revision(), reads.catalog_revision(), rollout_revision(user),
                   list(CreatorProfile.objects.filter(pk__in=Subquery(ids)).order_by('pk').values_list('pk', 'revision'))])


def follow_workspace(user, scope, query):
    rows = list(CreatorFollow.objects.filter(user=user))
    flags = capabilities(user)
    people = {}
    for kind in ('voice_actor', 'studio'):
        if not flags[kind]:
            continue
        ids = [r.person_id for r in rows if r.kind == kind]
        facts = reads.valid_facts(scope, kind).filter(source_person_id__in=ids)
        qualified = CreditsPerson.objects.filter(pk__in=Subquery(facts.values('person_id'))).order_by('person_id', '-snapshot__source_at', 'pk').distinct('person_id').prefetch_related('aliases')
        for person in qualified:
            people[(kind, person.person_id)] = person
    public = {p.person_id: p for p in CreatorProfile.objects.filter(pk__in=[key[1] for key in people]).defer('biography')}
    selected = []
    search = unicodedata.normalize('NFKC', query.get('q', '')).casefold()
    for row in rows:
        if query.get('kind', row.kind) != row.kind or 'pinned' in query and row.pinned != (query['pinned'] == 'true'):
            continue
        person = people.get((row.kind, row.person_id))
        profile = public.get(row.person_id) if person else None
        if profile and profile.person_type != person.person_type:
            profile = None
        names = [person.name, *[a.name for a in person.aliases.all()]] if person else []
        if profile:
            names += [profile.name, *profile.aliases]
        if search and not any(search in unicodedata.normalize('NFKC', str(v)).casefold() for v in [row.note, row.person_id, *names]):
            continue
        selected.append((row, profile, person))
    start = (query['page'] - 1) * 20
    result = []
    for row, profile, person in selected[start:start + 20]:
        data = follows.serialize(row)
        for key in ('created_at', 'updated_at'):
            data[key] = data[key].isoformat()
        image = None
        if profile and profile.image_name:
            try:
                image = profiles.default_storage.url(profile.image_name)
            except Exception:
                pass
        data['public_profile'] = {'name': profile.name if profile else person.name, 'image_url': image} if person else None
        result.append(data)
    return {'contract_version': 'creators.follows.workspace.v1', 'revision': follows.version(user), 'count': len(selected),
            'total': len(rows), 'page': query['page'], 'page_size': 20, 'results': result}
