from datetime import date
from unittest.mock import patch
from django.contrib.auth import get_user_model
from django.core import signing
from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITransactionTestCase
from anime.models import Anime, UserAnimeRecord, WatchPlan, WatchEvent
from recommendations.models import RecommendationAnime, RecommendationPreference
from recommendations import quick_pick as pick


class QuickPickTests(APITransactionTestCase):
    def setUp(self):
        cache.clear()
        self.user=get_user_model().objects.create_user('picker-owner')
        self.other=get_user_model().objects.create_user('picker-other')
        clock=patch('django.utils.timezone.localdate',return_value=date(2026,12,6))
        clock.start();self.addCleanup(clock.stop)

    def work(self,identity,**changes):
        values=dict(title_zh=f'选片合成作品 {identity}',title_jp='',score=8,tags='日常',nsfw=False,
            season='2020-4',status_type='TV',source_release='2020-04-03',rating_count=1000,
            discovery_regions='|日本|',discovery_metadata_version=1)
        values.update(changes)
        return RecommendationAnime.objects.create(bangumi_id=identity,**values)

    def own(self,identity=None,**changes):
        a=Anime.objects.create(chinese_title=f'私人作品 {identity} {UserAnimeRecord.objects.count()}',airing_period='2020-4',bgm_id=identity,base_tags=['日常'])
        return UserAnimeRecord.objects.create(user=self.user,anime=a,watch_status='plan',review='不应被读取的长评',**changes)

    def read(self,private=False,status=200,**params):
        r=self.client.get('/api/quick-pick/'+('mine/' if private else ''),params)
        self.assertEqual(r.status_code,status,getattr(r,'data',None));self.assertIn('no-store',r['Cache-Control'])
        return r.data

    def test_anonymous_public_read_never_reads_private_or_writes(self):
        self.work(1);self.client.credentials(HTTP_AUTHORIZATION='Bearer invalid')
        with CaptureQueriesContext(connection) as queries:data=self.read()
        self.assertEqual(data['owner_id'],None);self.assertEqual(data['source'],'public');self.assertEqual(len(data['results']),1)
        sql='\n'.join(q['sql'].lower() for q in queries)
        for private in ('anime_useranimerecord','auth_user','recommendationpreference','insert ','update ','delete ','synopsis'):
            self.assertNotIn(private,sql)
        self.assertEqual(WatchPlan.objects.count(),0)

    def test_full_cycle_is_three_three_two_without_repeats(self):
        for n in range(1,9):self.work(n)
        data=self.read();ids=[]
        for size,seen in ((3,3),(3,6),(2,8)):
            self.assertEqual(len(data['results']),size);self.assertEqual(data['seen'],seen)
            ids.extend(r['bangumi_id'] for r in data['results'])
            repeated=self.read(cursor=data['cursor']);self.assertEqual(repeated['results'],data['results'])
            if data['next']:data=self.read(cursor=data['next'])
        self.assertIsNone(data['next']);self.assertEqual(sorted(ids),list(range(1,9)))

    def test_default_public_admission_and_filters_stay_strict(self):
        self.work(1);self.work(2,tags='科幻',status_type='Movie')
        for n,changes in enumerate(({'nsfw':True},{'nsfw':None},{'recommendation_eligible':False},{'discovery_excluded':True},{'rating_count':99},{'source_release':'2030-04-03'},{'source_release':''},{'discovery_regions':'|美国|'},{'status_type':'短片'}),10):self.work(n,**changes)
        self.assertEqual(self.read()['count'],2)
        self.assertEqual([r['bangumi_id'] for r in self.read(tag='科幻',type='剧场版')['results']],[2])
        self.assertEqual(self.read(tag='科幻',type='TV')['count'],0)

    def test_empty_result_replay_and_small_pool_have_no_fake_next_group(self):
        d=self.read();self.assertEqual(d['results'],[]);self.assertEqual(self.read(cursor=d['cursor'])['count'],0)
        self.work(1);self.work(2);d=self.read();self.assertEqual(d['count'],2);self.assertIsNone(d['next'])

    def test_changed_conditions_membership_or_day_reject_old_cursor(self):
        self.work(1);d=self.read()
        self.read(cursor=d['cursor'],tag='日常',status=409)
        self.work(2);self.read(cursor=d['cursor'],status=409)
        d=self.read()
        with patch('django.utils.timezone.localdate',return_value=date(2026,12,7)):self.read(cursor=d['cursor'],status=409)
        self.read(cursor=d['cursor']+'x',status=409)
        with patch('django.core.signing.time.time',return_value=10):old=signing.dumps({'digest':'x','seed':'a'*32,'offset':0},salt=pick.SALT)
        self.read(cursor=old,status=409)

    def test_unknown_or_repeated_inputs_do_not_widen_scope(self):
        for params in ({'owner_id':'1'},{'tag':'不存在'},{'type':'Unknown'},{'cursor':'x'*1501},{'scope':'all'},{'min_votes':'0'}):self.read(status=400,**params)
        self.assertEqual(self.client.get('/api/quick-pick/?tag=日常&tag=科幻').status_code,400)

    def test_private_requires_login_and_stays_owner_bound(self):
        self.read(private=True,status=401);self.client.force_authenticate(self.user)
        mine=self.own();d=self.read(private=True);self.assertEqual(d['owner_id'],self.user.pk)
        self.assertEqual(d['results'][0]['record_id'],mine.pk);self.assertEqual(d['results'][0]['bangumi_id'],None)
        self.client.force_authenticate(self.other);self.assertEqual(self.read(private=True)['count'],0)
        self.read(private=True,cursor=d['cursor'],status=409)
        self.read(cursor=d['cursor'],status=409)

    def test_private_uses_actual_wishlist_and_does_not_guess_unlinked_format(self):
        self.work(1,status_type='Movie');linked=self.own(1);local=self.own()
        completed=self.own();completed.watch_status='completed';completed.save()
        self.client.force_authenticate(self.user)
        self.assertEqual(self.read(private=True)['count'],2)
        d=self.read(private=True,type='剧场版');self.assertEqual([r['record_id'] for r in d['results']],[linked.pk])
        d=self.read(private=True,tag='日常');self.assertEqual(d['count'],2)
        self.assertTrue(any(r['record_id']==local.pk and r['type']=='' for r in d['results']))

    def test_private_title_tags_and_poster_are_owned_and_no_notes_read(self):
        row=self.own();row.private_chinese_title='独立私人片名';row.private_base_tags=['科幻'];row.private_poster_url='https://media.example.test/own.jpg';row.save()
        self.client.force_authenticate(self.user)
        before=list(UserAnimeRecord.objects.values())
        with CaptureQueriesContext(connection) as queries:d=self.read(private=True,tag='科幻')
        self.assertEqual(d['results'][0]['title'],'独立私人片名');self.assertIn('own.jpg',d['results'][0]['cover'])
        self.assertNotIn('长评',str(d));self.assertEqual(before,list(UserAnimeRecord.objects.values()))
        sql='\n'.join(q['sql'].lower() for q in queries)
        for field in ('"review"','"personal_score"','"private_description"','insert ','update '):self.assertNotIn(field,sql)
        self.assertEqual(WatchEvent.objects.count(),0);self.assertEqual(RecommendationPreference.objects.count(),0)

    def test_owner_status_change_invalidates_remainder(self):
        self.client.force_authenticate(self.user)
        row=self.own();d=self.read(private=True);row.watch_status='watching';row.save()
        self.read(private=True,cursor=d['cursor'],status=409)

    def test_capacity_is_explicit_and_never_silently_truncates(self):
        self.work(1)
        with patch.object(pick,'MAX_PUBLIC',0):self.read(status=503)

    def slots(self, status=200, private=False, **params):
        response = self.client.get('/api/quick-pick/v2/' + ('mine/' if private else ''), params)
        self.assertEqual(response.status_code, status)
        self.assertIn('no-store', response['Cache-Control'])
        return response.data

    def test_slot_sampling_keeps_positions_and_consumes_only_replacements(self):
        for i in range(1, 11):
            self.work(i)
        d = self.slots()
        seen = {x['key'] for x in d['results']}
        for group, (keep, total) in enumerate([('2',5),('12',6),('1',8),('1',10)], 2):
            old = d
            d = self.slots(cursor=d['cursor'], keep=keep)
            self.assertEqual((d['seen'], d['group'], d['remaining']), (total, group, 10-total))
            for i, item in enumerate(d['results']):
                if str(i+1) in keep:
                    self.assertEqual(item, old['results'][i])
                else:
                    self.assertNotIn(item['key'], seen)
                    seen.add(item['key'])
            self.assertEqual(self.slots(cursor=d['cursor'])['results'], d['results'])
        self.assertEqual(len(seen), 10)
        self.assertIsNone(d['next'])
        self.slots(400, cursor=d['cursor'], keep='1')

    def test_slot_partial_tail_and_replay(self):
        self.assertEqual(self.slots()['slots'], [])
        for i in range(1,5):
            self.work(i)
        d = self.slots()
        last = self.slots(cursor=d['cursor'], keep='3')
        self.assertEqual(last['slots'], [1,3])
        self.assertEqual(last['results'][1], d['results'][2])
        self.assertEqual(self.slots(cursor=d['next'])['results'], last['results'][:1])
        for keep in ('123','11','4','21','0','x'):
            self.slots(400, cursor=d['cursor'], keep=keep)
        self.slots(400, keep='1')
        self.slots(400, record_id='1')
        self.slots(409, cursor=d['cursor']+'!')
        self.slots(409, cursor=d['cursor'], tag='日常')
        self.slots(409, cursor=self.read()['cursor'])
        self.read(status=409, cursor=d['cursor'])
        with patch('django.core.signing.time.time', return_value=10):
            expired = self.slots()['cursor']
        self.slots(409, cursor=expired)

    def test_slot_progress_must_be_from_same_round(self):
        for i in range(1,9):
            self.work(i)
        a = self.slots()
        b = self.slots(cursor=a['next'])
        c = self.slots(cursor=a['cursor'], progress=b['cursor'], keep='1')
        self.assertEqual(c['results'][0], a['results'][0])
        self.assertEqual(c['results'][1:], self.slots(cursor=b['next'])['results'])
        self.slots(409, cursor=b['cursor'], progress=a['cursor'], keep='1')
        self.slots(409, cursor=a['cursor'], progress=self.slots()['cursor'], keep='1')

    def test_slot_private_boundaries(self):
        self.slots(401, private=True)
        self.client.force_authenticate(self.user)
        records = [self.own() for _ in range(5)]
        d = self.slots(private=True)
        with CaptureQueriesContext(connection) as queries:
            b = self.slots(private=True, cursor=d['cursor'], keep='2')
        self.assertFalse(any(q['sql'].lower().startswith(('update ', 'insert ', 'delete ')) for q in queries))
        self.assertEqual(b['results'][1], d['results'][1])
        self.assertNotIn('长评',str(b))
        self.slots(409, cursor=d['cursor'])
        self.client.force_authenticate(self.other)
        self.slots(409, private=True, cursor=d['cursor'])
        self.client.force_authenticate(self.user)
        records[0].watch_status='watching'
        records[0].save()
        self.slots(409, private=True, cursor=d['cursor'], keep='2')

    def test_options_do_not_choose_or_query_database(self):
        with CaptureQueriesContext(connection) as queries:r=self.client.get('/api/quick-pick/options/')
        self.assertEqual(r.status_code,200);self.assertIn('日常',r.data['filters']['tags']);self.assertEqual(len(queries),0)
        self.assertEqual(self.client.get('/api/quick-pick/options/?owner_id=1').status_code,400)
