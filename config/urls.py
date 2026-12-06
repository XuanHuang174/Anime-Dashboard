"""
URL configuration for config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.0/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path
from django.views.generic import TemplateView

from anime.views import CustomTokenObtainPairView, CustomTokenRefreshView


def health_check(request):
    return JsonResponse({
        'status': 'ok',
        'message': 'Anime API is running',
        'rate_limit_policy': 'rate-limits.v2',
        'catalog_admission_policy': 'public-only.c1.v1',
        'season_calendar_policy': 'public-season.c2.v1',
        'season_journal_policy': 'owner-season.c3.v1',
        'ranking_policy': 'public-rankings.d1.v1',
        'ranking_journal_policy': 'owner-rankings.d3.v1',
        'public_workspace_policy': 'overview-workspace.v1',
        'plan_calendar_policy': 'journal.plan-calendar.e1.v1',
        'quick_pick_policy': 'quick-pick.e2.v1',
        'discovery_entry_policy': 'discovery-entry.e3.v1',
        'site_feedback_policy': 'site-feedback.e3.v1',
        'airing_schedule_policy': 'public-airing.f1.v1',
        'airing_workspace_policy': 'public-airing.f2.v1',
        'airing_calendar_policy': 'journal.airing-calendar.f3.v1',
    })


urlpatterns = [
    path('admin/', admin.site.urls),
    path(
        'api/token/',
        CustomTokenObtainPairView.as_view(),
        name='token_obtain_pair',
    ),
    path(
        'api/token/refresh/',
        CustomTokenRefreshView.as_view(),
        name='token_refresh',
    ),
    path('api/', include('anime.urls')),
    path('api/recommendations/', include('recommendations.urls')),
    path('login/', TemplateView.as_view(template_name='index.html')),
    path('activate/', TemplateView.as_view(template_name='index.html')),
    path('reset-password/', TemplateView.as_view(template_name='index.html')),
    path('featured/', TemplateView.as_view(template_name='index.html')),
    path('showcase/', TemplateView.as_view(template_name='index.html')),
    path('discover/', TemplateView.as_view(template_name='index.html')),
    path('season/', TemplateView.as_view(template_name='index.html')),
    path('rankings/', TemplateView.as_view(template_name='index.html')),
    path('pick/', TemplateView.as_view(template_name='index.html')),
    path('feedback/', TemplateView.as_view(template_name='index.html')),
    path('discover/<int:bangumi_id>/', TemplateView.as_view(template_name='index.html')),
    path('dashboard/', TemplateView.as_view(template_name='index.html')),
    path('admin-login/', TemplateView.as_view(template_name='index.html')),
    path('admin-dashboard/', TemplateView.as_view(template_name='index.html')),
    path('', health_check, name='health-check'),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
