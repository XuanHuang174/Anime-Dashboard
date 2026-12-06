"""F2 loopback browser QA, synthetic database only."""
from .workspace_e3e_settings import *  # noqa: F403
DATABASES={'default':{'ENGINE':'django.db.backends.sqlite3','NAME':BASE_DIR/'.tools'/'airing-f2.sqlite3'}}  # noqa: F405
FRONTEND_URL='http://127.0.0.1:5197'
