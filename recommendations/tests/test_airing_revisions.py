import copy
from datetime import timedelta
from unittest.mock import patch
from django.test import SimpleTestCase, TransactionTestCase
from django.contrib.auth import get_user_model
from recommendations.airing_schedule import isolate_episode_revisions, schedule_changes, publish_schedule, read_schedule
from recommendations.airing_sync import check_automatic_publication, NeedsReview
from recommendations.tests.test_airing_f1 import NOW, build, rehash, catalog
from recommendations.models import RecommendationAnime


def fixtures():
    old=copy.deepcopy(build())
    extra=dict(old['events'][0],pid=2,key='syoboi:2',episode=9)
    old['events'].append(extra);old['canonical'].append(extra['key'])
    old['report'].update(canonical_episodes=2,future_canonical_episodes=2)
    old=rehash(old)
    new=copy.deepcopy(old);new['events'][0]['episode']=7
    new['observed_at']=(NOW+timedelta(minutes=1)).isoformat()
    return old,rehash(new)


class RevisionPolicyTests(SimpleTestCase):
    def test_count_edit_isolated_without_losing_unrelated_episodes(self):
        old,new=fixtures();result=isolate_episode_revisions(old,new)
        self.assertEqual(result['events'][0]['episode'],8)
        self.assertTrue(result['events'][0]['conflict'])
        self.assertEqual(result['canonical'],['syoboi:2'])
        self.assertEqual(result['report']['episode_revisions'][0]['after']['episode'],7)
        self.assertFalse(schedule_changes(old,result)['identity_conflicts'])
        check_automatic_publication(old,result)

    def test_revision_stays_held_across_later_and_missing_observations(self):
        old,new=fixtures();held=isolate_episode_revisions(old,new)
        next_body=isolate_episode_revisions(held,new)
        self.assertEqual(next_body['canonical'],['syoboi:2'])
        missing=copy.deepcopy(new);missing['events']=missing['events'][1:];missing['canonical']=['syoboi:2']
        carried=isolate_episode_revisions(held,rehash(missing))
        self.assertTrue(any(r['key']=='syoboi:1' and r['conflict'] for r in carried['events']))
        restored=isolate_episode_revisions(held,old)
        self.assertEqual(restored['canonical'],old['canonical'])
        self.assertFalse(restored['events'][0]['conflict'])

    def test_work_and_channel_changes_still_block_global_publication(self):
        for field in ('bangumi_id','channel'):
            old,new=fixtures();new['events'][0][field]+=1
            with self.assertRaises(NeedsReview):
                check_automatic_publication(old,isolate_episode_revisions(old,rehash(new)))


class RevisionSubscriptionTests(TransactionTestCase):
    def test_publication_keeps_old_subscription_tentative_and_never_relabels_it(self):
        from anime.airing_calendar import Subscription, Event, sync_owner
        row=catalog()[0]
        RecommendationAnime.objects.create(**row,score=8,rating_count=50,collection_count=100,season='2026-10',tags='|日常|',status_type='TV')
        user=get_user_model().objects.create_user(username='revision-synthetic')
        sub=Subscription.objects.create(user=user,state='active',scope='selected',selected=[100])
        old,new=fixtures()
        with patch('django.utils.timezone.now',return_value=NOW):
            publish_schedule(old,expected_revision=0,catalog_rows=catalog,reconcile=False)
            sync_owner(user.pk)
        prior=Event.objects.get(subscription=sub,episode=8);prior_pk=prior.pk
        held=isolate_episode_revisions(old,new)
        with patch('django.utils.timezone.now',return_value=NOW+timedelta(minutes=1)):
            publish_schedule(held,expected_revision=1,catalog_rows=catalog,reconcile=False)
            sync_owner(user.pk)
            self.assertEqual(len(read_schedule()['events']),2)
        prior.refresh_from_db()
        self.assertEqual((prior.pk,prior.episode,prior.state),(prior_pk,8,'tentative'))
        self.assertFalse(Event.objects.filter(subscription=sub,episode=7).exists())
        self.assertEqual(Event.objects.get(subscription=sub,episode=9).state,'confirmed')
