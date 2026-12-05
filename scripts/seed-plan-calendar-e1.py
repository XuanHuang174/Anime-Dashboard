"""Fresh synthetic E1 records. Refuses any database except the local QA file."""
import json
import os
import sys
from pathlib import Path
from uuid import uuid4

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
os.environ['DJANGO_SETTINGS_MODULE'] = 'config.watch_history_e2e_settings'
import django
django.setup()
from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import AccessToken
from anime.models import Anime, UserAnimeRecord, WatchPlanQueue
from anime.watch_plans import command

assert Path(settings.DATABASES['default']['NAME']).resolve() == root / '.tools' / 'watch-history-a3.sqlite3'
user = get_user_model().objects.create_user('calendar-e1-' + uuid4().hex[:10])
records=[]
for index, planned in enumerate(['2030-02-03', '2030-04-05', '2030-02', '2030', '']):
    anime, _ = Anime.objects.get_or_create(chinese_title=f'E1 日历合成作品 {index+1}', airing_period='2020-1', defaults={'episodes':'12'})
    record = UserAnimeRecord.objects.create(user=user, anime=anime, total_eps=12, review='不可进入日历的私人长评', personal_score=9.1)
    records.append(record.pk)
    queue = WatchPlanQueue.objects.filter(user=user).first()
    command(user, record.pk, {'action':'enroll', 'version':queue.revision if queue else 0, 'operation_id':str(uuid4()), 'priority':1 if index==0 else 2, 'planned_for':planned, 'note':'不可进入日历的备注'})
fixture={'username':user.username,'user_id':user.pk,'token':str(AccessToken.for_user(user)),'records':records}
(root / '.tools' / 'calendar-e1-fixture.json').write_text(json.dumps(fixture),encoding='utf-8')
print('Fresh E1 synthetic fixture ready; credentials remain in ignored .tools.')
