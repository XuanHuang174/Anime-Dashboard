from datetime import timedelta
from unittest.mock import patch
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from anime.models import Anime, UserAnimeRecord
from recommendations.models import RecommendationAnime
from recommendations.creator_models import CreatorFollow
from recommendations import creator_workspace as workspace
from recommendations.credits_models import CreditsSnapshot
from recommendations.credits_source import ArchivePlan
from recommendations.credits_store import publish_batch
from .test_creators import CreatorScopedHTTPTests

ROOT = '/api/recommendations/'
ENTITY = ROOT + 'credits/entities/studio/201/workspace/'
FOLLOWS = ROOT + 'creators/follows/workspace/'


@override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=True, RECOMMENDATION_CREDITS_VOICE_ACTOR_ENABLED=True)
class CreatorWorkspaceHTTPTests(TransactionTestCase):
    setUp = CreatorScopedHTTPTests.setUp
    publish = CreatorScopedHTTPTests.publish

    def record(self, identity=1, user=None, **extra):
        anime = Anime.objects.create(chinese_title=f'合成私人作品 {UserAnimeRecord.objects.count()}', airing_period='2026-1')
        return UserAnimeRecord.objects.create(user=user or self.user, anime=anime, verified_bangumi_id=identity, **extra)

    def test_silent_probe_matches_data_and_tracks_private_follow_score_and_profile_changes(self):
        path=ROOT+'creators/refresh/'
        data=self.client.get(ENTITY).data
        probe=self.client.get(path,{'mode':'entity','kind':'studio','person_id':201})
        self.assertEqual(probe.status_code,200,probe.data)
        self.assertEqual(probe.data['refresh_revision'],data['refresh_revision'])
        self.assertIn('no-store',probe['Cache-Control'])
        self.assertEqual(data['profile']['source_reference'],'https://bgm.tv/person/201')
        self.record(watch_status='completed',personal_score='8.0')
        self.assertNotEqual(self.client.get(path,{'mode':'entity','kind':'studio','person_id':201}).data['refresh_revision'],data['refresh_revision'])
        self.assertEqual(self.client.get(path,{'mode':'entity'}).status_code,400)
        self.assertEqual(self.client.get(path,{'mode':'follows','person_id':201}).status_code,400)

    def test_statistics_deduplicate_identity_and_only_include_own_confirmed_completed_scores(self):
        self.record(watch_status='completed', personal_score='8.0')
        self.record(watch_status='completed', personal_score='9.5')
        self.record(watch_status='watching', personal_score='10.0')
        self.record(identity=None, watch_status='completed', personal_score='1.0')
        other = get_user_model().objects.create_user('creator-stats-other')
        self.record(user=other, watch_status='completed', personal_score='2.0')
        with patch('socket.socket', side_effect=AssertionError('No upstream')):
            result = self.client.get(ENTITY)
        self.assertEqual(result.status_code, 200, result.data)
        stats = result.data['statistics']
        self.assertEqual((stats['total'], stats['recorded'], stats['completed'], stats['watching'], stats['rated_completed'], stats['average_score']), (1, 1, 1, 0, 1, 9.5))
        self.assertNotIn('personal_score', result.data)

    def test_unrated_and_unconfirmed_records_do_not_invent_average_or_completion(self):
        self.record(watch_status='watching', personal_score='10.0')
        self.record(identity=None, watch_status='completed', personal_score='9.9')
        stats = self.client.get(ENTITY).data['statistics']
        self.assertEqual((stats['completed'], stats['watching'], stats['average_score']), (0, 1, None))
        self.assertFalse(self.client.get(ENTITY).data['follow'])

    def test_private_follow_state_is_embedded_only_for_current_account(self):
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=201, note='本人的备注', pinned=True)
        result = self.client.get(ENTITY)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data['follow']['note'], '本人的备注')
        self.assertIn('no-store', result['Cache-Control'])
        other = get_user_model().objects.create_user('creator-follow-other')
        self.client.force_authenticate(other)
        self.assertIsNone(self.client.get(ENTITY).data['follow'])

    def test_workspace_score_change_during_read_returns_409(self):
        record = self.record(watch_status='completed', personal_score='8.0')
        original = workspace.reads.read
        def read_then_change(operation):
            data = original(operation)
            UserAnimeRecord.objects.filter(pk=record.pk).update(personal_score='9.0')
            return data
        with patch.object(workspace.reads, 'read', side_effect=read_then_change):
            self.assertEqual(self.client.get(ENTITY).status_code, 409)

    def test_follow_cards_search_visible_names_aliases_notes_and_private_unavailable_entries(self):
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=201, note='年度力推')
        CreatorFollow.objects.create(user=self.user, kind='voice_actor', person_id=101, pinned=True)
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=999, note='资料缺失仍保留')
        for query in ({'q': '合成动画'}, {'q': '年度力推'}, {'q': '201'}):
            result = self.client.get(FOLLOWS, query)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual([r['person_id'] for r in result.data['results']], [201])
        result = self.client.get(FOLLOWS)
        aliases = self.client.get(FOLLOWS, {'q': 'ＳＹＮＴＨＥＴＩＣ ＡＣＴＯＲ'})
        self.assertEqual([r['person_id'] for r in aliases.data['results']], [101])
        self.assertEqual(result.data['total'], 3)
        self.assertEqual(result.data['results'][0]['person_id'], 101)
        missing = next(r for r in result.data['results'] if r['person_id'] == 999)
        self.assertIsNone(missing['public_profile'])
        self.assertEqual(missing['note'], '资料缺失仍保留')
        other = get_user_model().objects.create_user('creator-list-other')
        self.client.force_authenticate(other)
        self.assertEqual(self.client.get(FOLLOWS).data['total'], 0)

    def test_disabled_expired_and_unsafe_public_facts_never_leak_names(self):
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=201, note='私人备注')
        for toggle in ('disabled', 'expired', 'unsafe'):
            if toggle == 'expired':
                CreditsSnapshot.objects.update(source_at=timezone.now() - timedelta(days=46))
            if toggle == 'unsafe':
                CreditsSnapshot.objects.update(source_at=timezone.now() - timedelta(days=1))
                RecommendationAnime.objects.update(nsfw=True)
            with override_settings(RECOMMENDATION_CREDITS_STUDIO_ENABLED=toggle != 'disabled'):
                result = self.client.get(FOLLOWS)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertIsNone(result.data['results'][0]['public_profile'])
            self.assertEqual(result.data['results'][0]['note'], '私人备注')
            self.assertNotIn('合成公司', str(result.data))
            self.assertEqual(self.client.get(FOLLOWS, {'q': '合成公司'}).data['count'], 0 if toggle != 'disabled' else 1)

    def test_follow_workspace_rejects_foreign_or_invalid_parameters_and_stale_pages(self):
        CreatorFollow.objects.bulk_create([CreatorFollow(user=self.user, kind='studio', person_id=i) for i in range(1, 26)])
        first = self.client.get(FOLLOWS)
        self.assertEqual(first.status_code, 200, first.data)
        second = self.client.get(FOLLOWS, {'page': 2, 'revision': first.data['revision']})
        self.assertEqual(len(second.data['results']), 5)
        ids = [r['person_id'] for r in first.data['results'] + second.data['results']]
        self.assertEqual(len(set(ids)), 25)
        self.assertEqual(self.client.get(FOLLOWS, {'page': 2, 'revision': 99}).status_code, 409)
        for query in ('?user=123', '?page=1&page=2', '?q=' + 'x'*101, '?pinned=yes', '?page=0'):
            self.assertEqual(self.client.get(FOLLOWS + query).status_code, 400)

    def test_follow_mutation_during_workspace_read_invalidates_old_cards(self):
        from recommendations import creator_follows
        CreatorFollow.objects.create(user=self.user, kind='studio', person_id=201)
        original = workspace.reads.read
        def read_then_change(operation):
            data = original(operation)
            creator_follows.mutate(self.user, 'studio', 201, {'revision': 0, 'note': '新备注'}, action='update')
            return data
        with patch.object(workspace.reads, 'read', side_effect=read_then_change):
            self.assertEqual(self.client.get(FOLLOWS).status_code, 409)
