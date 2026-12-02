from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from rest_framework.test import APITestCase

from .models import Anime, FeaturedSubmission, UserAnimeRecord, UserProfile, UserQuickFilter
from recommendations.models import RecommendationAnime


@override_settings(PUBLIC_SHOWCASE_USERNAME='XHcode')
class PublicHomeTests(APITestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_user(username='XHcode')
        self.other = get_user_model().objects.create_user(username='private-reader')
        self.profile, _ = UserProfile.objects.get_or_create(user=self.owner)
        self.profile.avatar = 'users/avatars/synthetic-owner.png'
        self.profile.save()
        UserQuickFilter.objects.filter(user=self.owner).update(sort_order=100)

    def record(self, number=1, **overrides):
        anime = Anime.objects.create(chinese_title=f'公开作品 {number}', japanese_title=f'Original {number}',
            airing_period='2026-10', base_tags=['日常'], is_active=True)
        return UserAnimeRecord.objects.create(user=self.owner, anime=anime, personal_score=Decimal('9.0'),
            review='公开感想' * 400, **overrides)

    def get(self, section, **params):
        return self.client.get(reverse('anime_api:home-' + section), params)

    def test_compact_projection_has_no_private_history_plans_identity_or_full_review(self):
        record = self.record()
        UserAnimeRecord.objects.create(user=self.other, anime=record.anime, review='OTHER PRIVATE REVIEW')
        result = self.get('records')
        self.assertEqual(result.status_code, 200)
        row = result.data['results'][0]
        self.assertLessEqual(len(row['excerpt']), 241)
        self.assertEqual(row['title'], record.private_chinese_title)
        self.assertEqual(row['href'], f'/showcase?record={record.pk}&page_size=24')
        self.assertEqual(set(row), {'id', 'anime_id', 'title', 'original', 'period', 'cover', 'score', 'status', 'tags', 'excerpt', 'href'})
        self.assertNotIn('OTHER PRIVATE REVIEW', str(result.data))
        self.assertIn('no-store', result['Cache-Control'])

    def test_theme_precedes_single_pick_and_excludes_private_plan_presets(self):
        self.record()
        UserQuickFilter.objects.create(user=self.owner, name='私人计划不能公开', tags=['日常'], plan_state='pending', sort_order=0)
        theme = UserQuickFilter.objects.create(user=self.owner, name='日常的一页', tags=['日常'], sort_order=1)
        result = self.get('selection').data
        self.assertEqual(result['owner']['username'], 'XHcode')
        self.assertIn('synthetic-owner.png', result['owner']['avatar'])
        self.assertEqual(result['selection']['kind'], 'theme')
        self.assertEqual(result['selection']['title'], theme.name)
        self.assertIn(f'quick_filter={theme.pk}', result['selection']['href'])
        self.assertNotIn('email', result['owner'])
        theme.tags = ['不存在的题材']; theme.save()
        UserQuickFilter.objects.filter(user=self.owner).update(tags=['不存在的题材'], title_keywords=[])
        self.assertEqual(self.get('selection').data['selection']['kind'], 'record')

    def test_unpublished_and_other_owner_records_are_never_selected(self):
        record = self.record()
        record.anime.is_active = False; record.anime.save()
        other = Anime.objects.create(chinese_title='他人的私人作品', airing_period='2025-1')
        UserAnimeRecord.objects.create(user=self.other, anime=other)
        self.assertEqual(self.get('records').data['results'], [])
        self.assertIsNone(self.get('selection').data['selection'])

    def test_content_withdrawal_is_rechecked_on_every_read(self):
        record = self.record()
        RecommendationAnime.objects.create(bangumi_id=110001, title_zh='公开作品', nsfw=None)
        record.anime.bgm_id = 110001; record.anime.save()
        self.assertEqual(self.get('records').data['results'], [])
        with patch('anime.home_views.recheck_records', return_value=False):
            self.assertEqual(self.get('selection').status_code, 409)

    def test_featured_uses_only_reviewed_snapshots_and_is_bounded(self):
        for number, status in enumerate(['approved', 'removal_requested', 'pending', 'rejected']):
            FeaturedSubmission.objects.create(user=self.other, chinese_title=f'专栏 {number}', review='已审核观点' * 300,
                audit_status=status)
        rows = self.get('featured').data['results']
        self.assertEqual(len(rows), 2)
        self.assertEqual({row['title'] for row in rows}, {'专栏 0', '专栏 1'})
        self.assertTrue(all(len(row['excerpt']) <= 241 for row in rows))

    def test_revocation_during_summary_serialization_discards_payload(self):
        from .home_views import record_summary
        record = self.record()
        def revoke(row, request):
            result = record_summary(row, request)
            Anime.objects.filter(pk=record.anime_id).update(is_active=False)
            return result
        with patch('anime.home_views.record_summary', side_effect=revoke):
            result = self.get('records')
        self.assertEqual(result.status_code, 409)
        self.assertNotIn('results', result.data)

    def test_bounded_queries_no_counts_writes_or_full_review_selection(self):
        for number in range(40):
            self.record(number)
        with CaptureQueriesContext(connection) as queries:
            response = self.get('records')
        self.assertEqual(len(response.data['results']), 6)
        self.assertLess(len(queries), 12)
        selects = [q['sql'].upper() for q in queries]
        self.assertTrue(any('LIMIT 6' in q for q in selects))
        self.assertFalse(any(q.lstrip().startswith(('UPDATE ', 'INSERT ', 'DELETE ')) for q in selects))
        self.assertFalse(any('COUNT(' in q for q in selects))
        self.assertTrue(any('SUBSTR(' in q or 'SUBSTRING(' in q for q in selects))

    def test_public_reads_ignore_expired_auth_and_cannot_change_owner_or_budget(self):
        self.client.credentials(HTTP_AUTHORIZATION='Bearer deliberately-expired')
        self.assertEqual(self.get('records').status_code, 200)
        for params in ({'user': self.other.pk}, {'page_size': 'all'}, {'limit': 100000}):
            self.assertEqual(self.get('records', **params).status_code, 400)
        self.assertEqual(self.client.post(reverse('anime_api:home-records'), {}).status_code, 405)
