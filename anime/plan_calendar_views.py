from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

from django.conf import settings
from django.http import HttpResponse
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import plan_calendar as calendar

HEADERS = {'Cache-Control': 'private, no-store, max-age=0', 'Vary': 'Authorization, Cookie',
           'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow'}


class CalendarView(APIView):
    permission_classes = (IsAuthenticated,)
    http_method_names = ['get', 'post', 'head', 'options']

    def finalize_response(self, request, response, *args, **kwargs):
        for key, value in HEADERS.items():
            response[key] = value
        return super().finalize_response(request, response, *args, **kwargs)


class PlanCalendarSettingsView(CalendarView):
    def get(self, request):
        return Response(calendar.payload(request.user, *calendar.options(request.query_params)))

    def post(self, request):
        if request.query_params:
            raise ValidationError('请在操作中明确指定订阅设置。')
        return Response(calendar.command(request.user, request.data))


class PlanCalendarDownloadView(CalendarView):
    http_method_names = ['get', 'head', 'options']

    def get(self, request):
        scope, page = calendar.options(request.query_params)
        if page != 1:
            raise ValidationError('导出使用完整所选范围，不接受分页。')
        rows = []
        plans = list(calendar.plans(request.user.pk)[:calendar.MAX_PLANS + 1])
        if len(plans) > calendar.MAX_PLANS:
            raise calendar.CalendarCapacity()
        for plan in plans:
            day = calendar.exact_day(plan.planned_for)
            if day and (scope == 'active' or plan.priority == 1):
                rows.append(SimpleNamespace(uid=uuid5(NAMESPACE_URL, f'{settings.SECRET_KEY}:plan-calendar:{request.user.pk}:{plan.record_id}'),
                                            day=day, summary=calendar.title(plan.record), cancelled=False,
                                            sequence=0, changed_at=plan.updated_at, record_id=plan.record_id))
        if len(rows) > calendar.MAX_EVENTS:
            raise calendar.CalendarCapacity()
        return HttpResponse(calendar.render_ics(rows), content_type='text/calendar; charset=utf-8',
                            headers={'Content-Disposition': 'attachment; filename="my-watch-plans.ics"'})


class PlanCalendarFeedView(CalendarView):
    authentication_classes = ()
    permission_classes = (AllowAny,)
    http_method_names = ['get', 'head', 'options']

    def get(self, request, token):
        if request.query_params:
            raise ValidationError('订阅链接不接受附加参数。')
        return HttpResponse(calendar.feed(token), content_type='text/calendar; charset=utf-8')
