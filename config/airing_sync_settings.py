"""Dedicated Vercel worker. Explicit environment only: NEVER load local .env.

This deployment has no website, admin, JWT routes, or storage defaults. It only
uses the independently configured target DB and private source-artifact bucket.
"""
import os
from pathlib import Path
import dj_database_url
from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent
DEBUG = False
SECRET_KEY = os.environ.get('AIRING_SYNC_SECRET_KEY','')
url = os.environ.get('AIRING_SYNC_DATABASE_URL','')
if not SECRET_KEY or not url.startswith(('postgres://','postgresql://')):
    raise ImproperlyConfigured('Explicit airing worker secret and PostgreSQL target are required')
DATABASES = {'default':dj_database_url.parse(url,conn_max_age=0,ssl_require=True)}
DATABASES['default']['DISABLE_SERVER_SIDE_CURSORS'] = True
DATABASES['default']['OPTIONS']['connect_timeout'] = 10
INSTALLED_APPS = ['django.contrib.auth','django.contrib.contenttypes',
    'anime.apps.AnimeConfig','recommendations.apps.RecommendationsConfig','rest_framework']
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
USE_TZ = True
TIME_ZONE = 'Asia/Shanghai'
LANGUAGE_CODE = 'zh-hans'
FRONTEND_URL = 'https://xh-anime.com'
ROOT_URLCONF = 'config.airing_sync_urls'
MIDDLEWARE = []
ALLOWED_HOSTS = []
TEMPLATES = []
STORAGES = {'default':{'BACKEND':'django.core.files.storage.FileSystemStorage'}}
RECOMMENDATION_ALGORITHM_VERSION = 'content.v1'
REST_FRAMEWORK = {'DEFAULT_AUTHENTICATION_CLASSES':[], 'DEFAULT_PERMISSION_CLASSES':[]}
