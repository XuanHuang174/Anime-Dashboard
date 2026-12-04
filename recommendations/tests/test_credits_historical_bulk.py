"""Differential tests: bounded historical SQL must preserve the ORM contract."""
import copy
import io
import json
from concurrent.futures import ThreadPoolExecutor
from unittest import skipUnless
from django.db import connection, connections, transaction, IntegrityError
from django.test import TransactionTestCase
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test.utils import CaptureQueriesContext
from recommendations.credits_models import (CreditsState, CreditsSnapshot, CreditsSubject,
    CreditsPerson, CreditsCharacter, CreditsAlias, CreditsObservation, CreditsHead, CreditsAssertion)
from recommendations.creator_models import CreatorWorkPublication
from recommendations.credits_source import ArchivePlan, digest
from recommendations.credits_store import publish_batch, CreditsConflict
from recommendations.credits_historical_bulk import publish_historical_batch, prepare_historical_batch
from .test_credits_source import CreditsArchiveFixture


@skipUnless(connection.vendor == 'postgresql', 'PostgreSQL-only historical publisher')
class HistoricalBulkTests(TransactionTestCase):
    def setUp(self): self.fixture = CreditsArchiveFixture()
    def tearDown(self): self.fixture.close()

    def batch(self, version='dump-2026-10-20.000000Z', seeds=(1, 2)):
        checksum = self.fixture.archive(version)
        with ArchivePlan(self.fixture.path, checksum, list(seeds)) as plan:
            return plan.batch(list(seeds))

    def state(self):
        # Compare every stored source field and logical pointer, ignoring only
        # auto-increment IDs and observation/publication wall-clock timestamps.
        people = {r.pk: (r.snapshot_id, r.person_id) for r in CreditsPerson.objects.all()}
        characters = {r.pk: (r.snapshot_id, r.character_id) for r in CreditsCharacter.objects.all()}
        observations = {r.pk: (r.snapshot_id, r.bangumi_id, r.kind) for r in CreditsObservation.objects.all()}
        result = {}
        for model in (CreditsState, CreditsSnapshot, CreditsSubject, CreditsPerson, CreditsCharacter,
                      CreditsAlias, CreditsObservation, CreditsHead, CreditsAssertion, CreatorWorkPublication):
            rows = []
            for data in model.objects.values():
                data = dict(data)
                if model not in (CreditsState, CreditsSnapshot): data.pop('id')
                data.pop('observed_at', None); data.pop('published_at', None)
                for key, mapping in (('person_id', people), ('character_id', characters),
                                     ('observation_id', observations), ('current_id', observations), ('last_attempt_id', observations)):
                    if key in data and model not in (CreditsPerson, CreditsCharacter, CreatorWorkPublication):
                        data[key] = mapping.get(data[key])
                    elif key == 'observation_id' and key in data:
                        data[key] = mapping.get(data[key])
                rows.append(data)
            result[model.__name__] = sorted(rows, key=lambda value: str(sorted(value.items())))
        return result

    def compare(self, batches):
        expected = None
        for publisher in (lambda b: publish_batch(b, historical_baseline=True), publish_historical_batch):
            with transaction.atomic():
                receipts = [publisher(copy.deepcopy(batch)) for batch in batches]
                actual = receipts, self.state()
                transaction.set_rollback(True)
            if expected is None: expected = actual
            else: self.assertEqual(expected, actual)

    def test_full_replay_and_shared_entities_match_every_stored_field(self):
        one, two = self.batch(seeds=(1,)), self.batch(seeds=(2,))
        self.compare([one, two, self.batch()])

    def test_partial_failed_empty_and_previous_current_match(self):
        previous = self.batch(seeds=(1, 2, 3))
        self.fixture.rows['subject-characters.jsonlines'] = []
        partial = self.batch('dump-2026-10-21.000000Z', seeds=(1, 2, 3))
        self.fixture.rows['person-characters.jsonlines'] = []
        empty = self.batch('dump-2026-10-22.000000Z', seeds=(1, 2, 3))
        self.compare([previous, partial, empty])

    def test_unicode_aliases_and_missing_or_ineligible_endpoints_match(self):
        self.fixture.rows['person.jsonlines'][1]['name'] = 'é"\\制作会社'
        self.fixture.rows['person-characters.jsonlines'].extend([
            {'subject_id': 1, 'person_id': 999, 'character_id': 301, 'type': 0},
            {'subject_id': 1, 'person_id': 101, 'character_id': 301, 'type': 3}])
        self.compare([self.batch(seeds=(1,)), self.batch(seeds=(2,))])

    def test_newer_source_and_snapshot_collision_fail_without_mutation(self):
        publish_historical_batch(self.batch('dump-2026-10-21.000000Z', seeds=(1,)))
        before = self.state()
        with self.assertRaises(CreditsConflict): publish_historical_batch(self.batch(seeds=(1,)))
        self.assertEqual(before, self.state())
        self.fixture.rows['person.jsonlines'][0]['name'] = 'changed bytes'
        with self.assertRaises(CreditsConflict): publish_historical_batch(self.batch('dump-2026-10-21.000000Z'))
        self.assertEqual(before, self.state())

    def test_reused_entities_and_aliases_reject_full_value_corruption(self):
        one, two = self.batch(seeds=(1,)), self.batch(seeds=(2,))
        publish_historical_batch(one)
        for model, key, value in ((CreditsSubject, 'name', 'wrong'), (CreditsPerson, 'name', 'wrong'),
                                  (CreditsAlias, 'search_key', 'wrong')):
            row = model.objects.first()
            # Subject2 is new, so explicitly include Subject1 in the next plan.
            if model is CreditsSubject: two['subjects'].append(one['subjects'][0])
            original = getattr(row, key); model.objects.filter(pk=row.pk).update(**{key: value})
            before = self.state(); two['fingerprint'] = digest({k:v for k,v in two.items() if k != 'fingerprint'})
            with self.assertRaises(CreditsConflict): publish_historical_batch(two)
            self.assertEqual(before, self.state())
            model.objects.filter(pk=row.pk).update(**{key: original})

    def test_integrity_failure_rolls_back_all_source_entities_and_heads(self):
        value = self.batch()
        value['observations'][0]['facts'][0]['source_position'] = None
        value['fingerprint'] = digest({k:v for k,v in value.items() if k != 'fingerprint'})
        before = self.state()
        with self.assertRaises(IntegrityError): publish_historical_batch(value)
        self.assertEqual(before, self.state())

    def test_parallel_replay_publishes_once_and_only_baseline_activity(self):
        value = self.batch()
        def run(_):
            try: return publish_historical_batch(copy.deepcopy(value))
            finally: connections['default'].close()
        with ThreadPoolExecutor(max_workers=2) as pool: results = list(pool.map(run, range(2)))
        self.assertEqual(sum(r['changed'] for r in results), 1)
        self.assertEqual(CreditsState.objects.get(pk=1).revision, 1)
        self.assertTrue(CreatorWorkPublication.objects.exists())
        self.assertFalse(CreatorWorkPublication.objects.filter(baseline=False).exists())
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM pg_proc WHERE proname='b3_credits_historical_v1'")
            self.assertEqual(cursor.fetchone()[0], 0)

    def test_existing_activity_baseline_and_identity_are_not_rewritten(self):
        publish_batch(self.batch())
        before = list(CreatorWorkPublication.objects.values())
        self.assertTrue(any(not row['baseline'] for row in before))
        publish_historical_batch(self.batch('dump-2026-10-21.000000Z'))
        self.assertEqual(before, list(CreatorWorkPublication.objects.values()))

    def test_tampering_and_incompatible_alias_version_rejected(self):
        value = self.batch(); value['snapshot']['alias_version'] = 'wrong'
        with self.assertRaises(CreditsConflict): prepare_historical_batch(value)
        value['fingerprint'] = digest({k:v for k,v in value.items() if k != 'fingerprint'})
        with self.assertRaises(CreditsConflict): prepare_historical_batch(value)

    def test_command_preview_remains_readonly_and_bulk_apply_uses_same_plan(self):
        checksum = self.fixture.archive()
        preview, applied = [self.fixture.folder / name for name in ('preview.json', 'applied.json')]
        arguments = dict(input=self.fixture.path, expected_sha256=checksum, ids='1,2', historical_baseline=True,
                         postgres_historical_bulk=True, stdout=io.StringIO())
        try:
            with CaptureQueriesContext(connection) as captured:
                call_command('sync_credits_archive', report=preview, preview_only=True, **arguments)
            self.assertFalse(any(q['sql'].lstrip().upper().startswith(('CREATE', 'INSERT', 'UPDATE', 'DROP')) for q in captured))
            plan = json.loads(preview.read_text())['plan_fingerprint']
            call_command('sync_credits_archive', report=applied, apply=True, expected_plan=plan, **arguments)
            self.assertEqual(CreditsObservation.objects.count(), 4)
            self.assertFalse(CreatorWorkPublication.objects.filter(baseline=False).exists())
        finally:
            preview.unlink(missing_ok=True); applied.unlink(missing_ok=True)

    def test_command_cannot_use_bulk_for_new_activity(self):
        with self.assertRaises(CommandError):
            call_command('sync_credits_archive', input=self.fixture.path, expected_sha256='a'*64, ids='1',
                         report=self.fixture.folder/'unused.json', postgres_historical_bulk=True, stdout=io.StringIO())
        self.assertFalse(CreditsSnapshot.objects.exists())
