from django.db.models import Q
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import permissions
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from .home_editorial import default_config, item_ids, public_records, require_owner, save_editorial
from .home_views import projection, record_summary, recheck_records
from .models import HomeEditorial


def editorial_payload(request, row):
    draft = row.draft or default_config() if row else default_config()
    published = row.published or default_config() if row else default_config()
    ids = set(item_ids(draft) + item_ids(published))
    rows = projection(public_records().filter(pk__in=ids).order_by('pk'), 12)
    records = [record_summary(value, request) for value in rows]
    if not recheck_records(rows):
        records = []
    return {'revision': row.revision if row else 0, 'draft': draft, 'published': published,
            'published_revision': row.published_revision if row else 0,
            'published_at': row.published_at.isoformat() if row and row.published_at else None,
            'has_unpublished_changes': draft != published, 'records': records,
            'invalid_record_ids': sorted(ids - {record['id'] for record in records})}


@method_decorator(never_cache, name='dispatch')
class HomeEditorialView(APIView):
    permission_classes = (permissions.IsAuthenticated,)

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        require_owner(request.user)

    def get(self, request):
        if request.query_params:
            raise ValidationError('编排读取不接受额外参数。')
        row = HomeEditorial.objects.filter(owner=request.user).first()
        return Response(editorial_payload(request, row))

    def patch(self, request):
        if not isinstance(request.data, dict) or set(request.data) != {'revision', 'draft'}:
            raise ValidationError('请提交草稿和当前编排版本。')
        row = save_editorial(request.user, request.data['revision'], request.data['draft'])
        return Response(editorial_payload(request, row))

    def post(self, request):
        if not isinstance(request.data, dict) or set(request.data) != {'revision', 'action'} or request.data['action'] != 'publish':
            raise ValidationError('请提交当前版本并明确发布。')
        row = save_editorial(request.user, request.data['revision'], publish=True)
        return Response(editorial_payload(request, row))


@method_decorator(never_cache, name='dispatch')
class HomeEditorialCandidatesView(HomeEditorialView):
    def get(self, request):
        if set(request.query_params) - {'search', 'page'} or any(len(request.query_params.getlist(key)) != 1 for key in request.query_params):
            raise ValidationError('选片只支持关键词和页码。')
        search = request.query_params.get('search', '').strip()
        page = request.query_params.get('page', '1')
        if len(search) > 120 or not page.isdigit() or not 1 <= int(page) <= 1000:
            raise ValidationError('关键词或页码不正确。')
        page = int(page)
        queryset = public_records()
        if search:
            queryset = queryset.filter(Q(metadata_initialized=True) & (Q(private_chinese_title__icontains=search) | Q(private_japanese_title__icontains=search))
                | Q(metadata_initialized=False) & (Q(anime__chinese_title__icontains=search) | Q(anime__japanese_title__icontains=search)))
        rows = projection(queryset.order_by('-updated_at', '-pk')[(page-1)*24:page*24+1], 25)
        records = [record_summary(row, request) for row in rows[:24]]
        if not recheck_records(rows):
            return Response({'detail': '公开内容已变化，请重新读取。'}, status=409)
        return Response({'results': records, 'page': page, 'has_next': len(rows) > 24, 'has_previous': page > 1})

    http_method_names = ['get', 'head', 'options']
