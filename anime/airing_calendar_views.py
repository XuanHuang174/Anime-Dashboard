from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

from django.conf import settings
from django.db import DatabaseError
from django.http import HttpResponse
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from recommendations.quality_readonly import readonly_snapshot
from .plan_calendar_views import CalendarView
from . import airing_calendar as calendar


class AiringCalendarView(CalendarView):
    def handle_exception(self,exc):
        if isinstance(exc,(DatabaseError,ValueError)):
            return Response({'detail':'放送订阅暂未就绪，请稍后重试。'},status=503)
        return super().handle_exception(exc)

    def get(self,request):
        with readonly_snapshot():
            result=calendar.preview(request.user,calendar.options(request.query_params) if request.query_params else None)
        return Response(result)

    def post(self,request):
        if request.query_params:raise ValidationError('订阅操作不接受附加参数。')
        return Response(calendar.command(request.user,request.data))


class AiringCalendarFeedView(AiringCalendarView):
    authentication_classes=()
    permission_classes=(AllowAny,)
    http_method_names=['get','head','options']

    def get(self,request,token):
        if request.query_params:raise ValidationError('订阅链接不接受附加参数。')
        with readonly_snapshot():content,version=calendar.feed(token)
        # This final check is deliberately outside REPEATABLE READ so a revoke
        # committed while rendering cannot pass using the old snapshot.
        if not calendar.Subscription.objects.filter(pk=version[0],revision=version[1],token_hash=version[2],user__is_active=True).exists():
            raise calendar.CalendarChanged()
        return HttpResponse(content,content_type='text/calendar; charset=utf-8')


class AiringCalendarDownloadView(AiringCalendarView):
    http_method_names=['get','head','options']

    def get(self,request):
        scope,ids,reminder=calendar.options(request.query_params)
        now=timezone.now()
        with readonly_snapshot():
            ctx=calendar.context(request.user,scope,ids,now)
            if not ctx.source['precise_ready']:raise calendar.CalendarUnavailable()
            sub=SimpleNamespace(namespace=uuid5(NAMESPACE_URL,f'{settings.SECRET_KEY}:airing-snapshot:{request.user.pk}'),state='active',revision=ctx.source['revision'],changed_at=calendar.stamp(ctx.source['observed_at']),reminder=reminder)
            rows=[SimpleNamespace(bangumi_id=r['bangumi_id'],episode=r['episode'],start=calendar.stamp(r['start']),end=calendar.stamp(r['end']),title=ctx.titles[r['bangumi_id']],channel=r['channel_name'],source_url=r['source_url'],state='confirmed',changed_at=sub.changed_at) for r in ctx.rows.values() if calendar.stamp(r['start'])>=now]
            if len(rows)>calendar.MAX_EVENTS:raise calendar.CalendarUnavailable()
            content=calendar.render(sub,sorted(rows,key=lambda r:(r.start,r.bangumi_id,r.episode)),ctx,snapshot=True)
        return HttpResponse(content,content_type='text/calendar; charset=utf-8',headers={'Content-Disposition':'attachment; filename="my-episode-airing.ics"'})
