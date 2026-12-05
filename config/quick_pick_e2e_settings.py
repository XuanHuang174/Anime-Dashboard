"""E2 browser QA: isolated SQLite, local media, no production services."""
from .watch_history_e2e_settings import *  # noqa: F403
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': BASE_DIR / '.tools' / 'quick-pick-e2.sqlite3'}}  # noqa: F405
FRONTEND_URL = 'http://127.0.0.1:5195'
