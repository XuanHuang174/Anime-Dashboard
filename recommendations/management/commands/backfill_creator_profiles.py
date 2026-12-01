import json
import time
from django.core.management.base import BaseCommand, CommandError
from recommendations.creator_acquisition import candidates, acquire


class Command(BaseCommand):
    help='补齐 Bangumi 创作者资料及托管头像。默认预览，关注优先，单批最多 200 位。'

    def add_arguments(self, parser):
        parser.add_argument('--person-id', type=int, action='append', default=[])
        parser.add_argument('--limit', type=int, default=50)
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--force', action='store_true')

    def handle(self, *args, **options):
        if not 1<=options['limit']<=200 or any(not 1<=i<=2147483647 for i in options['person_id']):
            raise CommandError('单批数量须为 1–200，人物编号须为有效正整数。')
        ids=candidates(options['limit'], options['person_id'], options['force'])
        self.stdout.write(json.dumps({'mode':'apply' if options['apply'] else 'preview','count':len(ids),'person_ids':ids}))
        if not options['apply']: return
        counts={}
        for index, person_id in enumerate(ids):
            result=acquire(person_id,force=options['force'])
            status=result.get('fetch_status',result.get('status'))
            counts[status]=counts.get(status,0)+1
            self.stdout.write(json.dumps({'progress':f'{index+1}/{len(ids)}',**result},ensure_ascii=False))
            if index+1<len(ids):time.sleep(0.25)
        self.stdout.write(json.dumps({'completed':len(ids),'results':counts},ensure_ascii=False))
