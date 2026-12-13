import copy
import io
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch, Mock
from uuid import uuid4

from django.conf import settings
from django.core.management import call_command, CommandError
from django.db import connection, connections
from django.test import SimpleTestCase, TransactionTestCase

from recommendations.airing_sources import (source_time, programmes, xml_rows, SourceClient, collect, stamp, VERSION)
from recommendations.airing_schedule import build_schedule, publish_schedule, read_schedule, schedule_changes, CATALOG_FIELDS
from recommendations.catalog_refresh import digest
from recommendations.airing_models import AiringSnapshot, AiringState
from recommendations.models import RecommendationAnime

NOW=datetime(2026,12,6,12,tzinfo=timezone.utc)


def raw_program(**changes):
    return dict(PID='1',TID='10',ChID='19',Count='8',StTime='2026-12-07 01:25:00',
        EdTime='2026-12-07 01:55:00',StOffset='300',Flag='0',Deleted='0',Warn='1',Revision='1',
        LastUpdate='2026-12-06 12:00:00',**{}) | changes


def xml(kind,rows):
    return (f'<{kind}LookupResponse><Result><Code>200</Code></Result><{kind}Items>'+''.join(
        f'<{kind}Item>'+''.join(f'<{k}>{v}</{k}>' for k,v in row.items())+f'</{kind}Item>' for row in rows)
        +f'</{kind}Items></{kind}LookupResponse>').encode()


def rehash(body):
    body={k:v for k,v in body.items() if k!='id'}
    return {'id':digest(body),**body}


def bundle():
    parsed,_=programmes([raw_program()])
    return rehash({'version':VERSION,'observed_at':NOW.isoformat(),
        'window':['2026-12-01T00:00:00+00:00','2027-01-05T00:00:00+00:00'],
        'mode':'full','parent':None,'receipts':[], 'programmes':list(parsed.values()),'invalid_programmes':[],
        'titles':[{'TID':'10','Title':'テスト 第2期','FirstYear':'2026','FirstMonth':'10','Cat':'1'}],
        'channels':[{'ChID':'19','ChName':'TOKYO MX','ChGID':'1'},{'ChID':'57','ChName':'ネット','ChGID':'7'}],
        'bangumi_data':[{'title':'テスト 第2期','type':'tv','lang':'ja','begin':'2026-10-01T00:00:00Z',
            'broadcast':'R/2026-10-01T00:00:00Z/P7D','sites':[{'site':'bangumi','id':'100'},{'site':'netflix','id':'999'}]}]})


def catalog():
    return [{'bangumi_id':100,'title_zh':'测试 第二季','title_jp':'テスト 第2期','nsfw':False,
             'discovery_excluded':False,'discovery_regions':'|日本|','discovery_type':'TV',
             'discovery_year':2026,'discovery_month':10}]


def build(source=None,rows=None,clock=NOW,**kwargs):
    with patch('recommendations.airing_schedule.timezone.now',return_value=clock):
        return build_schedule(source or bundle(), rows or catalog(), {'19':'TOKYO MX'},year=2026,quarter=10,**kwargs)


class AdapterTests(SimpleTestCase):
    def test_failed_collection_does_not_replace_output_or_leave_a_lock(self):
        folder=Path(settings.BASE_DIR)/'.tools'/'f1-collector-tests'/uuid4().hex
        target=folder/'source.json'
        with patch('recommendations.management.commands.collect_airing_sources.collect',side_effect=ValueError('upstream incomplete')):
            with self.assertRaises(CommandError):
                call_command('collect_airing_sources',start='2026-12-01T00:00:00Z',end='2027-01-05T00:00:00Z',output=target,stdout=io.StringIO())
        self.assertFalse(target.exists());self.assertFalse((folder/'.collect-airing.lock').exists())
        target.write_text('original',encoding='utf-8')
        with self.assertRaises(CommandError):
            call_command('collect_airing_sources',start='2026-12-01T00:00:00Z',end='2027-01-05T00:00:00Z',output=target,stdout=io.StringIO())
        self.assertEqual(target.read_text(encoding='utf-8'),'original')

    def test_offline_report_has_no_database_queries(self):
        folder=Path(settings.BASE_DIR)/'.tools'/'f1-offline-tests'/uuid4().hex;folder.mkdir(parents=True)
        captured=rehash({'version':'public-airing-catalog.f1.v1','year':2026,'quarter':10,'rows':catalog(),'weekdays':[]})
        for filename,value in [('source.json',bundle()),('catalog.json',captured),('channels.json',{'19':'TOKYO MX'})]:
            (folder/filename).write_text(json.dumps(value),encoding='utf-8')
        with patch('recommendations.airing_schedule.timezone.now',return_value=NOW):
            call_command('publish_airing_schedule',source=folder/'source.json',catalog_file=folder/'catalog.json',channels=folder/'channels.json',
                         year=2026,quarter=10,report=folder/'report.json',stdout=io.StringIO())
        self.assertTrue((folder/'report.json').exists())

    def test_timezone_extended_hour_and_offset_not_double_applied(self):
        self.assertEqual(source_time('2026-12-06 25:30:00').isoformat(),'2026-12-06T16:30:00+00:00')
        row=build()['events'][0]
        self.assertEqual(row['start'],'2026-12-06T16:25:00+00:00')
        self.assertEqual(row['display_date'],'2026-12-07')
        self.assertEqual(row['offset'],300)
        for bad in ('2026-12-06 48:00:00','2026-13-06 12:00:00','2026-12-06 25:60:00'):
            with self.assertRaises(ValueError):source_time(bad)
        with self.assertRaises(ValueError):stamp('2026-12-06T12:00:00')

    def test_xml_app_error_entities_duplicate_ids_and_capacity_fail_closed(self):
        empty=b'<ProgLookupResponse><Result><Code>404</Code></Result></ProgLookupResponse>'
        self.assertEqual(xml_rows(empty,'Prog',empty_is_valid=True),[])
        with self.assertRaises(ValueError):xml_rows(empty,'Prog')
        for raw in (b'<ProgLookupResponse><Result><Code>500</Code></Result></ProgLookupResponse>',
                    b'<!DOCTYPE x [<!ENTITY y "boom">]><x/>',b'<bad',xml('Prog',[raw_program(),raw_program()]),
                    xml('Prog',[raw_program(PID=str(i+1)) for i in range(5000)])):
            with self.assertRaises(ValueError):xml_rows(raw,'Prog')
        self.assertEqual(len(xml_rows(xml('Prog',[raw_program()]),'Prog')),1)

    def test_bad_or_conflicting_programme_is_quarantined_not_previous_value(self):
        rows,pending=programmes([raw_program(),raw_program(StTime='bad')])
        self.assertEqual(rows,{})
        self.assertEqual(len(pending),1)
        for patcher in ({'Flag':'16'},{'Deleted':'2'},{'Count':'8-9'},{'StOffset':'bad'},{'EdTime':'2026-12-07 01:00:00'}):
            self.assertFalse(programmes([raw_program(**patcher)])[0])

    def test_download_bound_delay_and_original_raw_receipt(self):
        session=Mock();response=Mock();response.url='https://cal.syoboi.jp/db.php';response.iter_content.return_value=[b'abc']
        session.get.return_value.__enter__=Mock(return_value=response);session.get.return_value.__exit__=Mock(return_value=False)
        sleeps=[];raw=[];client=SourceClient(session=session,sleep=sleeps.append,clock=lambda:1,raw_sink=lambda i,b:raw.append((i,b)))
        client.get(response.url);client.get(response.url)
        self.assertEqual(sleeps,[1.1]);self.assertEqual(raw,[(1,b'abc'),(2,b'abc')])
        self.assertEqual(client.receipts[0]['bytes'],3)
        with self.assertRaises(ValueError):client.get('https://evil.example/a')
        response.iter_content.return_value=[b'x'*10]
        with patch('recommendations.airing_sources.MAX_BYTES',5):
            with self.assertRaises(ValueError):client.get(response.url)

    def test_same_revision_only_allows_newer_explicit_cancellation(self):
        previous = bundle()
        previous['programmes'][0]['revision'] = 0
        previous = rehash(previous)

        def observe(base, **fields):
            client = Mock(receipts=[])
            client.get.side_effect = [
                xml('Prog', [raw_program(**fields)]), xml('Ch', base['channels']),
                xml('Title', base['titles']), json.dumps({'items': base['bangumi_data']}),
            ]
            return collect(*map(stamp, base['window']), client=client, previous=base,
                           observed_at=stamp(base['observed_at']) + timedelta(hours=1))

        deleted = dict(Revision='0', Deleted='1', LastUpdate='2026-12-06 13:00:00')
        result = observe(previous, **deleted)
        self.assertTrue(result['programmes'][0]['deleted'])
        self.assertEqual(schedule_changes(build(previous), build(result, clock=NOW+timedelta(hours=1)))['cancelled'], ['syoboi:1'])
        self.assertTrue(observe(result, **deleted)['programmes'][0]['deleted'])
        for change in [dict(LastUpdate='2026-12-06 12:00:00'), dict(LastUpdate='2026-12-06 11:00:00'),
                       dict(Count='9'), dict(TID='11'), dict(ChID='57'), dict(StOffset='0'),
                       dict(StTime='2026-12-07 01:30:00'), dict(Flag='8')]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'revision'):
                observe(previous, **(deleted | change))
        with self.assertRaisesRegex(ValueError, 'revision'):
            observe(result, Revision='0', Deleted='0', LastUpdate='2026-12-06 14:00:00')

    def test_delta_uses_watermark_and_updates_original_pid_without_recurrence(self):
        previous=bundle();changed=raw_program(StTime='2026-12-07 02:25:00',EdTime='2026-12-07 02:55:00',Revision='2')
        class Client:
            receipts=[]
            def get(self,url,params=None):
                if params and params['Command']=='ProgLookup':
                    self.params=params;return xml('Prog',[changed])
                if params and params['Command']=='ChLookup':return xml('Ch',previous['channels'])
                if params:return xml('Title',previous['titles'])
                return json.dumps({'items':previous['bangumi_data']}).encode()
        client=Client()
        source=collect(*map(stamp,previous['window']),client=client,previous=previous,observed_at=NOW+timedelta(hours=1))
        self.assertIn('LastUpdate',client.params);self.assertEqual(len(source['programmes']),1)
        self.assertEqual(source['programmes'][0]['revision'],2);self.assertEqual(source['parent'],previous['id'])
        # Persisted bundles and serverless jobs can encode the same window with
        # different offsets. Compare instants, not their ISO string spelling.
        from zoneinfo import ZoneInfo
        japanese=copy.deepcopy(previous)
        japanese['window']=[stamp(v).astimezone(ZoneInfo('Asia/Tokyo')).isoformat() for v in previous['window']]
        japanese=rehash(japanese)
        equivalent=collect(*map(stamp,japanese['window']),client=client,previous=japanese,observed_at=NOW+timedelta(hours=1))
        self.assertEqual(equivalent['mode'],'delta');self.assertEqual(equivalent['parent'],japanese['id'])
        with self.assertRaises(ValueError):collect(*map(stamp,previous['window']),client=client,previous=previous,observed_at=NOW+timedelta(days=3))
        changed['Revision']='0'
        with self.assertRaises(ValueError):collect(*map(stamp,previous['window']),client=client,previous=previous,observed_at=NOW+timedelta(hours=1))
        changed.update(Revision='3',StTime='2027-01-08 01:25:00',EdTime='2027-01-08 01:55:00')
        moved=collect(*map(stamp,previous['window']),client=client,previous=previous,observed_at=NOW+timedelta(hours=1))
        self.assertEqual(len(moved['programmes']),1)
        result=build(moved,clock=NOW+timedelta(hours=1))
        self.assertFalse(result['canonical']);self.assertFalse(result['events'][0]['in_window'])
        self.assertEqual(schedule_changes(build(previous),result)['rescheduled'],['syoboi:1'])


class MappingTests(SimpleTestCase):
    def test_platform_cycle_is_separate_and_never_becomes_tv_episode(self):
        source=bundle();source['programmes']=[];source['bangumi_data'][0]['broadcast']=''
        source['platform_meta']={'netflix':{'type':'onair','title':'Netflix','regions':['JP']}}
        source['bangumi_data'][0]['sites'][1].update(begin='2026-10-01T00:00:00Z',broadcast='R/2026-10-01T00:00:00Z/P7D')
        result=build(rehash(source))
        self.assertEqual(result['report']['coverage'],{'cycle_only':1})
        self.assertEqual(result['platforms'][0]['precision'],'platform_reference')
        self.assertFalse(result['events'])

    def test_past_episode_does_not_count_as_upcoming_coverage(self):
        source=bundle();source['programmes'][0].update(start='2026-12-02T00:00:00+00:00',end='2026-12-02T00:30:00+00:00')
        self.assertEqual(build(rehash(source))['report']['coverage'],{'cycle_only':1})

    def test_exact_bridge_exposes_episode_but_cycle_is_never_expanded(self):
        result=build()
        self.assertEqual(result['report']['coverage'],{'scheduled':1})
        self.assertEqual(result['canonical'],['syoboi:1']);self.assertEqual(len(result['events']),1)
        self.assertEqual(result['cycles'][0]['precision'],'cycle_reference')
        self.assertNotIn('netflix',json.dumps(result['events']))

    def test_site_id_season_and_number_never_fuzzily_assigned(self):
        for mutate in ('id','season','title','type','catalog'):
            source=bundle();rows=catalog()
            if mutate=='id':source['bangumi_data'][0]['sites'][0]['site']='mal'
            elif mutate=='season':source['titles'][0]['FirstMonth']='7'
            elif mutate=='title':source['titles'][0]['Title']='テスト 第1期'
            elif mutate=='type':source['bangumi_data'][0]['type']='web'
            else:rows[0]['title_jp']='テスト'
            result=build(rehash(source),rows)
            self.assertEqual(result['canonical'],[],mutate)

    def test_duplicate_bridge_or_multiple_source_titles_do_not_choose_one(self):
        source=bundle();source['bangumi_data']*=3
        self.assertFalse(build(rehash(source))['canonical'])
        source=bundle();source['titles'].append({**source['titles'][0],'TID':'11'})
        result=build(rehash(source));self.assertFalse(result['canonical'])
        self.assertEqual(result['report']['coverage'],{'conflict':1})

    def test_reviewed_mapping_requires_exact_evidence_and_cannot_override_boundary(self):
        source=bundle();source['titles'][0]['Title']='テスト 別表記';source=rehash(source)
        review={'tid':10,'bangumi_id':100,'source_title_hash':digest(source['titles'][0]),'reason':'人工核对作品官网与这一季的对应关系。'}
        self.assertTrue(build(source,overrides=[review])['canonical'])
        for patcher in ({'source_title_hash':'bad'},{'bangumi_id':101},{'reason':''}):
            with self.assertRaises(ValueError):build(source,overrides=[review|patcher])
        rows=catalog();rows[0]['nsfw']=True
        with self.assertRaises(ValueError):build(source,rows,overrides=[review])

    def test_rerun_unknown_episode_and_unreviewed_channel_stay_out(self):
        for patcher in ({'rerun':True},{'episode':None},{'channel':57},{'warning':'2'}):
            source=bundle();source['programmes'][0].update(patcher)
            result=build(rehash(source));self.assertFalse(result['canonical'])
        source=bundle();source['channels'][0]['ChName']='renamed'
        self.assertFalse(build(rehash(source))['canonical'])

    def test_multiple_channels_one_canonical_and_same_channel_conflict_blocks_episode(self):
        source=bundle();source['programmes'].append(source['programmes'][0]|{'pid':2,'channel':20})
        source['channels'].append({'ChID':'20','ChName':'AT-X'})
        with patch('recommendations.airing_schedule.timezone.now',return_value=NOW):
            result=build_schedule(rehash(source),catalog(),{'19':'TOKYO MX','20':'AT-X'},year=2026,quarter=10)
        self.assertEqual(len(result['events']),2);self.assertEqual(len(result['canonical']),1)
        source['programmes'].append(source['programmes'][0]|{'pid':3,'start':'2026-12-06T17:25:00+00:00'})
        self.assertFalse(build(rehash(source))['canonical'])

    def test_explicit_delete_reschedule_and_missing_have_distinct_meanings(self):
        first=build();second=copy.deepcopy(first)
        second['events'][0]['start']='2026-12-06T17:25:00+00:00'
        self.assertEqual(schedule_changes(first,second)['rescheduled'],['syoboi:1'])
        second['events'][0]['deleted']=True
        self.assertEqual(schedule_changes(first,second)['cancelled'],['syoboi:1'])
        second['events']=[]
        delta=schedule_changes(first,second)
        self.assertEqual(delta['cancelled'],[]);self.assertEqual(delta['unobserved'],['syoboi:1'])

    def test_unknown_cycle_timezone_and_bundle_tampering_rejected(self):
        source=bundle();source['bangumi_data'][0]['broadcast']='R/2026-10-01T12:00:00/P7D'
        self.assertFalse(build(rehash(source))['cycles'])
        source['titles'][0]['FirstMonth']='1'
        with self.assertRaises(ValueError):build(source)


class PublicationTests(TransactionTestCase):
    def setUp(self):
        clock=patch('recommendations.airing_schedule.timezone.now',return_value=NOW)
        clock.start();self.addCleanup(clock.stop)
        row=catalog()[0]
        RecommendationAnime.objects.create(bangumi_id=100,title_zh=row['title_zh'],title_jp=row['title_jp'],nsfw=False,
            season='2026-10',status_type='TV',discovery_regions='|日本|',source_release='2026-10-01',discovery_metadata_version=1)
        self.rows=list(RecommendationAnime.objects.values(*CATALOG_FIELDS))
        self.body=build(rows=self.rows)

    def publish(self,body=None,revision=0):
        return publish_schedule(body or self.body,expected_revision=revision,catalog_rows=lambda:self.rows)

    def test_monotonic_idempotent_and_only_two_public_tables_written(self):
        before=list(RecommendationAnime.objects.values())
        self.assertTrue(self.publish()['changed']);self.assertFalse(self.publish()['changed'])
        self.assertEqual(AiringState.objects.get().revision,1)
        self.assertEqual(before,list(RecommendationAnime.objects.values()))
        from anime.models import UserAnimeRecord,PlanCalendarSubscription
        self.assertFalse(UserAnimeRecord.objects.exists());self.assertFalse(PlanCalendarSubscription.objects.exists())
        source=bundle();source['observed_at']=(NOW+timedelta(minutes=1)).isoformat();next_body=build(rehash(source),self.rows)
        with self.assertRaises(ValueError):self.publish(next_body,revision=0)
        self.assertTrue(self.publish(next_body,revision=1)['changed'])
        with self.assertRaises(ValueError):self.publish(revision=2)

    def test_source_age_catalog_drift_and_tampering_do_not_publish(self):
        bad=copy.deepcopy(self.body);bad['canonical']=[]
        with self.assertRaises(ValueError):self.publish(bad)
        self.rows[0]['title_jp']='changed'
        with self.assertRaises(ValueError):self.publish()
        with patch('recommendations.airing_schedule.timezone.now',return_value=NOW+timedelta(days=2)):
            with self.assertRaises(ValueError):self.publish()
        self.assertFalse(AiringSnapshot.objects.exists())

    def test_reader_is_pure_stale_reference_and_current_boundary_revalidated(self):
        self.publish()
        self.assertTrue(read_schedule(now=NOW)['precise_ready'])
        stale=read_schedule(now=NOW+timedelta(days=2))
        self.assertFalse(stale['precise_ready']);self.assertTrue(stale['events'][0]['reference_only'])
        RecommendationAnime.objects.filter(bangumi_id=100).update(nsfw=True)
        self.assertEqual(read_schedule(now=NOW)['events'],[])
        self.assertEqual(AiringState.objects.get().revision,1)

    def test_concurrent_same_publication_commits_once(self):
        if connection.vendor!='postgresql':self.skipTest('PostgreSQL locking')
        def run(_):
            try:return self.publish()
            finally:connections['default'].close()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,range(2)))
        self.assertEqual(sum(row['changed'] for row in results),1)

    def test_pid_identity_change_is_rejected_even_outside_command(self):
        self.publish()
        source=bundle();source['observed_at']=(NOW+timedelta(minutes=1)).isoformat();source['programmes'][0]['episode']=9
        with self.assertRaises(ValueError):self.publish(build(rehash(source),self.rows),revision=1)
        self.assertEqual(AiringState.objects.get().revision,1)

    def test_command_report_plan_target_pin_and_replay(self):
        folder=Path(settings.BASE_DIR)/'.tools'/'f1-command-tests'/uuid4().hex
        folder.mkdir(parents=True)
        source=folder/'source.json';source.write_text(json.dumps(bundle()),encoding='utf-8')
        channels=folder/'channels.json';channels.write_text(json.dumps({'19':'TOKYO MX'}),encoding='utf-8')
        options={'source':source,'channels':channels,'year':2026,'quarter':10,'stdout':io.StringIO()}
        call_command('publish_airing_schedule',report=folder/'report.json',**options)
        self.assertFalse(AiringState.objects.exists())
        call_command('publish_airing_schedule',plan=folder/'plan.json',**options)
        plan=json.loads((folder/'plan.json').read_text(encoding='utf-8'))
        with self.assertRaises(CommandError):call_command('publish_airing_schedule',apply_plan=folder/'plan.json',expected_plan='bad',receipt=folder/'bad.json',**options)
        with patch('recommendations.management.commands.publish_airing_schedule.target_id',return_value='other'):
            with self.assertRaises(CommandError):call_command('publish_airing_schedule',apply_plan=folder/'plan.json',expected_plan=plan['fingerprint'],receipt=folder/'other.json',**options)
        for filename in ('receipt.json','replay.json'):
            call_command('publish_airing_schedule',apply_plan=folder/'plan.json',expected_plan=plan['fingerprint'],receipt=folder/filename,**options)
        self.assertEqual(AiringState.objects.get().revision,1)
