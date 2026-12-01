from rest_framework import serializers
from rest_framework.response import Response
from anime.throttles import AccountRateThrottle, LoggedScopedRateThrottle
from .views import OwnRecommendationAPIView
from .credits_api_contract import StrictQuery, CreditsChanged
from . import creator_activity as activity


class ActivityQuery(StrictQuery):
    page = serializers.IntegerField(min_value=1, max_value=50, default=1)
    kind = serializers.ChoiceField(choices=('all', 'studio', 'voice_actor'), default='all')
    status = serializers.ChoiceField(choices=('all', 'unread'), default='all')
    snapshot = serializers.CharField(max_length=4096, required=False)


class CreatorActivityView(OwnRecommendationAPIView):
    scoped = True
    throttle_classes = (AccountRateThrottle, LoggedScopedRateThrottle)
    throttle_scope = 'recommendation_read'

    def get_throttles(self):
        self.throttle_scope = 'recommendation_write' if self.request.method == 'POST' else 'recommendation_read'
        return super().get_throttles()

    def get(self, request):
        check = ActivityQuery(data=self.query_params(request)); check.is_valid(raise_exception=True)
        expected = None
        def read():
            nonlocal expected
            expected = activity.revision(request.user, request.content_scope)
            result = activity.feed(request.user, request.content_scope, check.validated_data)
            from .creator_refresh import stamp
            result.update(stamp(request.user, request.content_scope, 'activity'))
            result['content_scope_context'] = dict(request.content_scope)
            return result
        result = activity.reads.read(read)
        if expected != activity.revision(request.user, request.content_scope): raise CreditsChanged()
        activity.load_snapshot(result['snapshot'], request.user, request.content_scope,
            check.validated_data['kind'], check.validated_data['status'])
        return Response(result)

    def post(self, request):
        if self.query_params(request): raise serializers.ValidationError('动态标记不接受额外查询参数。')
        return Response(activity.mark(request.user, request.content_scope, request.data))


class CreatorActivityPreferenceView(OwnRecommendationAPIView):
    throttle_classes = (AccountRateThrottle, LoggedScopedRateThrottle)
    throttle_scope = 'recommendation_write'

    def get(self, request):
        if request.query_params: raise serializers.ValidationError('通知设置不接受查询参数。')
        return Response(activity.preference(request.user))

    def patch(self, request):
        if request.query_params: raise serializers.ValidationError('通知设置不接受查询参数。')
        return Response(activity.set_preference(request.user, request.data))
