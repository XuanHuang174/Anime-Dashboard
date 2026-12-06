from django.core.management.base import BaseCommand, CommandError
from anime.airing_calendar import Subscription, sync_owner


class Command(BaseCommand):
    help='Reconcile opted-in episode ledgers with published sources; no upstream calls or private plan writes.'

    def handle(self,*args,**options):
        done=0
        try:
            for user in Subscription.objects.filter(state__in=('active','paused'),user__is_active=True).values_list('user_id',flat=True).iterator(chunk_size=100):
                sync_owner(user);done+=1
        except Exception:
            raise CommandError('Calendar reconciliation stopped; previous ledgers retained. Retry after checking source/schema.') from None
        self.stdout.write(f'Reconciled episode subscriptions: {done}')
