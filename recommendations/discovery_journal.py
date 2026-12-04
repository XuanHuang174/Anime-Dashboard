"""Authenticated overlay and explicit writes, separate from anonymous responses."""
import re
from django.contrib.auth import get_user_model
from django.db import DatabaseError, transaction
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import permissions
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from .discovery_views import public_catalog
from .resolution import resolved_records
from .want import add_want


@method_decorator(never_cache, name='dispatch')
class DiscoveryJournalView(APIView):
    permission_classes = (permissions.IsAuthenticated,)
    http_method_names = ['get', 'head', 'options']

    def handle_exception(self, exc):
        if isinstance(exc, DatabaseError):
            return Response({'detail': '手账状态暂时不可用，仍可继续浏览公开资料。'}, status=503)
        return super().handle_exception(exc)

    def get(self, request):
        raw = request.query_params.get('ids', '')
        if (set(request.query_params) != {'ids'} or len(request.query_params.getlist('ids')) != 1
                or not re.fullmatch(r'[1-9][0-9]{0,9}(?:,[1-9][0-9]{0,9}){0,23}', raw)):
            raise ValidationError('一次只能读取 1 至 24 个明确的作品 ID。')
        ids = [int(value) for value in raw.split(',')]
        if len(set(ids)) != len(ids) or max(ids) > 2147483647:
            raise ValidationError('作品 ID 重复或超出范围。')
        allowed = set(public_catalog().filter(bangumi_id__in=ids).values_list('bangumi_id', flat=True))
        rows = resolved_records(request.user, bangumi_ids=allowed, include_profile=False, max_rows=1000)
        owned = {}
        priority = {'completed': 4, 'watching': 3, 'plan': 2, 'on_hold': 1}
        for row in rows:
            identity = row['resolved_bangumi_id']
            if identity in allowed and (identity not in owned or priority.get(row['watch_status'], 0) > priority.get(owned[identity]['watch_status'], 0)):
                owned[identity] = {'bangumi_id': identity, 'record_id': row['pk'], 'watch_status': row['watch_status']}
        if allowed != set(public_catalog().filter(bangumi_id__in=allowed).values_list('bangumi_id', flat=True)):
            return Response({'detail': '公开范围已变化，请重新读取。'}, status=409)
        return Response({'version': 'discovery-journal.v1', 'owner_id': request.user.pk,
                         'results': [owned.get(identity, {'bangumi_id': identity, 'record_id': None, 'watch_status': None}) for identity in ids if identity in allowed]})


@method_decorator(never_cache, name='dispatch')
class DiscoveryWantView(DiscoveryJournalView):
    http_method_names = ['post', 'options']

    @transaction.atomic
    def post(self, request, bangumi_id):
        if request.query_params or request.data != {}:
            raise ValidationError('加入想看不接受覆盖手账资料。')
        get_user_model().objects.select_for_update().get(pk=request.user.pk)
        if not public_catalog().select_for_update().filter(bangumi_id=bangumi_id).exists():
            raise NotFound('这部作品当前不在公开目录。')
        result = add_want(user=request.user, bangumi_id=bangumi_id)
        return Response(result, status=201 if result['created'] else 200)
