"""G1 synthetic identities only; never contact production DB, media or Bangumi."""
import copy
import json
from datetime import timedelta
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import io
from pathlib import Path
import tempfile
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import caches
from django.core.files.base import ContentFile
from django.core.files.storage import InMemoryStorage
from django.core.management import call_command
from django.db import connection, connections, transaction
from django.test import TransactionTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework.exceptions import NotFound, ValidationError

from anime.models import Anime, UserAnimeRecord
from recommendations import creator_follows as follows, creator_profiles as profiles
from recommendations.creator_models import CreatorProfile, CreatorFollow
from recommendations.credits_models import CreditsSnapshot
from recommendations.credits_source import ArchivePlan
from recommendations.credits_store import publish_batch
from recommendations.models import RecommendationAnime
from .test_credits_source import CreditsArchiveFixture

BASE = '/api/recommendations/'
ITEM = BASE + 'creators/follows/studio/201/'
CREATE = BASE + 'credits/entities/studio/201/follow/'
PROFILE = BASE + 'credits/entities/studio/201/profile/'


class CreatorFoundationTests(TransactionTestCase):
    def setUp(self):
        caches['throttle'].clear()
        self.addCleanup(caches['throttle'].clear)
        self.user = get_user_model().objects.create_user('creator-owner')
        self.other = get_user_model().objects.create_user('creator-other')
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.source_at = timezone.now() - timedelta(days=1)
        self.raw = {'id': 201, 'type': 2, 'name': '合成公司', 'career': ['producer'],
                    'aliases': ['合成动画'], 'summary': '仅用于测试的简介。', 'image_url': 'https://lain.bgm.tv/pic/crt/l/test.jpg'}

    def seed_follow(self, user=None, **extra):
        return CreatorFollow.objects.create(user=user or self.user, kind='studio', person_id=201, **extra)

    def post_restore(self, data, suffix=''):
        return self.client.post(reverse('anime_api:journal-import') + suffix, data, format='json')

    def test_profile_validation_idempotence_stale_and_type_guards(self):
        self.assertEqual(profiles.publish(self.raw, self.source_at)['status'], 'created')
        self.assertEqual(profiles.publish(self.raw, self.source_at)['status'], 'unchanged')
        newer = {**self.raw, 'name': '新名称', 'summary': '<b>来源正文</b>'}
        profiles.publish(newer, self.source_at + timedelta(seconds=1))
        self.assertEqual(profiles.publish(self.raw, self.source_at)['status'], 'stale')
        row = CreatorProfile.objects.get()
        self.assertEqual((row.name, row.biography, row.revision), ('新名称', '来源正文', 2))
        for raw in ({**newer, 'type': 1}, {**newer, 'image_url': 'https://example.org/ssrf.jpg'},
                    {**newer, 'id': True}, {**newer, 'aliases': ['x\ny']}, {**newer, 'user': self.user.pk}):
            with self.assertRaises(ValueError):
                profiles.publish(raw, self.source_at + timedelta(seconds=2))
        with self.assertRaises(ValueError):
            profiles.publish(self.raw, timezone.now() + timedelta(days=1))
        with self.assertRaises(ValueError):
            profiles.publish(self.raw, self.source_at + timedelta(seconds=1))
        self.assertEqual(CreatorProfile.objects.get().name, '新名称')

    def test_portrait_is_hosted_and_failure_keeps_previous_cover(self):
        storage = InMemoryStorage(base_url='https://media.xh-anime.com/')
        with patch.object(profiles, 'download', return_value=ContentFile(b'synthetic-image', name='portrait.jpg')) as download, patch.object(profiles, 'storage_backend', return_value=storage):
            result = profiles.publish(self.raw, self.source_at, with_image=True)
        row = CreatorProfile.objects.get()
        self.assertEqual(result['image_status'], 'saved')
        download.assert_called_once_with(self.raw['image_url'])
        self.assertEqual(storage.open(row.image_name).read(), b'synthetic-image')
        old_name = row.image_name
        with patch.object(profiles, 'download', return_value=None):
            result = profiles.publish({**self.raw, 'summary': '更新后的来源简介'}, self.source_at + timedelta(seconds=1), with_image=True)
        row.refresh_from_db()
        self.assertEqual(result['image_status'], 'failed')
        self.assertEqual(row.image_name, old_name)
        self.assertEqual(row.biography, '更新后的来源简介')
        # Serving uses hosted storage, never the source/proxy URL.
        with patch.object(profiles.credits_read, 'entity_header', return_value={'entity': {}}), patch.object(profiles, 'default_storage', storage), patch.object(profiles, 'download', side_effect=AssertionError('no upstream on GET')):
            data = profiles.profile(self.user, {}, 'studio', 201)['profile']
        self.assertTrue(data['image_url'].startswith('https://media.xh-anime.com/creators/201/'))
        self.assertNotIn('image_source_url', data)

    def test_private_follow_reads_edits_conflicts_and_owner_isolation(self):
        self.seed_follow(note='私人备注', pinned=True)
        self.seed_follow(self.other, note='其他人的备注')
        result = self.client.get(ITEM)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data['follow']['note'], '私人备注')
        self.assertNotIn('name', result.data['follow'])
        self.assertIn('no-store', result['Cache-Control'])
        result = self.client.patch(ITEM, {'revision': 0, 'note': '新备注'}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data['revision'], 1)
        self.assertEqual(self.client.patch(ITEM, {'revision': 0, 'pinned': False}, format='json').status_code, 409)
        self.assertEqual(self.client.get(BASE + 'creators/follows/', {'page': 2, 'revision': 0}).status_code, 409)
        for data in ({'revision': True}, {'revision': 1, 'user': self.other.pk}, {'revision': 1, 'pinned': 'false'}):
            self.assertEqual(self.client.patch(ITEM, data, format='json').status_code, 400)
        listed = self.client.get(BASE + 'creators/follows/', {'kind': 'studio', 'pinned': 'true'})
        self.assertEqual(listed.data['count'], 1)
        self.assertEqual(listed.data['results'][0]['note'], '新备注')
        self.assertEqual(self.client.delete(ITEM, {'revision': 1}, format='json').status_code, 200)
        self.assertTrue(CreatorFollow.objects.filter(user=self.other).exists())
        self.assertFalse(CreatorFollow.objects.filter(user=self.user).exists())
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(BASE + 'creators/follows/').status_code, (401, 403))

    def test_list_pagination_is_stable_and_bounded(self):
        CreatorFollow.objects.bulk_create([CreatorFollow(user=self.user, kind='studio', person_id=i, pinned=i == 25) for i in range(1, 26)])
        first = self.client.get(BASE + 'creators/follows/').data
        second = self.client.get(BASE + 'creators/follows/', {'page': 2, 'revision': first['revision']}).data
        self.assertEqual((first['count'], len(first['results']), len(second['results'])), (25, 20, 5))
        ids = [r['person_id'] for r in first['results'] + second['results']]
        self.assertEqual((ids[0], len(set(ids))), (25, 25))
        for query in ('?page=0', '?user=123', '?pinned=yes', '?page=1&page=2'):
            self.assertEqual(self.client.get(BASE + 'creators/follows/' + query).status_code, 400)
        self.assertEqual(self.client.patch(BASE + 'creators/follows/', {'revision': 0}, format='json').status_code, 405)
        self.assertEqual(self.client.delete(BASE + 'creators/follows/', {'revision': 0}, format='json').status_code, 405)

    def test_follow_mutation_idempotence_limit_and_failed_qualification(self):
        raw = {'revision': 0, 'note': '备注'}
        result = follows.mutate(self.user, 'studio', 201, raw, action='create', qualify=lambda: None)
        self.assertEqual(result['revision'], 1)
        result = follows.mutate(self.user, 'studio', 201, {**raw, 'revision': 1}, action='create', qualify=lambda: None)
        self.assertEqual(result['revision'], 1)
        self.assertEqual(CreatorFollow.objects.count(), 1)
        with patch.object(follows, 'MAX_FOLLOWS', 1):
            with self.assertRaises(ValidationError):
                follows.mutate(self.user, 'studio', 202, {'revision': 1}, action='create', qualify=lambda: None)
        def denied():
            from rest_framework.exceptions import NotFound
            raise NotFound()
        with self.assertRaises(NotFound):
            follows.mutate(self.user, 'studio', 203, {'revision': 1}, action='create', qualify=denied)
        self.assertEqual((follows.version(self.user), CreatorFollow.objects.count()), (1, 1))

    def test_backup_export_restore_old_omitted_preserves_new_replaces_and_empty_clears(self):
        self.seed_follow(note='要保留的私人备注', pinned=True)
        self.seed_follow(self.other, note='其他账号')
        payload = json.loads(self.client.get(reverse('anime_api:journal-export')).content)
        self.assertEqual(payload['creator_follows'], follows.export_backup(self.user))
        self.assertNotIn('user', payload['creator_follows']['items'][0])
        legacy = {k: v for k, v in payload.items() if k != 'creator_follows'}
        self.assertEqual(self.post_restore(legacy).status_code, 200)
        self.assertEqual(CreatorFollow.objects.get(user=self.user).note, '要保留的私人备注')
        payload['creator_follows']['items'] = [{'kind': 'voice_actor', 'person_id': 999, 'note': '即使资料不存在也保留', 'pinned': False}]
        preview = self.post_restore(payload, '?preview=true')
        self.assertEqual(preview.data['creator_follows'], {'mode': 'replace', 'incoming': 1, 'preserved': 0, 'added': 1, 'removed': 1, 'changed': 0, 'notifications_enabled': False})
        self.assertEqual(self.post_restore({**payload, 'confirmation_token': preview.data['token']}, '?confirm=true').status_code, 200)
        self.assertEqual(CreatorFollow.objects.get(user=self.user).person_id, 999)
        payload['creator_follows']['items'] = []
        self.assertEqual(self.post_restore(payload).status_code, 200)
        self.assertFalse(CreatorFollow.objects.filter(user=self.user).exists())
        self.assertEqual(CreatorFollow.objects.get(user=self.other).note, '其他账号')

    def test_invalid_backup_fails_before_any_destructive_restore(self):
        record = UserAnimeRecord.objects.create(user=self.user, anime=Anime.objects.create(chinese_title='原有私人作品', airing_period='2026-1'))
        self.seed_follow(note='原始备注')
        good = follows.export_backup(self.user)
        invalids = [None, [], {'version': True, 'items': []}, {'version': 2, 'items': []},
                    {'version': 1, 'items': good['items'] * 2}, {'version': 1, 'items': [{'kind': 'studio', 'person_id': True}]},
                    {'version': 1, 'items': [{'kind': 'studio', 'person_id': 201, 'user': self.other.pk}]},
                    {'version': 1, 'items': [{'kind': 'studio', 'person_id': 201, 'pinned': 'false'}]}]
        for invalid in invalids:
            result = self.post_restore({'records': [], 'creator_follows': invalid})
            self.assertEqual(result.status_code, 400, result.data)
            self.assertTrue(UserAnimeRecord.objects.filter(pk=record.pk).exists())
            self.assertEqual(CreatorFollow.objects.get(user=self.user).note, '原始备注')

    def test_restore_token_and_paginated_snapshot_bind_incoming_and_current_follows(self):
        self.seed_follow()
        payload = {'records': [], 'creator_follows': {'version': 1, 'items': []}}
        first = self.client.post('/api/import-plans/json-diff/', payload, format='json')
        self.assertEqual(first.status_code, 200, first.data)
        token = first.data['restore']['token']
        changed = copy.deepcopy(payload)
        changed['creator_follows']['items'] = [{'kind': 'studio', 'person_id': 202}]
        self.assertEqual(self.post_restore({**changed, 'confirmation_token': token}, '?confirm=true').status_code, 409)
        follows.mutate(self.user, 'studio', 201, {'revision': 0, 'note': '期间修改'}, action='update')
        second = self.client.post('/api/import-plans/json-diff/', payload, format='json')
        self.assertNotEqual(first.data['snapshot'], second.data['snapshot'])
        self.assertEqual(self.post_restore({**payload, 'confirmation_token': token}, '?confirm=true').status_code, 409)
        self.assertEqual(CreatorFollow.objects.get(user=self.user).note, '期间修改')

    def test_follow_restore_rolls_back_with_journal_transaction(self):
        self.seed_follow(note='原始')
        with self.assertRaises(RuntimeError):
            with transaction.atomic():
                follows.apply_restore(self.user, {'version': 1, 'items': []})
                raise RuntimeError('synthetic failure')
        self.assertEqual(CreatorFollow.objects.get().note, '原始')
        self.assertEqual(follows.version(self.user), 0)

    def test_import_command_dry_run_does_not_write_and_apply_uses_explicit_source_time(self):
        with tempfile.NamedTemporaryFile(suffix='.json', delete=False) as file:
            file.write(json.dumps(self.raw, ensure_ascii=False).encode())
            path = Path(file.name)
        try:
            output = io.StringIO()
            call_command('import_creator_profile', str(path), source_at=self.source_at.isoformat(), stdout=output)
            self.assertIn('validated', output.getvalue())
            self.assertFalse(CreatorProfile.objects.exists())
            call_command('import_creator_profile', str(path), source_at=self.source_at.isoformat(), apply=True, stdout=io.StringIO())
            self.assertEqual(CreatorProfile.objects.get().source_reference, 'https://bgm.tv/person/201')
        finally:
            path.unlink()


@override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=True, RECOMMENDATION_CREDITS_VOICE_ACTOR_ENABLED=True)
class CreatorScopedHTTPTests(TransactionTestCase):
    def setUp(self):
        if connection.vendor != 'postgresql':
            self.skipTest('Credits serving requires PostgreSQL read-only snapshots.')
        caches['throttle'].clear()
        self.addCleanup(caches['throttle'].clear)
        self.user = get_user_model().objects.create_user('creator-scoped')
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.fixture = CreditsArchiveFixture()
        self.addCleanup(self.fixture.close)
        RecommendationAnime.objects.create(bangumi_id=1, title_zh='合成目录', nsfw=False)
        self.publish()

    def publish(self, age=1):
        version = (timezone.now() - timedelta(days=age)).strftime('dump-%Y-%m-%d.%H%M%SZ')
        checksum = self.fixture.archive(version)
        with ArchivePlan(self.fixture.path, checksum, [1]) as plan:
            publish_batch(plan.batch([1]))

    def test_profile_fallback_follow_and_stable_snapshot_identity(self):
        with patch('socket.socket', side_effect=AssertionError('No upstream IO')):
            response = self.client.get(PROFILE)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['profile']['status'], 'basic')
        self.assertIsNone(response.data['profile']['image_url'])
        profiles.publish({'id': 201, 'type': 2, 'name': '合成档案公司', 'career': ['producer'], 'summary': '真实来源的合成正文'}, timezone.now() - timedelta(hours=1))
        response = self.client.get(PROFILE)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['profile']['biography'], '真实来源的合成正文')
        self.assertIsInstance(response.data['profile']['source_at'], str)
        response = self.client.post(CREATE, {'revision': 0, 'note': '本人的备注'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.publish(age=0)
        self.assertEqual(CreatorFollow.objects.get(user=self.user).person_id, 201)
        profile = self.client.get(PROFILE)
        self.assertEqual(profile.status_code, 200, profile.data)
        self.assertNotIn('note', json.dumps(profile.data, ensure_ascii=False, default=str))
        self.assertEqual(self.client.post(CREATE, {'revision': 0}, format='json').status_code, 409)

    def test_expired_hidden_or_disabled_sources_do_not_expose_profiles_but_allow_private_management(self):
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=201, note='保留私人关注')
        profiles.publish({'id': 201, 'type': 2, 'name': '不能越权读取的档案', 'career': []}, timezone.now() - timedelta(days=1))
        RecommendationAnime.objects.update(nsfw=True)
        self.assertEqual(self.client.get(PROFILE).status_code, 404)
        self.assertEqual(self.client.post(CREATE, {'revision': 0}, format='json').status_code, 404)
        RecommendationAnime.objects.update(nsfw=False)
        CreditsSnapshot.objects.update(source_at=timezone.now() - timedelta(days=46))
        self.assertEqual(self.client.get(PROFILE).status_code, 404)
        with override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=False):
            self.assertEqual(self.client.get(PROFILE).status_code, 503)
            self.assertEqual(self.client.get(ITEM).data['follow']['note'], '保留私人关注')
            result = self.client.patch(ITEM, {'revision': 0, 'pinned': True}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(self.client.delete(ITEM, {'revision': 1}, format='json').status_code, 200)

    def test_wrong_kind_identity_unqualified_and_unknown_parameters_are_rejected(self):
        for kind, person_id in (('voice_actor', 201), ('studio', 101), ('director', 201), ('studio', 999)):
            self.assertEqual(self.client.get(BASE + f'credits/entities/{kind}/{person_id}/profile/').status_code, 404)
        self.assertEqual(self.client.get(PROFILE, {'user': 123}).status_code, 400)
        self.assertEqual(self.client.post(CREATE, {'revision': 0, 'user': 123}, format='json').status_code, 400)

    def test_profile_publication_during_read_invalidates_response(self):
        original_read = profiles.credits_read.read
        def read_then_publish(operation):
            data = original_read(operation)
            profiles.publish({'id': 201, 'type': 2, 'name': '并发更新的合成档案', 'career': []}, timezone.now() - timedelta(minutes=1))
            return data
        with patch.object(profiles.credits_read, 'read', side_effect=read_then_publish):
            response = self.client.get(PROFILE)
        self.assertEqual(response.status_code, 409, response.data)

    def test_concurrent_follow_writes_cannot_overwrite_each_other(self):
        barrier = Barrier(2)
        def worker(person_id):
            try:
                user = get_user_model().objects.get(pk=self.user.pk)
                barrier.wait(timeout=10)
                try:
                    follows.mutate(user, 'studio', person_id, {'revision': 0}, action='create', qualify=lambda: None)
                    return 'saved'
                except follows.FollowChanged:
                    return 'conflict'
            finally:
                connections.close_all()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(worker, (201, 202)))
        self.assertCountEqual(results, ['saved', 'conflict'])
        self.assertEqual((CreatorFollow.objects.filter(user=self.user).count(), follows.version(self.user)), (1, 1))
