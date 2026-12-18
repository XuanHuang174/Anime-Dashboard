from django.urls import path, re_path
from rest_framework.routers import DefaultRouter
from .resource_search import AnimeResourceSearchView
from .home_views import HomeSectionView, PreviewHomeSectionView
from .home_editorial_views import HomeEditorialView, HomeEditorialCandidatesView
from recommendations.discovery_views import DiscoveryView
from recommendations.season_views import SeasonView, SeasonJournalView
from recommendations.airing_views import AiringView, PrivateAiringView
from recommendations.ranking_views import RankingView, RankingStatisticsView, RankingExploreView, RankingJournalView, RankingStatusView, RankingOverviewView
from recommendations.discovery_journal import DiscoveryJournalView, DiscoveryWantView
from .rate_limit_views import RateLimitStatusView
from .journal_poster_views import JournalPosterCollectionView, JournalPosterPreviewView, JournalPosterRunView
from .tag_cleanup import TagCleanupViewSet
from .rating_views import RatingPreferencesView
from .watch_plan_views import WatchPlanDetailView, WatchPlanQueueView, WatchPlanReorderView, WatchPlanBatchView
from .plan_calendar_views import PlanCalendarSettingsView, PlanCalendarDownloadView, PlanCalendarFeedView
from .airing_calendar_views import AiringCalendarView, AiringCalendarFeedView, AiringCalendarDownloadView
from recommendations.quick_pick import QuickPickView, PrivateQuickPickView, QuickPickOptionsView, choose_slots
from recommendations.discovery_entry import DiscoveryEntryView
from .site_feedback import FeedbackView, GuestFeedbackView, StaffFeedbackView
from .watch_review_views import WatchReviewView, WatchReviewEntriesView
from .curation_views import PrivateCurationView, CurationDeletionImpactView, CurationExportView, CurationMembershipView
from .import_plan_views import ImportPlanCollectionView, ImportPlanDetailView, ImportPlanScanView, ImportPlanApplyView, JournalRestoreDiffView, ImportPlanControlView, ImportPlanUndoView, ImportPlanReportView

from .views import (
    AdminFeaturedSubmissionViewSet,
    AdminPublicJournalDetailView,
    AdminPublicJournalFilterOptionsView,
    AdminPublicJournalProfileViewSet,
    AdminPublicJournalStatsView,
    AdminSessionView,
    AnimeViewSet,
    ChangePasswordView,
    BangumiCollectionBatchImportView,
    BangumiCollectionSummaryView,
    CurrentUserAccountView,
    CurrentUserProfileView,
    CurrentUserTagPresetsView,
    DailyPushCronView,
    ExternalAnimeAutofillView,
    ExternalAnimeSearchView,
    FeaturedSubmissionViewSet,
    FeaturedQuickFilterViewSet,
    ImageProxyView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    PublicFeaturedSubmissionViewSet,
    PublicJournalAccessView,
    PublicJournalDetailView,
    PublicJournalFilterOptionsView,
    PublicJournalLobbyView,
    PublicJournalStatsView,
    PublicShowcaseProfileView,
    PublicShowcaseQuickFilterViewSet,
    PublicShowcaseViewSet,
    UserAnimeRecordViewSet,
    UserJournalExportView,
    UserJournalImportView,
    UserNotificationViewSet,
    UserQuickFilterViewSet,
    UserRegistrationView,
    VerifyEmailView,
)


router = DefaultRouter()
router.register('tag-cleanup', TagCleanupViewSet, basename='tag-cleanup')
router.register("animes", AnimeViewSet, basename="animes")
router.register("anime", AnimeViewSet, basename="anime")
router.register("records", UserAnimeRecordViewSet, basename="user-anime-record")
router.register("showcase", PublicShowcaseViewSet, basename="showcase")
router.register(
    "showcase-filters",
    PublicShowcaseQuickFilterViewSet,
    basename="showcase-filter",
)
router.register("quick-filters", UserQuickFilterViewSet, basename="quick-filter")
router.register(
    "featured-submissions",
    FeaturedSubmissionViewSet,
    basename="featured-submission",
)
router.register("notifications", UserNotificationViewSet, basename="notification")
router.register("featured", PublicFeaturedSubmissionViewSet, basename="featured")
router.register(
    "featured-filters",
    FeaturedQuickFilterViewSet,
    basename="featured-filter",
)
router.register(
    "admin/featured-submissions",
    AdminFeaturedSubmissionViewSet,
    basename="admin-featured-submission",
)
router.register(
    "admin/public-journals",
    AdminPublicJournalProfileViewSet,
    basename="admin-public-journal",
)

app_name = "anime_api"
urlpatterns = [
    path('airing/calendar/', AiringCalendarView.as_view(), name='airing-calendar'),
    path('airing/calendar/download/', AiringCalendarDownloadView.as_view(), name='airing-calendar-download'),
    re_path(r'^airing/calendar/feed/(?P<token>[A-Za-z0-9_-]{43})\.ics$', AiringCalendarFeedView.as_view(), name='airing-calendar-feed'),
    path('airing/', AiringView.as_view(), name='airing-workspace'),
    path('airing/mine/', PrivateAiringView.as_view(), name='private-airing-workspace'),
    path('airing/<int:bangumi_id>/', AiringView.as_view(), name='airing-detail'),
    path('rankings/', RankingView.as_view(), name='rankings'),
    path('rankings/mine/', RankingJournalView.as_view(), name='rankings-mine'),
    path('rankings/status/', RankingStatusView.as_view(), name='rankings-status'),
    path('rankings/stats/', RankingStatisticsView.as_view(), name='rankings-stats'),
    path('rankings/overview/', RankingOverviewView.as_view(), name='rankings-overview'),
    path('rankings/explore/', RankingExploreView.as_view(), name='rankings-explore'),
    path('season/', SeasonView.as_view(), name='season'),
    path('season/mine/', SeasonJournalView.as_view(), name='season-mine'),
    path('quick-pick/', QuickPickView.as_view(), name='quick-pick'),
    path('quick-pick/options/', QuickPickOptionsView.as_view(), name='quick-pick-options'),
    path('quick-pick/mine/', PrivateQuickPickView.as_view(), name='quick-pick-mine'),
    path('quick-pick/v2/', QuickPickView.as_view(sampler=choose_slots), name='quick-pick-slots'),
    path('quick-pick/v2/mine/', PrivateQuickPickView.as_view(sampler=choose_slots), name='quick-pick-slots-mine'),
    path('discovery/', DiscoveryView.as_view(), name='discovery'),
    path('discovery/journal/', DiscoveryJournalView.as_view(), name='discovery-journal'),
    path('discovery/<int:bangumi_id>/want/', DiscoveryWantView.as_view(), name='discovery-want'),
    path('discovery/<int:bangumi_id>/entry/', DiscoveryEntryView.as_view(), name='discovery-entry'),
    path('site-feedback/', FeedbackView.as_view(), name='site-feedback'),
    path('site-feedback/guest/', GuestFeedbackView.as_view(), name='site-feedback-guest'),
    path('staff/site-feedback/', StaffFeedbackView.as_view(), name='staff-site-feedback'),
    path('staff/site-feedback/<uuid:receipt>/', StaffFeedbackView.as_view(), name='staff-site-feedback-item'),
    path('discovery/<int:bangumi_id>/', DiscoveryView.as_view(), name='discovery-detail'),
    path('journal-posters/', JournalPosterCollectionView.as_view()),
    path('journal-posters/preview/', JournalPosterPreviewView.as_view()),
    path('journal-posters/<uuid:job_id>/run/', JournalPosterRunView.as_view()),
    path('curations/', PrivateCurationView.as_view(), name='private-curations'),
    path('curations/membership/', CurationMembershipView.as_view(), name='curation-membership'),
    path('curations/<uuid:list_id>/', PrivateCurationView.as_view(), name='private-curation-detail'),
    path('curations/<uuid:list_id>/export/', CurationExportView.as_view(), name='private-curation-export'),
    path('records/<int:record_id>/curation-impact/', CurationDeletionImpactView.as_view(), name='curation-deletion-impact'),
    path('watch-review/', WatchReviewView.as_view(), name='watch-review'),
    path('watch-review/entries/', WatchReviewEntriesView.as_view(), name='watch-review-entries'),
    path('watch-plans/', WatchPlanQueueView.as_view(), name='watch-plan-queue'),
    path('watch-plans/calendar/', PlanCalendarSettingsView.as_view(), name='plan-calendar-settings'),
    path('watch-plans/calendar/download/', PlanCalendarDownloadView.as_view(), name='plan-calendar-download'),
    re_path(r'^watch-plans/calendar/feed/(?P<token>[A-Za-z0-9_-]{43})\.ics$', PlanCalendarFeedView.as_view(), name='plan-calendar-feed'),
    path('watch-plans/reorder/', WatchPlanReorderView.as_view(), name='watch-plan-reorder'),
    path('watch-plans/batch/', WatchPlanBatchView.as_view(), name='watch-plan-batch'),
    path('records/<int:record_id>/watch-plan/', WatchPlanDetailView.as_view(), name='watch-plan-detail'),
    path('admin/rate-limit-status/', RateLimitStatusView.as_view(), name='rate-limit-status'),
    path('tag-presets/', CurrentUserTagPresetsView.as_view(), name='tag-presets'),
    path("utils/anime-search/", AnimeResourceSearchView.as_view(), name="anime-resource-search"),
    path("utils/image-proxy/", ImageProxyView.as_view(), name="image-proxy"),
    path(
        "cron/trigger-daily-push/",
        DailyPushCronView.as_view(),
        name="cron-trigger-daily-push",
    ),
    path("admin/session/", AdminSessionView.as_view(), name="admin-session"),
    path(
        "admin/public-journals/<str:username>/records/",
        AdminPublicJournalDetailView.as_view(),
        name="admin-public-journal-detail",
    ),
    path(
        "admin/public-journals/<str:username>/stats/",
        AdminPublicJournalStatsView.as_view(),
        name="admin-public-journal-stats",
    ),
    path(
        "admin/public-journals/<str:username>/filter-options/",
        AdminPublicJournalFilterOptionsView.as_view(),
        name="admin-public-journal-filter-options",
    ),
    path("auth/register/", UserRegistrationView.as_view(), name="register"),
    path("auth/verify-email/", VerifyEmailView.as_view(), name="verify-email"),
    path("auth/activate/", VerifyEmailView.as_view(), name="activate"),
    path(
        "auth/password-reset/",
        PasswordResetRequestView.as_view(),
        name="password-reset-request",
    ),
    path(
        "auth/password-reset/confirm/",
        PasswordResetConfirmView.as_view(),
        name="password-reset-confirm",
    ),
    path("user/profile/", CurrentUserProfileView.as_view(), name="user-profile"),
    path(
        "user/change-password/",
        ChangePasswordView.as_view(),
        name="change-password",
    ),
    path("user/account/", CurrentUserAccountView.as_view(), name="user-account"),
    path(
        "external/search/",
        ExternalAnimeSearchView.as_view(),
        name="external-anime-search",
    ),
    path(
        "external/autofill/",
        ExternalAnimeAutofillView.as_view(),
        name="external-anime-autofill",
    ),
    path(
        "external/bangumi-import/summary/",
        BangumiCollectionSummaryView.as_view(),
        name="bangumi-collection-summary",
    ),
    path(
        "external/bangumi-import/batch/",
        BangumiCollectionBatchImportView.as_view(),
        name="bangumi-collection-batch",
    ),
    path(
        "public-journal/status/",
        PublicJournalAccessView.as_view(),
        name="public-journal-status",
    ),
    path(
        "public-journal/users/",
        PublicJournalLobbyView.as_view(),
        name="public-journal-lobby",
    ),
    path(
        "public-journal/users/<str:username>/records/",
        PublicJournalDetailView.as_view(),
        name="public-journal-detail",
    ),
    path(
        "public-journal/users/<str:username>/stats/",
        PublicJournalStatsView.as_view(),
        name="public-journal-stats",
    ),
    path(
        "public-journal/users/<str:username>/filter-options/",
        PublicJournalFilterOptionsView.as_view(),
        name="public-journal-filter-options",
    ),
    path("export/", UserJournalExportView.as_view(), name="journal-export"),
    path('rating-preferences/', RatingPreferencesView.as_view(), name='rating-preferences'),
    path("import/", UserJournalImportView.as_view(), name="journal-import"),
    path('import-plans/', ImportPlanCollectionView.as_view()),
    path('import-plans/json-diff/', JournalRestoreDiffView.as_view()),
    path('import-plans/<uuid:plan_id>/', ImportPlanDetailView.as_view()),
    path('import-plans/<uuid:plan_id>/scan/', ImportPlanScanView.as_view()),
    path('import-plans/<uuid:plan_id>/apply/', ImportPlanApplyView.as_view()),
    path('import-plans/<uuid:plan_id>/control/', ImportPlanControlView.as_view()),
    path('import-plans/<uuid:plan_id>/undo/', ImportPlanUndoView.as_view()),
    path('import-plans/<uuid:plan_id>/report/', ImportPlanReportView.as_view()),
    path("showcase-profile/", PublicShowcaseProfileView.as_view(), name="showcase-profile"),
    path('home/selection/', HomeSectionView.as_view(), {'section': 'selection'}, name='home-selection'),
    path('home/records/', HomeSectionView.as_view(), {'section': 'records'}, name='home-records'),
    path('home/featured/', HomeSectionView.as_view(), {'section': 'featured'}, name='home-featured'),
    path('home/editorial/', HomeEditorialView.as_view(), name='home-editorial'),
    path('home/editorial/candidates/', HomeEditorialCandidatesView.as_view(), name='home-editorial-candidates'),
    path('home/editorial/preview/selection/', PreviewHomeSectionView.as_view(), {'section': 'selection'}, name='home-preview-selection'),
    path('home/editorial/preview/records/', PreviewHomeSectionView.as_view(), {'section': 'records'}, name='home-preview-records'),
    path('home/editorial/preview/featured/', PreviewHomeSectionView.as_view(), {'section': 'featured'}, name='home-preview-featured'),
    *router.urls,
]
