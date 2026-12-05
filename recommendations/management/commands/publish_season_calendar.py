from datetime import datetime
import hashlib
import json
from pathlib import Path
from django.core.management.base import BaseCommand, CommandError
from recommendations.season_calendar import snapshot_body,publish_calendar
from recommendations.management.commands.refresh_catalog_archive import target_id
from recommendations.catalog_refresh import digest
from recommendations.source_pipeline import artifact_writer


class Command(BaseCommand):
    help='Publish a pinned complete official weekday observation; never creates catalog/private rows.'
    def add_arguments(self,parser):
        parser.add_argument('--input',type=Path,required=True)
        parser.add_argument('--sha256',required=True)
        parser.add_argument('--observed-at',required=True)
        mode=parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--plan',type=Path)
        mode.add_argument('--apply-plan',type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--receipt',type=Path)
    def handle(self,*args,**options):
        try:
            path=options['input']
            if path.stat().st_size>16*1024**2:raise ValueError('来源数据超限。')
            raw=path.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=options['sha256']:raise ValueError('来源摘要不同。')
            body=snapshot_body(json.loads(raw),options['sha256'],datetime.fromisoformat(options['observed_at']))
            plan={'target':target_id(),'observation':body};plan['fingerprint']=digest(plan)
            if options['plan']:
                with artifact_writer(options['plan']) as output:json.dump(plan,output,ensure_ascii=False)
                self.stdout.write(json.dumps({'entries':len(body['entries']),'plan':plan['fingerprint']}));return
            if not options['receipt'] or options['receipt'].exists() or options['expected_plan']!=plan['fingerprint'] or json.loads(options['apply_plan'].read_text(encoding='utf-8'))!=plan:
                raise ValueError('需要一致的预检计划和新回执路径。')
            result=publish_calendar(body)
            with artifact_writer(options['receipt']) as output:json.dump(result,output)
            self.stdout.write(json.dumps(result))
        except (ValueError,OSError,TypeError,KeyError) as error:raise CommandError(str(error)) from None
