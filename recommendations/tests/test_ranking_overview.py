from unittest.mock import patch
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from .test_rankings_d1 import RankingFixture


class RankingOverviewTests(RankingFixture,APITransactionTestCase):
    def setUp(self):
        super().setUp()
        self.work(1,score=8,votes=1000,source_release='2020-04-03')
        self.work(2,score=10,votes=1,source_release='2000-04-03')
        self.work(3,score=0,votes=0,source_release='1990-04-03')
        self.work(4,votes=None,collection=None)
        self.work(5,score=9,votes=500);self.raw[-1]['score']=8
        self.work(6,score=9,votes=1000,source_release='2027-01-01')
        self.publish()

    def get(self,path,**params):return self.client.get('/api/rankings/'+path,params)

    def test_overview_uses_complete_cohort_but_explicit_representative_requirements(self):
        with CaptureQueriesContext(connection) as queries:response=self.get('overview/')
        self.assertEqual(response.status_code,200,response.data)
        data=response.data
        self.assertEqual(data['statistics']['sample_count'],5)
        self.assertEqual(data['representative_count'],1)
        self.assertEqual([r['bangumi_id'] for r in data['results']],[1])
        self.assertIsNone(data['results'][0]['rank'])
        self.assertEqual(data['representative_policy']['minimum_votes'],100)
        for text in ('anime_useranimerecord','auth_user','insert into','update ','delete from'):
            self.assertNotIn(text,'\n'.join(q['sql'].lower() for q in queries))

    def test_merit_browse_retains_all_sample_groups_and_dates_are_explicit(self):
        data=self.get('explore/').data
        self.assertEqual(data['count'],5)
        self.assertEqual([r['bangumi_id'] for r in data['results']],[1,2,3,4,5])
        self.assertEqual(self.get('explore/',sort='oldest').data['results'][0]['bangumi_id'],3)
        self.assertEqual(self.get('explore/',sort='newest').data['results'][0]['bangumi_id'],1)
        self.assertEqual(self.get('explore/',release='all').data['count'],6)
        self.assertEqual(self.get('overview/',release='all').data['representative_count'],1)

    def test_same_query_context_is_shared_and_changes_are_bound(self):
        first=self.get('overview/').data
        self.assertEqual(self.get('explore/',context=first['context']).status_code,200)
        self.assertEqual(self.get('stats/',context=first['context']).status_code,200)
        self.assertEqual(self.get('explore/',sort='oldest',context=first['context']).status_code,409)
        self.assertEqual(self.get('overview/',page=2,context=first['context']).status_code,400)
        self.assertEqual(self.get('',sort='oldest').status_code,400)
        self.assertEqual(self.get('overview/',mine='plan').status_code,400)

    def test_source_changes_cannot_mix_statistics_and_representatives(self):
        with patch('recommendations.ranking_views.current',return_value=False):self.assertEqual(self.get('overview/').status_code,409)
        low=self.get('overview/',score_band='unrated').data
        self.assertEqual(low['statistics']['sample_count'],1)
        self.assertEqual(low['results'],[])
        self.assertEqual(self.get('explore/',score_band='unrated',context=low['context']).data['count'],1)
