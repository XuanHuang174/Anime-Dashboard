from datetime import timedelta
from django.core.management.base import BaseCommand
from django.utils import timezone
from django.contrib.auth import get_user_model
from django.db import transaction
from anime.models import JournalImportPlan


class Command(BaseCommand):
    help='清理超过 30 天的导入任务快照与回执，保留私人手账及同步基线。'

    def handle(self,*args,**options):
        ids=list(JournalImportPlan.objects.filter(created_at__lt=timezone.now()-timedelta(days=30)).order_by('created_at').values_list('pk','user_id')[:500])
        count=0
        for plan_id,user_id in ids:
            # Database rows only, never filesystem cleanup; expiration precedes
            # the seven-day undo window. Accounts' journal/baselines are separate.
            with transaction.atomic():
                if not get_user_model().objects.select_for_update(no_key=True).filter(pk=user_id).first():continue
                row=JournalImportPlan.objects.select_for_update().filter(pk=plan_id,created_at__lt=timezone.now()-timedelta(days=30)).first()
                if row:row.delete();count+=1
        self.stdout.write(f'已清理 {count} 个过期导入任务；未修改私人手账或同步基线。')
