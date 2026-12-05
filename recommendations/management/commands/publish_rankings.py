from datetime import datetime
import json
from pathlib import Path
from django.core.management.base import BaseCommand,CommandError
from django.db import DatabaseError
from django.utils import timezone
from recommendations.ranking_sources import build_snapshot,publish_snapshot
from recommendations.management.commands.refresh_catalog_archive import target_id
from recommendations.catalog_refresh import digest
from recommendations.source_pipeline import artifact_writer,SourceError


class Command(BaseCommand):
    help='Audit one pinned archive and publish only a public ranking snapshot; never updates catalog/private records.'
    def add_arguments(self,parser):
        parser.add_argument('--archive',type=Path,required=True)
        parser.add_argument('--sha256',required=True)
        parser.add_argument('--computed-at')
        mode=parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--plan',type=Path)
        mode.add_argument('--apply-plan',type=Path)
        parser.add_argument('--expected-plan')
        parser.add_argument('--receipt',type=Path)
    def handle(self,*args,**opts):
        try:
            old=None
            if opts['apply_plan']:
                if not opts['receipt'] or opts['receipt'].exists() or opts['apply_plan'].stat().st_size>32*1024**2:
                    raise ValueError('需要固定计划和新的回执路径。')
                old=json.loads(opts['apply_plan'].read_text(encoding='utf-8'))
                if opts['expected_plan']!=old['fingerprint'] or old['target']!=target_id():raise ValueError('计划摘要或目标库不同。')
            at=datetime.fromisoformat(opts['computed_at'] or old['snapshot']['computed_at']) if opts['computed_at'] or old else timezone.now()
            body=build_snapshot(opts['archive'],opts['sha256'],at)
            plan={'target':target_id(),'snapshot':body};plan['fingerprint']=digest(plan)
            if opts['plan']:
                with artifact_writer(opts['plan']) as output:json.dump(plan,output,ensure_ascii=False)
                self.stdout.write(json.dumps({'plan':plan['fingerprint'],'source_at':body['source_at'],'coverage':body['coverage']}));return
            if old!=plan or opts['expected_plan']!=plan['fingerprint']:raise ValueError('来源或目录已变化，需要重新预检。')
            result=publish_snapshot(body)
            with artifact_writer(opts['receipt']) as output:json.dump(result,output)
            self.stdout.write(json.dumps(result))
        except (ValueError,OSError,TypeError,KeyError,SourceError,DatabaseError) as exc:
            raise CommandError(type(exc).__name__ if isinstance(exc,DatabaseError) else str(exc)) from None
