import importlib
import io
from datetime import timedelta
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch
from django.apps import apps
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection, connections, transaction
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from anime.models import UserNotification
from recommendations import creator_activity as activity, creator_follows as follows
from recommendations.creator_models import CreatorWorkPublication as Publication, CreatorActivityRead as Read, CreatorActivityState as State
from recommendations.models import RecommendationAnime
from recommendations.credits_models import CreditsHead, CreditsSnapshot
from recommendations.credits_source import ArchivePlan
from recommendations.credits_store import publish_batch
from .test_creators import CreatorScopedHTTPTests

BASE = '/api/recommendations/creators/activity/'


@override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=True, RECOMMENDATION_CREDITS_VOICE_ACTOR_ENABLED=True)
class CreatorActivityTests(TransactionTestCase):
    setUp = CreatorScopedHTTPTests.setUp
    publish = CreatorScopedHTTPTests.publish

    def follow(self, user=None):
        user = user or self.user
        return follows.mutate(user, 'studio', 201, {'revision': follows.version(user)}, action='create', qualify=lambda: None)

    def publish_new(self, ids=(2,), adult=False):
        self.serial = getattr(self, 'serial', 0) + 1
        for identity in ids:
            RecommendationAnime.objects.get_or_create(bangumi_id=identity, defaults={'title_zh': f'合成新资料 {identity}', 'nsfw': adult, 'season': '2026-12'})
            if not any(row['id'] == identity for row in self.fixture.rows['subject.jsonlines']):
                self.fixture.rows['subject.jsonlines'].append({'id': identity, 'type': 2, 'name': f'源 {identity}', 'nsfw': adult})
                self.fixture.rows['subject-persons.jsonlines'].append({'subject_id': identity, 'person_id': 201, 'position': 67, 'appear_eps': ''})
        if adult:
            for row in self.fixture.rows['subject.jsonlines']:
                if row['id'] in ids: row['nsfw'] = True
        version = (timezone.now() - timedelta(hours=2) + timedelta(seconds=self.serial)).strftime('dump-%Y-%m-%d.%H%M%SZ')
        checksum = self.fixture.archive(version)
        with ArchivePlan(self.fixture.path, checksum, list(ids)) as plan:
            return publish_batch(plan.batch(list(ids)))

    def feed(self, **query):
        response = self.client.get(BASE, query)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def mark(self, data, action='read_all', identity=None, status=200):
        body = {'snapshot': data['snapshot'], **data['conditions'], 'action': action}
        if identity is not None: body['publication_id'] = identity
        response = self.client.post(BASE, body, format='json')
        self.assertEqual(response.status_code, status, response.data)
        return response

    def preference(self, enabled):
        response = self.client.patch(BASE + 'preferences/', {'revision': activity.preference(self.user)['revision'], 'notifications_enabled': enabled}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def test_baseline_new_follow_and_repeated_publication_do_not_replay_history(self):
        self.follow()
        self.assertEqual(self.feed()['count'], 0)
        self.publish_new()
        first = self.feed()
        self.assertEqual((first['count'], first['unread_count']), (1, 1))
        self.publish_new()
        self.assertEqual(self.feed()['results'][0]['id'], first['results'][0]['id'])
        self.assertEqual(Publication.objects.filter(kind='studio', person_id=201, bangumi_id=2).count(), 1)
        self.assertFalse(Read.objects.exists())
        self.assertFalse(State.objects.exists())

    def test_initial_migration_seeds_known_complete_history_without_announcing_it(self):
        self.follow()
        Publication.objects.all().delete()
        migration = importlib.import_module('recommendations.migrations.0020_creator_activity_baseline')
        with transaction.atomic():
            migration.seed_known(apps, SimpleNamespace(connection=connection))
        self.assertTrue(Publication.objects.exists())
        self.assertFalse(Publication.objects.filter(baseline=False).exists())
        self.assertEqual(self.feed()['count'], 0)
        self.publish_new()
        self.assertEqual(self.feed()['count'], 1)

    def test_explicit_read_unread_and_visiting_does_not_mark_read(self):
        self.follow(); self.publish_new()
        data = self.feed(); item = data['results'][0]['id']
        self.assertEqual(self.feed()['unread_count'], 1)
        self.assertFalse(Read.objects.exists())
        self.mark(data, 'read', item)
        self.assertEqual(self.feed()['unread_count'], 0)
        self.mark(self.feed(), 'unread', item)
        self.assertEqual(self.feed(status='unread')['count'], 1)
        self.mark(self.feed(status='unread'))
        self.assertEqual(self.feed(status='unread')['count'], 0)

    def test_new_publication_after_preview_never_gets_silently_marked_read(self):
        self.follow(); self.publish_new()
        old = self.feed()
        self.publish_new((3,))
        self.mark(old, status=409)
        self.assertEqual(self.feed()['unread_count'], 2)
        self.assertFalse(Read.objects.exists())

    def test_pagination_and_state_changes_invalidate_signed_snapshot(self):
        self.follow(); self.publish_new(tuple(range(2, 27)))
        first = self.feed(); second = self.feed(page=2, snapshot=first['snapshot'])
        self.assertEqual((len(first['results']), len(second['results'])), (20, 5))
        self.assertEqual(len({r['id'] for r in first['results'] + second['results']}), 25)
        self.mark(first, 'read', first['results'][0]['id'])
        self.assertEqual(self.client.get(BASE, {'page': 2, 'snapshot': first['snapshot']}).status_code, 409)
        self.assertEqual(self.client.get(BASE, {'snapshot': self.feed()['snapshot'], 'status': 'unread'}).status_code, 409)

    def test_foreign_tokens_ids_and_unknown_parameters_cannot_mark_other_accounts(self):
        other = get_user_model().objects.create_user('activity-other')
        self.follow(); self.follow(other); self.publish_new()
        data = self.feed()
        self.client.force_authenticate(other)
        self.mark(data, status=409)
        self.assertFalse(Read.objects.exists())
        self.client.force_authenticate(self.user)
        foreign = Publication.objects.exclude(person_id=201).first()
        self.mark(data, 'read', foreign.pk, status=409)
        self.assertFalse(Read.objects.exists())
        for query in ('?user=1', '?page=0', '?page=1&page=2', '?kind=director', '?status=read'):
            self.assertEqual(self.client.get(BASE + query).status_code, 400)
        self.assertEqual(self.client.post(BASE, {'action': 'read_all', 'snapshot': data['snapshot'], 'user': other.pk}, format='json').status_code, 400)

    def test_expired_closed_withdrawn_and_adult_sources_do_not_leak_into_safe_feed(self):
        self.follow(); self.publish_new()
        old = self.feed()
        CreditsHead.objects.filter(bangumi_id=2).update(current=None)
        self.assertEqual(self.feed()['count'], 0)
        self.mark(old, status=409)
        self.publish_new()
        CreditsSnapshot.objects.update(source_at=timezone.now() - timedelta(days=46))
        self.assertEqual(self.feed()['count'], 0)
        with override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=False):
            self.assertEqual(self.feed()['count'], 0)
        self.publish_new((3,), adult=True)
        self.assertEqual(self.feed()['count'], 0)

    def test_unfollow_refollow_and_restore_start_at_current_publication(self):
        self.follow(); self.publish_new()
        self.assertEqual(self.feed()['count'], 1)
        follows.mutate(self.user, 'studio', 201, {'revision': follows.version(self.user)}, action='delete')
        self.assertEqual(self.feed()['count'], 0)
        self.follow(); self.assertEqual(self.feed()['count'], 0)
        self.publish_new((3,)); self.assertEqual(self.feed()['count'], 1)
        backup = follows.export_backup(self.user)
        response = self.client.post('/api/import/', {'records': [], 'creator_follows': backup}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self.feed()['count'], 0)

    def test_optional_notices_default_off_opt_in_no_backfill_and_group_pending(self):
        self.follow(); self.publish_new()
        self.assertFalse(activity.deliver(self.user)); self.assertFalse(UserNotification.objects.exists())
        self.preference(True)
        self.assertFalse(activity.deliver(self.user)); self.assertFalse(UserNotification.objects.exists())
        self.publish_new((3,)); activity.deliver(self.user); activity.deliver(self.user)
        self.assertEqual(UserNotification.objects.filter(user=self.user).count(), 1)
        message = UserNotification.objects.get().message
        self.assertEqual(message, activity.NOTICE)
        self.assertNotIn('合成', message)
        self.publish_new((4,)); activity.deliver(self.user)
        self.assertEqual(UserNotification.objects.count(), 1)
        self.preference(False)
        self.assertFalse(UserNotification.objects.filter(is_read=False).exists())

    def test_existing_notification_poll_delivers_once_without_marking_activity_read(self):
        self.follow(); self.preference(True); self.publish_new()
        first = self.client.get('/api/notifications/poll/')
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual([r['message'] for r in first.data], [activity.NOTICE])
        self.assertEqual(self.client.get('/api/notifications/poll/').data, [])
        self.assertEqual(self.feed()['unread_count'], 1)
        self.assertFalse(Read.objects.exists())

    def test_notice_requalifies_and_is_quiet_when_source_withdraws(self):
        self.follow(); self.preference(True); self.publish_new(); activity.deliver(self.user)
        CreditsHead.objects.filter(bangumi_id=2).update(current=None)
        self.assertEqual(self.client.get('/api/notifications/poll/').data, [])
        self.assertFalse(UserNotification.objects.filter(is_read=False).exists())

    def test_invalid_backup_preferences_fail_before_restore_and_old_field_is_preserved(self):
        self.follow(); self.preference(True)
        for value in (None, {'notifications_enabled': 'false'}, {'notifications_enabled': True, 'user': 1}):
            response = self.client.post('/api/import/', {'records': [], 'creator_follows': {'version': 1, 'items': [], 'activity_preferences': value}}, format='json')
            self.assertEqual(response.status_code, 400)
            self.assertTrue(activity.preference(self.user)['notifications_enabled'])
        backup = follows.export_backup(self.user); backup.pop('activity_preferences')
        response = self.client.post('/api/import/', {'records': [], 'creator_follows': backup}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(activity.preference(self.user)['notifications_enabled'])

    def test_failed_publication_rolls_back_activity_and_sources_together(self):
        self.follow()
        before = Publication.objects.count()
        original = activity.publish
        def fail(observations):
            original(observations)
            raise RuntimeError('synthetic atomic failure')
        with patch.object(activity, 'publish', side_effect=fail), self.assertRaises(RuntimeError):
            self.publish_new()
        self.assertEqual(Publication.objects.count(), before)
        self.assertFalse(CreditsHead.objects.filter(bangumi_id=2).exists())

    def test_concurrent_delivery_is_idempotent(self):
        self.follow(); self.preference(True); self.publish_new()
        barrier = Barrier(2)
        def run(_):
            try:
                user = get_user_model().objects.get(pk=self.user.pk)
                barrier.wait(timeout=10)
                return activity.deliver(user)
            finally:
                connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(run, (1, 2)))
        self.assertEqual(UserNotification.objects.filter(user=self.user).count(), 1)

    def test_partial_observation_does_not_publish_new_relation_until_complete(self):
        self.follow()
        self.fixture.rows['subject-persons.jsonlines'][1]['person_id'] = 9999
        self.publish_new()
        self.assertFalse(Publication.objects.filter(bangumi_id=2).exists())
        self.assertEqual(self.feed()['count'], 0)
        self.fixture.rows['subject-persons.jsonlines'][1]['person_id'] = 201
        self.publish_new()
        self.assertEqual(self.feed()['count'], 1)

    def test_pagination_resigning_cannot_extend_original_snapshot_expiry(self):
        self.follow(); self.publish_new()
        clock = activity.time.time()
        with patch.object(activity.time, 'time', return_value=clock): data = self.feed()
        with patch.object(activity.time, 'time', return_value=clock + 120): next_page = self.feed(snapshot=data['snapshot'])
        self.assertEqual(data['expires_at'], next_page['expires_at'])
        with patch.object(activity.time, 'time', return_value=clock + 601):
            self.assertEqual(self.client.get(BASE, {'snapshot': next_page['snapshot']}).status_code, 409)

    def test_source_withdrawn_during_read_rejects_public_payload(self):
        self.follow(); self.publish_new()
        original = activity.reads.read
        def read_then_withdraw(operation):
            result = original(operation)
            CreditsHead.objects.filter(bangumi_id=2).update(current=None)
            return result
        with patch.object(activity.reads, 'read', side_effect=read_then_withdraw):
            self.assertEqual(self.client.get(BASE).status_code, 409)

    def test_backup_round_trip_restores_preference_without_old_activity_or_notices(self):
        self.follow(); self.preference(True); self.publish_new()
        payload = {'records': [], 'creator_follows': follows.export_backup(self.user)}
        preview = self.client.post('/api/import/?preview=true', payload, format='json')
        self.assertEqual(preview.status_code, 200, preview.data)
        self.preference(False)
        rejected = self.client.post('/api/import/?confirm=true', {**payload, 'confirmation_token': preview.data['token']}, format='json')
        self.assertEqual(rejected.status_code, 409)
        restored = self.client.post('/api/import/', payload, format='json')
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertTrue(activity.preference(self.user)['notifications_enabled'])
        self.assertEqual(self.feed()['count'], 0)
        activity.deliver(self.user)
        self.assertFalse(UserNotification.objects.filter(is_read=False).exists())

    def test_notice_command_is_bounded_and_only_processes_explicit_opt_ins(self):
        self.follow(); self.preference(True); self.publish_new()
        output = io.StringIO()
        call_command('process_creator_notifications', limit=1, stdout=output)
        self.assertIn('processed=1', output.getvalue())
        self.assertEqual(UserNotification.objects.count(), 1)
        with self.assertRaises(CommandError):
            call_command('process_creator_notifications', limit=0, stdout=io.StringIO())

    def test_concurrent_marking_rejects_the_losing_snapshot(self):
        self.follow(); self.publish_new(); data = self.feed()
        barrier = Barrier(2)
        def run(_):
            try:
                user = get_user_model().objects.get(pk=self.user.pk)
                scope = activity.require_scope(user, 'safe')
                barrier.wait(timeout=10)
                try:
                    activity.mark(user, scope, {'action': 'read_all', 'snapshot': data['snapshot'], **data['conditions']})
                    return 'saved'
                except activity.CreditsChanged:
                    return 'conflict'
            finally:
                connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(run, (1, 2))), ['saved', 'conflict'])
        self.assertEqual(Read.objects.filter(user=self.user).count(), 1)

    def test_publication_guard_allows_public_ledger_but_rejects_private_state_writes(self):
        from recommendations.management.commands.sync_credits_archive import CreditsWriteGuard
        from recommendations.source_pipeline import SourceError
        self.follow()
        RecommendationAnime.objects.create(bangumi_id=2, title_zh='合成新资料 2', nsfw=False)
        with connection.execute_wrapper(CreditsWriteGuard()):
            self.publish_new()
            with self.assertRaises(SourceError):
                State.objects.create(user=self.user)
        self.assertEqual(self.feed()['count'], 1)
        self.assertFalse(State.objects.exists())

    @override_settings(RECOMMENDATION_RESTRICTED_CONTENT_ENABLED=True, RECOMMENDATION_NSFW_SELF_SERVICE_ENABLED=True)
    def test_reviewed_adult_feed_requires_current_scope_and_never_produces_safe_notice(self):
        from uuid import uuid4
        from recommendations.content_review import mutate_review, catalog_revision, POLICY_VERSION
        from recommendations.serving_control import change_control
        self.follow(); self.preference(True); self.publish_new(adult=True)
        admin = get_user_model().objects.create_superuser('activity-reviewer', password='synthetic')
        change_control(admin, {'enabled': True, 'expected_version': 0, 'operation_id': str(uuid4()), 'reason': 'synthetic', 'confirmed': True})
        work = RecommendationAnime.objects.get(bangumi_id=2)
        mutate_review(actor=admin, bangumi_id=2, action='approve', changes={'expected_version': 0,
            'expected_catalog_revision': catalog_revision(work), 'expected_policy_version': POLICY_VERSION,
            'operation_id': uuid4(), 'reason': 'synthetic', 'evidence_reference': 'synthetic',
            'exclusions_confirmed': True, 'general_adult_confirmed': True, 'days': 30})
        self.assertEqual(self.feed()['count'], 0)
        adult = self.feed(content_scope='include_adult')
        self.assertEqual(adult['count'], 1)
        self.assertFalse(activity.deliver(self.user))
        self.assertFalse(UserNotification.objects.exists())
        change_control(admin, {'enabled': False, 'expected_version': 1, 'operation_id': str(uuid4()), 'reason': 'synthetic', 'confirmed': True})
        self.assertIn(self.client.get(BASE, {'content_scope': 'include_adult', 'snapshot': adult['snapshot']}).status_code, (403, 409))
