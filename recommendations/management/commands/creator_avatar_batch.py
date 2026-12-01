"""Explicit operator workflow; no browser request runs archive or upstream work."""
import json
from pathlib import Path
from zipfile import BadZipFile
from django.core.management.base import BaseCommand, CommandError
from django.core.exceptions import ObjectDoesNotExist,ValidationError
from recommendations.creator_avatar_source import AvatarArchive,plan,coverage
from recommendations.creator_avatar_batches import create,run,status


class Command(BaseCommand):
    help='头像固定任务：plan 只读预览，create 建立任务，run 续跑，status/coverage 查看进度和覆盖率。'

    def add_arguments(self,parser):
        parser.add_argument('action',choices=('plan','create','run','status','coverage'))
        parser.add_argument('--archive')
        parser.add_argument('--scope',choices=('visible','database','archive'),default='visible')
        parser.add_argument('--limit',type=int)
        parser.add_argument('--batch')
        parser.add_argument('--workers',type=int,default=3)
        parser.add_argument('--api-interval',type=float,default=0.4)
        parser.add_argument('--retry-failed',action='store_true')
        parser.add_argument('--report')

    def handle(self,*args,**options):
        try:
            path=Path(options['report']) if options['report'] else None
            if path and path.suffix!='.json':raise ValueError('报告文件须为 .json。')
            if options['limit'] is not None and not 1<=options['limit']<=200000:raise ValueError('任务数量须为 1–200000。')
            action=options['action']
            if action=='status':
                if not options['batch']:raise ValueError('请指定 --batch。')
                result=status(options['batch'])
            else:
                if not options['archive']:raise ValueError('请明确指定归档 --archive。')
                source=AvatarArchive(options['archive'])
                if action=='plan':
                    _,result=plan(source,options['scope'],options['limit'])
                    result.update(archive=source.name,archive_sha256=source.sha256,mode='preview')
                elif action=='create':
                    batch,result=create(source,options['scope'],options['limit'])
                    result.update(batch_id=str(batch.pk),archive_sha256=source.sha256,mode='created')
                elif action=='coverage':result={'coverage':[coverage(source,s) for s in ('visible','database','archive')]}
                else:
                    if not options['batch']:raise ValueError('请指定 --batch。')
                    before=[coverage(source,s) for s in ('visible','database','archive')]
                    result=run(options['batch'],source,options['workers'],options['api_interval'],options['retry_failed'],
                        progress=lambda data:self.stdout.write(json.dumps({'progress':data},ensure_ascii=False)))
                    result.update(workers=options['workers'],api_interval=options['api_interval'],coverage_before=before,
                        coverage_after=[coverage(source,s) for s in ('visible','database','archive')])
            if path:
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
            self.stdout.write(json.dumps(result,ensure_ascii=False))
            if result.get('fatal_error'):raise CommandError('任务已暂停，进度已保留：'+result['fatal_error'])
        except (ValueError,OSError,KeyError,TypeError,BadZipFile,ObjectDoesNotExist,ValidationError) as error:raise CommandError(str(error)) from None
