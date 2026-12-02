"""Seed only the explicit disposable homepage A3 database."""
import json
import os
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ['DJANGO_SETTINGS_MODULE'] = 'config.homepage_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import connection
from rest_framework_simplejwt.tokens import RefreshToken
from anime.models import Anime, FeaturedSubmission, HomeEditorial, UserAnimeRecord

assert Path(connection.settings_dict['NAME']).resolve() == ROOT / '.tools/homepage-a3.sqlite3'
assert not settings.R2_STORAGE_ENABLED
users = {}
for username in ('XHcode', 'A3PrivateReader'):
    user, _ = get_user_model().objects.get_or_create(username=username, defaults={'email': username + '@example.test'})
    user.is_active = True; user.save(update_fields=['is_active'])
    token = RefreshToken.for_user(user)
    users[username] = {'access': str(token.access_token), 'refresh': str(token)}
owner = get_user_model().objects.get(username='XHcode')
profile = owner.profile
profile.nickname = 'A3 合成站长'
profile.avatar = 'users/avatars/a3-owner.webp'
profile.save()
target = Path(settings.MEDIA_ROOT) / 'users/avatars/a3-owner.webp'
target.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(ROOT / 'frontend/public/artwork/koisinu-6cf3513aac2f56b6-480.webp', target)
HomeEditorial.objects.filter(owner=owner).update(revision=0, draft={}, published={}, published_revision=0, published_at=None)
records = []
for index in range(8):
    anime, _ = Anime.objects.get_or_create(chinese_title=f'A3 公开作品 {index}', japanese_title=f'Original A3 {index}', airing_period='2026-10', defaults={
        'base_tags': ['日常'], 'poster_url': 'http://127.0.0.1:5194/artwork/koisinu-6cf3513aac2f56b6-480.webp'})
    record, _ = UserAnimeRecord.objects.get_or_create(user=owner, anime=anime, defaults={'watch_status': 'completed', 'review': f'公开感想 {index}。' * 35, 'personal_score': '9.0'})
    records.append({'id': record.pk, 'title': record.private_chinese_title})
for index in range(2):
    FeaturedSubmission.objects.get_or_create(user=owner, chinese_title=f'A3 已收录精选 {index}', defaults={
        'japanese_title': f'Approved A3 {index}', 'audit_status': 'approved', 'review': '已审核的合成推荐。' * 70,
        'poster_url': 'http://127.0.0.1:5194/artwork/koisinu-6cf3513aac2f56b6-480.webp', 'score': '9.0'})
fixture = {'users': users, 'records': records}
(ROOT / '.tools/homepage-a3-fixture.json').write_text(json.dumps(fixture), encoding='utf-8')
print('Ready: synthetic owner, normal reader, 8 public records, 2 reviewed snapshots. No production writes.')
