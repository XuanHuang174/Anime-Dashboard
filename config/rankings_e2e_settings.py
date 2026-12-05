"""D2 browser fixtures, isolated SQLite and local media only."""
from .homepage_e2e_settings import *  # noqa: F403

DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': BASE_DIR / '.tools/rankings-d2.sqlite3'}}
MEDIA_ROOT = BASE_DIR / '.tools/rankings-d2-media'
