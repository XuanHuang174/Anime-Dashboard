"""Seed known complete relations once; deployment must not announce old archives."""
from django.db import migrations
from django.db.models import F, Q, Max


def seed_known(apps, schema_editor):
    alias = schema_editor.connection.alias
    Assertion = apps.get_model('recommendations', 'CreditsAssertion')
    Publication = apps.get_model('recommendations', 'CreatorWorkPublication')
    Follow = apps.get_model('recommendations', 'CreatorFollow')
    State = apps.get_model('recommendations', 'CreditsState')
    State.objects.using(alias).get_or_create(pk=1)
    State.objects.using(alias).select_for_update().get(pk=1)
    facts = Assertion.objects.using(alias).filter(source_eligible=True, observation__coverage='observed',
        person__snapshot_id=F('observation__snapshot_id'), person__person_id=F('source_person_id')).filter(
        Q(observation__kind='studio', source_code=67, person__person_type=2)
        | Q(observation__kind='voice_actor', source_code=0, person__person_type=1,
            character__snapshot_id=F('observation__snapshot_id'), character__character_id=F('source_character_id'))
    ).order_by('pk').values('observation_id', 'observation__kind', 'observation__bangumi_id', 'observation__observed_at', 'source_person_id')
    batch = []
    for fact in facts.iterator(chunk_size=2000):
        batch.append(Publication(kind=fact['observation__kind'], person_id=fact['source_person_id'],
            bangumi_id=fact['observation__bangumi_id'], observation_id=fact['observation_id'],
            published_at=fact['observation__observed_at'], baseline=True))
        if len(batch) == 2000:
            Publication.objects.using(alias).bulk_create(batch, ignore_conflicts=True, batch_size=500)
            batch = []
    if batch:
        Publication.objects.using(alias).bulk_create(batch, ignore_conflicts=True, batch_size=500)
    cutoff = Publication.objects.using(alias).aggregate(value=Max('pk'))['value'] or 0
    Follow.objects.using(alias).update(activity_after=cutoff)


class Migration(migrations.Migration):
    dependencies = [('recommendations', '0019_creatorfollow_activity_after_creatoractivitystate_and_more')]
    operations = [migrations.RunPython(seed_known, migrations.RunPython.noop)]
