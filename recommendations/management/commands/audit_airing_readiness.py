"""Read-only deployment probe; never applies migrations or publishes sources."""
import json
from django.core.management.base import BaseCommand, CommandError
from django.db import connection
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone
from recommendations.airing_schedule import read_schedule
from recommendations.airing_sources import stamp
from recommendations.quality_readonly import readonly_snapshot


class Command(BaseCommand):
    help='Read-only F1/F3 schema and published-source readiness; no private data or credentials in output.'

    def add_arguments(self,parser):
        parser.add_argument('--require-ready',action='store_true')

    def handle(self,*args,**options):
        now=timezone.now()
        with readonly_snapshot():
            migrations=MigrationRecorder(connection).applied_migrations()
            tables=set(connection.introspection.table_names())
            f1={'recommendations_airingsnapshot','recommendations_airingstate'}<=tables
            f3={'anime_airingcalendarsubscription','anime_airingcalendarevent','anime_airingcalendaroperation'}<=tables
            result={'checked_at':now.isoformat(),'f1_0030':('recommendations','0030_airing_f1') in migrations,
                    'f1_tables':f1,'f3_0045':('anime','0045_airing_calendar_f3') in migrations,'f3_tables':f3,
                    'published':False,'source_status':'unavailable','precise_ready':False,'future_episodes':0}
            if f1:
                source=read_schedule(now=now,within_snapshot=True)
                result.update(published=bool(source.get('snapshot')),source_status=source['status'],precise_ready=source['precise_ready'],
                              observed_at=source.get('observed_at'),window=source.get('window'),revision=source['revision'],
                              future_episodes=len({(r['bangumi_id'],r['episode']) for r in source['events'] if r['canonical'] and not r['deleted'] and r['in_window'] and stamp(r['start'])>=now}))
            result['ready']=all(result[k] for k in ('f1_0030','f1_tables','f3_0045','f3_tables','published','precise_ready'))
        self.stdout.write(json.dumps(result,ensure_ascii=False))
        if options['require_ready'] and not result['ready']:raise CommandError('Episode calendar deployment is not ready; see read-only audit above.')
