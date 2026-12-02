from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from threading import Barrier
from unittest import skipUnless

from django.contrib.auth import get_user_model
from django.db import close_old_connections, connection
from django.test import TransactionTestCase, override_settings
from rest_framework.test import APIClient, APITestCase

from .home_editorial import default_config
from .models import Anime, HomeEditorial, UserAnimeRecord


@override_settings(PUBLIC_SHOWCASE_USERNAME='XHcode')
class HomeEditorialTests(APITestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_user(username='XHcode')
        self.other = get_user_model().objects.create_user(username='other-editor')
        self.rows = []
        for index in range(6):
            anime = Anime.objects.create(chinese_title=f'编排作品 {index}', japanese_title=f'Original {index}', airing_period='2026-10', is_active=True)
            self.rows.append(UserAnimeRecord.objects.create(user=self.owner, anime=anime, review='原长评不变', personal_score='9.0'))
        self.config = default_config()
        self.config['selection'].update(mode='manual', kind='theme', title='手动主题', intro='站长的主题导语',
            items=[{'record_id': row.pk, 'position': 'top', 'note': f'短推荐 {index}'} for index, row in enumerate(self.rows[:3])])
        self.config['records'].update(mode='manual', items=[{'record_id': row.pk, 'position': 'bottom', 'note': ''} for row in self.rows[3:]])
        self.url = '/api/home/editorial/'
        self.client.force_authenticate(self.owner)

    def save(self, config=None, revision=0):
        return self.client.patch(self.url, {'revision': revision, 'draft': config or self.config}, format='json')

    def publish(self, revision=1):
        return self.client.post(self.url, {'revision': revision, 'action': 'publish'}, format='json')

    def test_read_is_side_effect_free_and_capability_is_owner_only(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['revision'], 0)
        self.assertFalse(HomeEditorial.objects.exists())
        self.assertTrue(self.client.get('/api/user/profile/').data['can_manage_homepage'])
        self.assertIn('no-store', response['Cache-Control'])
        self.client.force_authenticate(self.other)
        self.assertFalse(self.client.get('/api/user/profile/').data['can_manage_homepage'])
        for method in ('get', 'patch', 'post'):
            self.assertEqual(getattr(self.client, method)(self.url, {}, format='json').status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.url).status_code, 401)

    def test_draft_is_private_and_preview_requires_exact_revision(self):
        self.assertEqual(self.save().status_code, 200)
        self.assertNotIn('手动主题', str(self.client.get('/api/home/selection/').data))
        preview = '/api/home/editorial/preview/selection/?revision=1'
        response = self.client.get(preview)
        self.assertEqual(response.data['selection']['title'], '手动主题')
        self.assertEqual(response.data['selection']['records'][0]['position'], 'top')
        self.assertEqual(self.client.get(preview.replace('revision=1', 'revision=0')).status_code, 409)
        self.assertEqual(self.client.get(preview + '&revision=1').status_code, 400)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(preview).status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(preview).status_code, 401)

    def test_publish_keeps_order_notes_positions_and_original_records(self):
        self.save()
        response = self.publish()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['revision'], 2)
        selection = self.client.get('/api/home/selection/').data['selection']
        self.assertEqual(selection['title'], '手动主题')
        self.assertEqual(selection['records'][0]['excerpt'], '短推荐 0')
        self.assertEqual([row['id'] for row in self.client.get('/api/home/records/').data['results']], [row.pk for row in self.rows[3:]])
        self.rows[0].refresh_from_db()
        self.assertEqual(self.rows[0].review, '原长评不变')
        ids = ','.join(str(row.pk) for row in self.rows[:3])
        results = self.client.get('/api/showcase/', {'record_ids': ids, 'page_size': 24}).data
        self.assertEqual({row['id'] for row in results['results']}, {row.pk for row in self.rows[:3]})
        self.assertEqual(self.client.get('/api/showcase/', {'record_ids': ids + ',999'}).status_code, 400)

    def test_stale_save_and_publish_never_overwrite_newer_work(self):
        self.save()
        self.assertEqual(self.save(revision=0).status_code, 409)
        changed = deepcopy(self.config); changed['selection']['title'] = '新草稿'
        self.assertEqual(self.save(changed, revision=1).status_code, 200)
        self.assertEqual(self.publish(revision=1).status_code, 409)
        self.assertNotIn('新草稿', str(self.client.get('/api/home/selection/').data))
        self.assertEqual(HomeEditorial.objects.get(owner=self.owner).draft['selection']['title'], '新草稿')

    def test_nonpublic_and_foreign_references_never_become_public(self):
        anime = Anime.objects.create(chinese_title='他人秘密', airing_period='2025-1', is_active=True)
        foreign = UserAnimeRecord.objects.create(user=self.other, anime=anime)
        self.config['selection']['items'][0]['record_id'] = foreign.pk
        self.assertEqual(self.save().status_code, 200)
        self.assertNotIn('他人秘密', str(self.client.get(self.url).data))
        self.assertEqual(self.publish().status_code, 400)
        self.assertEqual(HomeEditorial.objects.get(owner=self.owner).published, {})
        self.rows[0].anime.is_active = False; self.rows[0].anime.save()
        self.config['selection']['items'][0]['record_id'] = self.rows[0].pk
        self.save(revision=1)
        self.assertEqual(self.publish(revision=2).status_code, 400)
        self.rows[0].anime.refresh_from_db(); self.assertFalse(self.rows[0].anime.is_active)

    def test_withdrawn_published_item_is_omitted_without_auto_replacement(self):
        self.save(); self.publish()
        self.rows[0].anime.is_active = False; self.rows[0].anime.save()
        response = self.client.get('/api/home/selection/').data
        self.assertEqual(len(response['selection']['records']), 2)
        self.assertNotIn(self.rows[0].pk, [row['id'] for row in response['selection']['records']])
        self.assertIn(self.rows[0].pk, self.client.get(self.url).data['invalid_record_ids'])

    def test_incomplete_draft_can_be_saved_but_not_published(self):
        self.config['selection']['title'] = ''
        self.config['selection']['items'] = []
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.publish().status_code, 400)
        self.assertEqual(HomeEditorial.objects.get(owner=self.owner).published_revision, 0)

    def test_strict_limits_duplicate_guards_and_owner_spoof_rejected(self):
        for edit in (
            lambda c: c['selection']['items'].append(c['selection']['items'][0]),
            lambda c: c['records']['items'].__setitem__(0, deepcopy(c['selection']['items'][0])),
            lambda c: c['selection'].__setitem__('title', '字' * 61),
            lambda c: c['selection']['items'][0].__setitem__('record_id', True),
            lambda c: c['selection']['items'][0].__setitem__('position', 'malformed'),
        ):
            config = deepcopy(self.config); edit(config)
            self.assertEqual(self.save(config).status_code, 400)
        self.assertEqual(self.client.patch(self.url, {'revision': 0, 'draft': self.config, 'owner': self.other.pk}, format='json').status_code, 400)
        self.assertFalse(HomeEditorial.objects.exists())

    def test_automatic_mode_can_be_restored_without_erasing_manual_choices(self):
        self.save(); self.publish()
        restored = deepcopy(self.config)
        restored['selection']['mode'] = restored['records']['mode'] = 'auto'
        self.save(restored, revision=2); self.publish(revision=3)
        self.assertNotIn('手动主题', str(self.client.get('/api/home/selection/').data))
        self.assertEqual(len(HomeEditorial.objects.get(owner=self.owner).draft['selection']['items']), 3)

    def test_candidates_search_and_pagination_are_bounded(self):
        for index in range(24):
            anime = Anime.objects.create(chinese_title=f'候选 {index}', japanese_title=f'Unique {index}', airing_period='2025-1')
            UserAnimeRecord.objects.create(user=self.owner, anime=anime)
        url = '/api/home/editorial/candidates/'
        first = self.client.get(url).data
        self.assertEqual(len(first['results']), 24); self.assertTrue(first['has_next'])
        second = self.client.get(url, {'page': 2}).data
        self.assertEqual(len(second['results']), 6); self.assertFalse(second['has_next'])
        self.assertFalse({row['id'] for row in first['results']} & {row['id'] for row in second['results']})
        self.assertEqual(len(self.client.get(url, {'search': 'Unique 23'}).data['results']), 1)
        for params in ({'page': 'all'}, {'page_size': 'all'}, {'search': '字'*121}, {'user': self.other.pk}):
            self.assertEqual(self.client.get(url, params).status_code, 400)


@skipUnless(connection.vendor == 'postgresql', 'Requires isolated PostgreSQL')
@override_settings(PUBLIC_SHOWCASE_USERNAME='XHcode')
class HomeEditorialConcurrencyTests(TransactionTestCase):
    def setUp(self):
        from .test_showcase_visibility import require_local_postgres
        require_local_postgres()
        self.owner = get_user_model().objects.create_user(username='XHcode')

    def race(self, publish=False):
        barrier = Barrier(2)
        def run(_):
            close_old_connections()
            try:
                client = APIClient(); client.force_authenticate(self.owner); barrier.wait(timeout=10)
                if publish:
                    return client.post('/api/home/editorial/', {'revision': 1, 'action': 'publish'}, format='json').status_code
                return client.patch('/api/home/editorial/', {'revision': 0, 'draft': default_config()}, format='json').status_code
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            return sorted(pool.map(run, range(2)))

    def test_two_first_saves_create_one_configuration(self):
        self.assertEqual(self.race(), [200, 409])
        self.assertEqual(HomeEditorial.objects.get(owner=self.owner).revision, 1)

    def test_two_publishes_do_not_publish_twice(self):
        HomeEditorial.objects.create(owner=self.owner, revision=1, draft=default_config())
        self.assertEqual(self.race(publish=True), [200, 409])
        self.assertEqual(HomeEditorial.objects.get(owner=self.owner).published_revision, 1)
