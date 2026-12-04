"""Only the dedicated local A3 fixture; enables its synthetic shared journal."""
from pathlib import Path
import runpy

ROOT=Path(__file__).resolve().parents[1]
runpy.run_path(str(ROOT/'scripts/seed-homepage-a3-e2e.py'),run_name='__main__')
from django.conf import settings
from django.db import connection
from django.contrib.auth import get_user_model
assert Path(connection.settings_dict['NAME']).resolve()==ROOT/'.tools/homepage-a3.sqlite3'
assert not settings.R2_STORAGE_ENABLED
profile=get_user_model().objects.get(username='XHcode').profile
profile.public_status='approved';profile.save(update_fields=['public_status'])
print('C1 local synthetic shared journal ready. No production writes.')
