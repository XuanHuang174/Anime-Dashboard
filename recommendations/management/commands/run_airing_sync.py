"""Explicit worker entrypoint; status is read-only and the default."""
import json
import os
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from recommendations.airing_models import AiringSyncState
from recommendations.airing_sync import snapshot_summary
from recommendations.management.commands.refresh_catalog_archive import target_id
from recommendations.quality_readonly import readonly_snapshot


class Command(BaseCommand):
    help = 'Read-only worker status/target; --execute drains bounded phases. --reset restarts a reviewed job.'

    def add_arguments(self,parser):
        parser.add_argument('--execute',action='store_true')
        parser.add_argument('--reset',action='store_true')

    def handle(self,*args,**options):
        try:
            if not options['execute']:
                if options['reset']:
                    raise ValueError('--reset requires --execute')
                with readonly_snapshot():
                    state = AiringSyncState.objects.filter(pk=1).first()
                    result = snapshot_summary(state) if state else {'status':'not_started'}
                result['target'] = target_id()
            else:
                from recommendations.airing_sync_runtime import run_configured_tick
                if options['reset']:
                    if os.environ.get('AIRING_SYNC_ENABLED') != '1' or os.environ.get('AIRING_SYNC_EXPECTED_TARGET') != target_id():
                        raise ValueError('Explicit enabled target required')
                    from django.utils import timezone
                    with transaction.atomic():
                        state = AiringSyncState.objects.select_for_update().get(pk=1)
                        if state.lease_until and state.lease_until > timezone.now():
                            raise ValueError('Cannot reset a leased job')
                        # Source snapshots and successful baseline remain intact.
                        state.checkpoint, state.retry_at, state.status, state.error_code = {}, None, 'idle', ''
                        state.save()
                result = run_configured_tick(force=options['reset'])
            self.stdout.write(json.dumps(result,ensure_ascii=False))
            if result.get('action') in ('retry','needs_review'):
                raise CommandError('Airing job retained its previous publication; inspect the safe status above.')
        except CommandError:
            raise
        except Exception as exc:
            raise CommandError('Airing worker stopped: '+type(exc).__name__) from None
