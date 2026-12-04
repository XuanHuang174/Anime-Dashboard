"""Homepage A3 synthetic browser QA. Never Neon, R2 or real accounts."""
from .recommendation_test_settings import *  # noqa: F403

DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': BASE_DIR / '.tools/homepage-a3.sqlite3'}}
MEDIA_ROOT = BASE_DIR / '.tools/homepage-a3-media'
ALLOWED_HOSTS = ['127.0.0.1', 'localhost', 'testserver']
CORS_ALLOWED_ORIGINS = ['http://127.0.0.1:5194']
AWS_S3_CUSTOM_DOMAIN = 'media.example.test'  # Browser intercepts synthetic covers; storage remains local.
REST_FRAMEWORK = {**REST_FRAMEWORK, 'DEFAULT_THROTTLE_CLASSES': []}
