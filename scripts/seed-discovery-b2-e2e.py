"""Synthetic isolated B2 catalog and two test owners; no production writes."""
import os
import sys
import json
import uuid
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ['DJANGO_SETTINGS_MODULE'] = 'config.discovery_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.db import connection
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken
from anime.models import Anime, UserAnimeRecord
from recommendations.models import RecommendationAnime
assert Path(connection.settings_dict['NAME']).resolve() == ROOT / '.tools/discovery-b2.sqlite3'
assert not settings.R2_STORAGE_ENABLED
for i in range(60):
    identity = 1900000000+i
    RecommendationAnime.objects.update_or_create(bangumi_id=identity, defaults={
        'title_zh': f'B2 合成动画 {i:02}' + ('：到异世界以后也要认真记录每一次相遇的故事 第二季 后半部分' if i%3==1 else ''),
        'title_jp': f'Original B2 {i:02}', 'season': '2024-04', 'source_release': '2024-04-03', 'score': 8.5,
        'status_type': 'TV', 'nsfw': False, 'tags': '日常,音乐' if i%2==0 else '奇幻',
        'rating_count': 1000, 'collection_count': 2000, 'discovery_regions': '|日本|', 'discovery_metadata_version': 1,
        'cover_url': f'https://media.example.test/covers/{identity}.jpg' if i%3 else '',
        'synopsis': f'这是一段本机合成的故事简介 {i}。\n' * 150,
    })
for identity, changes in [(1900000100, {'source_release': '2029-01-01'}), (1900000101, {'rating_count': 1, 'score': 10}),
                          (1900000102, {'discovery_regions': '|法国|', 'status_type': '短片', 'source_release': '1892-10-01'}),
                          (1900000103, {'source_release': '', 'rating_count': None, 'discovery_regions': ''})]:
    RecommendationAnime.objects.update_or_create(bangumi_id=identity, defaults={
        'title_zh': f'范围外合成资料 {identity}', 'score': 8, 'status_type': 'TV', 'nsfw': False,
        'source_release': '2024-04-03', 'rating_count': 1000, 'discovery_regions': '|日本|', **changes})
users = []
run = uuid.uuid4().hex[:10]
for username in ('b2-browser-owner', 'b2-browser-other'):
    user = get_user_model().objects.create_user(username=f'{username}-{run}')
    user.set_unusable_password(); user.save()
    refresh = RefreshToken.for_user(user)
    users.append({'id': user.pk, 'access': str(refresh.access_token), 'refresh': str(refresh)})
shared, _ = Anime.objects.get_or_create(bgm_id=1900000001, defaults={'chinese_title': 'B2 已有记录', 'airing_period': '2024-04'})
record, _ = UserAnimeRecord.objects.get_or_create(user_id=users[0]['id'], anime=shared,
    defaults={'watch_status': 'completed', 'personal_score': '9.3', 'review': '必须保留的合成长评'})
output = ROOT / '.tools/round2-b2-qa'
output.mkdir(parents=True, exist_ok=True)
(output/'sessions.local.json').write_text(json.dumps({'users': users, 'record_id': record.pk}), encoding='utf-8')
print('Ready: isolated B2 catalog, range counterexamples and synthetic sessions; no token output.')
