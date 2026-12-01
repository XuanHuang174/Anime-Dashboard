"""Explicit operator ingestion, never called from browsing or following requests."""
import json
from pathlib import Path
from django.core.management.base import BaseCommand, CommandError
from django.utils.dateparse import parse_datetime
from recommendations.creator_profiles import normalize, publish


class Command(BaseCommand):
    help = '从规范化 Bangumi 人物 JSON 导入一份创作者档案，可选托管头像。默认仅校验。'

    def add_arguments(self, parser):
        parser.add_argument('file')
        parser.add_argument('--source-at', required=True)
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--with-image', action='store_true')

    def handle(self, *args, **options):
        try:
            path = Path(options['file'])
            if path.stat().st_size > 5 * 1024 * 1024:
                raise ValueError('档案文件不能超过 5MB。')
            raw = json.loads(path.read_text(encoding='utf-8-sig'))
            source_at = parse_datetime(options['source_at'])
            values, _ = normalize(raw, source_at)
            result = publish(raw, source_at, with_image=options['with_image']) if options['apply'] else {'person_id': values['person_id'], 'status': 'validated'}
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise CommandError(str(error)) from None
        self.stdout.write(json.dumps(result, ensure_ascii=False))
