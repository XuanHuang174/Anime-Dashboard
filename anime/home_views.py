"""Small public homepage projections, never a second private-journal API.

Every SQL materialization is capped. No full-library counts, long review bodies,
upstream requests, personalized recommendations or stored response cache.
"""
from urllib.parse import urlencode

from django.conf import settings
from django.db.models import BooleanField, Case, CharField, F, Value, When
from django.db.models.functions import Substr, Trim
from django.views.decorators.cache import never_cache
from django.utils.decorators import method_decorator
from rest_framework import permissions
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import FeaturedSubmission, UserAnimeRecord, UserProfile, UserQuickFilter
from .quick_filtering import matches_metadata, scalar_filters
from .serializers import PublicUserProfileSerializer
from .showcase_policy import filter_publication_content


def public_records():
    return filter_publication_content(UserAnimeRecord.objects.filter(
        user__username=settings.PUBLIC_SHOWCASE_USERNAME, anime__is_active=True), 'anime__bgm_id')


def projection(queryset, limit):
    fields = {f'home_{field}': Case(When(metadata_initialized=True, then=F(f'private_{field}')),
                                   default=F(f'anime__{field}'))
              for field in ('chinese_title', 'japanese_title', 'airing_period', 'base_tags', 'poster_url')}
    fields['home_image'] = Case(When(metadata_initialized=True, then=F('private_poster_image')),
                               default=F('anime__poster_image'), output_field=CharField())
    fields['home_excerpt'] = Substr(Trim('review'), 1, 241)
    fields['home_has_review'] = Case(When(review__regex=r'[^\s\ufeff]', then=Value(True)), default=Value(False), output_field=BooleanField())
    return list(queryset.annotate(**fields).values('pk', 'anime_id', 'personal_score', 'watch_status',
        'custom_tags', *fields)[:limit])


def cover_url(row, request):
    if row['home_image']:
        storage = UserAnimeRecord._meta.get_field('private_poster_image').storage
        return request.build_absolute_uri(storage.url(row['home_image']))
    return row['home_poster_url'] or ''


def record_summary(row, request):
    tags = list(dict.fromkeys((row['home_base_tags'] or []) + (row['custom_tags'] or [])))
    excerpt = row['home_excerpt'] or ''
    return {'id': row['pk'], 'anime_id': row['anime_id'], 'title': row['home_chinese_title'],
        'original': row['home_japanese_title'], 'period': row['home_airing_period'],
        'cover': cover_url(row, request), 'score': str(row['personal_score']) if row['personal_score'] is not None else None,
        'status': UserAnimeRecord.WatchStatus(row['watch_status']).label, 'tags': tags[:6],
        'excerpt': excerpt[:240] + ('…' if len(excerpt) > 240 else ''),
        'href': '/showcase?' + urlencode({'record': row['pk'], 'page_size': 24})}


def recheck_records(rows):
    ids = {row['pk'] for row in rows}
    return ids == set(public_records().filter(pk__in=ids).values_list('pk', flat=True))


@method_decorator(never_cache, name='dispatch')
class HomeSectionView(APIView):
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def get(self, request, section):
        if request.query_params:
            raise ValidationError('首页摘要使用固定公开范围，不接受用户、分页或筛选覆盖。')
        if section == 'selection':
            return self.selection(request)
        if section == 'records':
            rows = projection(public_records().order_by('-updated_at', '-pk'), 6)
            summaries = [record_summary(row, request) for row in rows]
            if not recheck_records(rows):
                return self.changed()
            return Response({'results': summaries})
        return self.featured(request)

    @staticmethod
    def changed():
        return Response({'detail': '公开内容已变化，请重新读取。'}, status=409)

    def selection(self, request):
        profile = UserProfile.objects.select_related('user').filter(user__username=settings.PUBLIC_SHOWCASE_USERNAME).first()
        owner = PublicUserProfileSerializer(profile, context={'request': request}).data if profile else None
        base = public_records().order_by(F('personal_score').desc(nulls_last=True), '-updated_at', '-pk')
        # The first three public thematic presets, each with at most 24 high
        # scoring candidates. This is a selection, never a whole-library count.
        themes = UserQuickFilter.objects.filter(user__username=settings.PUBLIC_SHOWCASE_USERNAME,
            plan_state='any', plan_priority__isnull=True).exclude(tags=[], title_keywords=[]).order_by('sort_order', 'pk')[:3]
        selected, theme = [], None
        for candidate in themes:
            rows = projection(scalar_filters(base, candidate), 24)
            matches = [row for row in rows if matches_metadata(candidate,
                tags=(row['home_base_tags'] or []) + (row['custom_tags'] or []),
                title=row['home_chinese_title'], japanese_title=row['home_japanese_title'],
                period=row['home_airing_period'], review='x' if row['home_has_review'] else '')]
            if matches:
                selected, theme = matches[:3], candidate
                break
        if not selected:
            selected = projection(base, 1)
        summaries = [record_summary(row, request) for row in selected]
        selection = None
        if summaries:
            first = summaries[0]
            reason = ('沿着「' + theme.name + '」这条线索，从站长的公开记录里翻几页。' if theme else
                      first['excerpt'] or (f"站长个人评分 {first['score']} / 10，翻开这部作品的公开记录。" if first['score'] is not None else '从站长已公开收录的作品中，翻到这一页。'))
            selection = {'kind': 'theme' if theme else 'record', 'title': theme.name if theme else first['title'],
                'reason': reason, 'records': summaries,
                'href': '/showcase?' + urlencode({'quick_filter': theme.pk, 'page_size': 24}) + '#showcasePaginationTop' if theme else first['href']}
        if not recheck_records(selected):
            return self.changed()
        return Response({'owner': owner, 'selection': selection})

    def featured(self, request):
        visible = FeaturedSubmission.objects.filter(audit_status__in=(
            FeaturedSubmission.AuditStatus.APPROVED, FeaturedSubmission.AuditStatus.REMOVAL_REQUESTED))
        rows = list(visible.annotate(home_excerpt=Substr(Trim('review'), 1, 241)).order_by('-created_at', '-pk').values(
            'pk', 'chinese_title', 'japanese_title', 'poster', 'poster_url', 'tags', 'home_excerpt')[:2])
        results = []
        for row in rows:
            image = FeaturedSubmission._meta.get_field('poster').storage.url(row['poster']) if row['poster'] else row['poster_url']
            excerpt = row['home_excerpt'] or ''
            results.append({'id': row['pk'], 'title': row['chinese_title'], 'original': row['japanese_title'],
                'cover': request.build_absolute_uri(image) if image else '', 'tags': (row['tags'] or [])[:6],
                'excerpt': excerpt[:240] + ('…' if len(excerpt) > 240 else ''),
                'href': '/featured?' + urlencode({'entry': row['pk']})})
        if {row['pk'] for row in rows} != set(visible.filter(pk__in=[row['pk'] for row in rows]).values_list('pk', flat=True)):
            return self.changed()
        return Response({'results': results})
