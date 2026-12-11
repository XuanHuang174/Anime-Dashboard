from datetime import timedelta
from unittest.mock import patch

from django.db import connection
from django.test import SimpleTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase

from recommendations.airing_models import AiringSnapshot, AiringState
from recommendations.airing_schedule import publish_schedule
from recommendations.season_airing import card_schedules
from recommendations.tests.test_airing_f1 import NOW, build, catalog
from recommendations.tests import test_season_c2 as season_fixtures


class CardScheduleTests(SimpleTestCase):
    def source(self):
        event = dict(build()['events'][0], canonical=True)
        return {'events':[event], 'unobserved':[], 'precise_ready':True}

    def test_confirmed_future_and_timezone_are_not_a_recurring_guess(self):
        source = self.source()
        result = card_schedules(source,{100,101,102},{101:4},NOW)
        self.assertEqual(result[100]['status'],'scheduled')
        self.assertEqual(result[100]['event']['start'],'2026-12-06T16:25:00+00:00')
        self.assertEqual(result[101]['status'],'weekday_only')
        self.assertIsNone(result[101]['event'])
        self.assertEqual(result[102]['status'],'missing')
        later = card_schedules(source,{100},{},NOW+timedelta(days=1))[100]
        self.assertEqual(later['status'],'no_upcoming')
        self.assertIsNone(later['event'])

    def test_stale_and_conflicting_or_withdrawn_times_cannot_be_next_episode(self):
        source = self.source()
        source['precise_ready'] = False
        result = card_schedules(source,{100},{},NOW)[100]
        self.assertEqual(result['status'],'stale')
        for flag, status in [('conflict','conflict'),('deleted','cancelled')]:
            source = self.source()
            source['events'][0].update({flag:True,'canonical':False})
            result = card_schedules(source,{100},{},NOW)[100]
            self.assertEqual(result['status'],status)
            self.assertIsNone(result['event'])
        source = self.source()
        source['unobserved'],source['events'] = source['events'],[]
        result = card_schedules(source,{100},{},NOW)[100]
        self.assertEqual(result['status'],'unobserved')
        self.assertIsNone(result['event'])


@override_settings(AWS_S3_CUSTOM_DOMAIN='media.example.test')
class SeasonAiringAPITests(APITransactionTestCase):
    # Reuse fixture helpers without inheriting and rerunning the older suite.
    work = season_fixtures.SeasonAPITests.work
    get = season_fixtures.SeasonAPITests.get

    def setUp(self):
        self.clock = patch('django.utils.timezone.now',return_value=NOW)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.work(100,title_jp=catalog()[0]['title_jp'])
        publish_schedule(build(),expected_revision=0,catalog_rows=catalog,reconcile=False)

    def test_list_enriches_from_published_snapshot_without_network_or_writes(self):
        with patch('requests.get',side_effect=AssertionError('No fetching from GET')), CaptureQueriesContext(connection) as queries:
            response = self.get()
        self.assertEqual(response.status_code,200)
        item = response.data['results'][0]
        self.assertEqual(item['airing']['status'],'scheduled')
        self.assertEqual(item['airing']['href'],'/discover/100')
        self.assertEqual(response.data['airing']['timezone'],'Asia/Shanghai')
        self.assertEqual(response.data['airing']['status'],'fresh')
        self.assertIsNone(item['broadcast_time'])  # No permanent work-level time.
        for sql in (q['sql'].lower() for q in queries):
            for forbidden in ('insert into','update ','delete from','auth_user','anime_useranimerecord'):
                self.assertNotIn(forbidden,sql)

    def test_more_cards_do_not_add_per_work_queries(self):
        with CaptureQueriesContext(connection) as one:
            self.assertEqual(self.get().status_code,200)
        for identity in range(101,124):
            self.work(identity)
        with CaptureQueriesContext(connection) as many:
            response = self.get()
        self.assertEqual(len(response.data['results']),24)
        self.assertEqual(len(one),len(many))

    def test_published_revision_invalidates_signed_pages_and_removed_work_stays_absent(self):
        first = self.get().data
        AiringState.objects.update(revision=2)
        self.assertEqual(self.get(snapshot=first['snapshot']).status_code,409)
        from recommendations.models import RecommendationAnime
        RecommendationAnime.objects.filter(bangumi_id=100).update(nsfw=True)
        self.assertEqual(self.get().data['results'],[])

    def test_expired_snapshot_is_explicit_reference_and_corruption_fails_closed(self):
        with patch('django.utils.timezone.now',return_value=NOW+timedelta(days=2)):
            data = self.get().data
        self.assertEqual(data['airing']['status'],'stale')
        self.assertEqual(data['results'][0]['airing']['status'],'stale')
        body = build()
        body['events'][0]['episode'] = 900
        AiringSnapshot.objects.update(body=body)
        self.assertEqual(self.get().status_code,503)
