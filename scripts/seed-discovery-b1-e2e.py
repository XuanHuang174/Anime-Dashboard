"""Synthetic directory for the existing explicitly isolated homepage QA database."""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ['DJANGO_SETTINGS_MODULE'] = 'config.homepage_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.db import connection
from recommendations.models import RecommendationAnime

assert Path(connection.settings_dict['NAME']).resolve() == ROOT / '.tools/homepage-a3.sqlite3'
assert not settings.R2_STORAGE_ENABLED
for i in range(60):
    identity = 1900000000 + i
    RecommendationAnime.objects.update_or_create(bangumi_id=identity, defaults={
        'title_zh': f'B1 合成动画 {i:02}', 'title_jp': f'Original B1 {i:02}',
        'season': '2026-7' if i % 2 == 0 else '2024-1', 'score': 8.5 if i % 3 else 0,
        'status_type': 'TV' if i % 2 == 0 else '剧场版', 'nsfw': False,
        'tags': '日常,音乐' if i % 2 == 0 else '奇幻',
        'cover_url': f'https://media.example.test/covers/{identity}.jpg' if i % 3 else '',
        'synopsis': f'公开的合成简介 {i}。\n' * 250})
print('Ready: 60 isolated synthetic public directory items. No external writes.')
