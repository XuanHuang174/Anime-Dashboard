"""Independent loopback QA database; never production services or user data."""
from .quick_pick_e2e_settings import *  # noqa: F403
DATABASES={'default':{'ENGINE':'django.db.backends.sqlite3','NAME':BASE_DIR/'.tools'/'workspace-e3.sqlite3'}}  # noqa: F405
FRONTEND_URL='http://127.0.0.1:5196'
AWS_S3_CUSTOM_DOMAIN='media.example.test'  # Public URL whitelist, intercepted locally by QA.
