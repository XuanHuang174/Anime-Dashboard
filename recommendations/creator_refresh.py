"""Small revision probes, including time-driven source qualification changes."""
from datetime import timedelta
from django.db.models import Min
from . import creator_workspace as workspace, creator_activity as activity
from . import credits_read as reads
from .credits_api_contract import capabilities
from .credits_source import digest


def stamp(user, scope, mode, session='', kind=None, person_id=None):
    flags = capabilities(user)
    deadlines = []
    # No public labels or private values leave the probe. A deadline remains
    # enforceable by the browser even if the next network request fails.
    for selected in ((kind,) if kind else ('studio', 'voice_actor')):
        if not flags[selected]:
            continue
        facts = reads.valid_facts(scope, selected)
        if person_id:
            facts = facts.filter(source_person_id=person_id)
        else:
            from .creator_models import CreatorFollow
            facts = facts.filter(source_person_id__in=CreatorFollow.objects.filter(user=user, kind=selected).values('person_id'))
        source = facts.aggregate(value=Min('observation__snapshot__source_at'))['value']
        if source:
            deadlines.append(source + timedelta(days=45))
    if mode == 'entity':
        reads.entity(scope, kind, person_id)  # Requalify availability and expiry.
        from .creator_models import CreatorProfile
        token = [workspace.private_revision(user, scope, session),
                 CreatorProfile.objects.filter(pk=person_id).values_list('revision', flat=True).first()]
    elif mode == 'activity':
        token = [activity.revision(user, scope), activity.head()]
    else:
        token = [workspace.follow_revision(user)]
    deadline = min(deadlines).isoformat() if deadlines else None
    return {'refresh_revision': digest([token, flags, deadline]), 'refresh_valid_until': deadline}
