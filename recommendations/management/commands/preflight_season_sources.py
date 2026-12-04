import hashlib
import json
from pathlib import Path
from datetime import datetime
from django.core.management.base import BaseCommand,CommandError
from recommendations.models import RecommendationAnime
from recommendations.season_preflight import assess_calendar
from recommendations.source_pipeline import artifact_writer
from recommendations.quality_readonly import readonly_snapshot


class Command(BaseCommand):
    help='Read-only assessment of a pinned official calendar snapshot and existing public catalog.'
    def add_arguments(self,parser):
        parser.add_argument('--calendar',type=Path,required=True)
        parser.add_argument('--sha256',required=True)
        parser.add_argument('--year',type=int,required=True)
        parser.add_argument('--quarter',type=int,choices=(1,4,7,10),required=True)
        parser.add_argument('--report',type=Path,required=True)
        parser.add_argument('--observed-at',required=True,help='Verified retrieval time with timezone, ISO8601')
    def handle(self,*args,**options):
        try:
            path=options['calendar']
            observed=datetime.fromisoformat(options['observed_at'])
            if observed.tzinfo is None:raise ValueError('Retrieval time requires timezone.')
            if path.stat().st_size>16*1024**2 or not 1000<=options['year']<=9999:raise ValueError('Source bounds exceeded.')
            raw=path.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=options['sha256']:raise ValueError('Calendar checksum mismatch.')
            with readonly_snapshot(timeout_ms=120000):
                rows=list(RecommendationAnime.objects.order_by('bangumi_id').values('bangumi_id','nsfw','discovery_year','discovery_month','discovery_type','discovery_regions','discovery_excluded')[:50001])
            if len(rows)>50000:raise ValueError('Catalog bound exceeded.')
            report=assess_calendar(json.loads(raw),rows,options['year'],options['quarter'])
            report.update(calendar_sha256=options['sha256'],source='https://api.bgm.tv/calendar',source_observed_at=observed.isoformat(),database_writes=False)
            with artifact_writer(options['report']) as output:json.dump(report,output,ensure_ascii=False,indent=2)
            self.stdout.write(json.dumps({k:v for k,v in report.items() if k!='usable_source_weekdays'},ensure_ascii=False))
        except (ValueError,OSError,TypeError,KeyError) as error:raise CommandError(str(error)) from None
