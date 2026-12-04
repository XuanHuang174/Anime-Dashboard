"""B2 loopback-only synthetic browser database; never production or R2."""
from .homepage_e2e_settings import *  # noqa: F403
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': BASE_DIR / '.tools/discovery-b2.sqlite3'}}
MEDIA_ROOT = BASE_DIR / '.tools/discovery-b2-media'
