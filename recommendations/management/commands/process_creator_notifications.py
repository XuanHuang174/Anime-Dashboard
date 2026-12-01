from django.core.management.base import BaseCommand, CommandError
from recommendations.creator_activity import deliver, State


class Command(BaseCommand):
    help = '处理一批明确开启的安全范围站内关注提醒；默认最多 100 个账号。'

    def add_arguments(self, parser):
        parser.add_argument('--limit', type=int, default=100)
        parser.add_argument('--after-user-id', type=int, default=0)

    def handle(self, *args, **options):
        if not 1 <= options['limit'] <= 1000 or options['after_user_id'] < 0:
            raise CommandError('批次或起始账号范围无效。')
        ids = list(State.objects.filter(notifications_enabled=True, user_id__gt=options['after_user_id'], user__is_active=True).order_by('user_id').values_list('user_id', flat=True)[:options['limit']])
        count = 0
        from django.contrib.auth import get_user_model
        for user in get_user_model().objects.filter(pk__in=ids).order_by('pk'):
            count += bool(deliver(user))
        self.stdout.write(f"processed={len(ids)} notified={count} next_user_id={ids[-1] if ids else options['after_user_id']}")
