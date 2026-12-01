from django.urls import path
from .views import RecommendationDetailView, RecommendationListView, RecommendationPreferenceView, RecommendationProfileView, RecommendationIdentityReviewView, RecommendationWantView
from .views import RecommendationFeedbackView, RecommendationFeedbackUndoView, RecommendationHiddenFeedbackView
from .views import RecommendationCapabilitiesView
from .views import RecommendationIdentityBatchView
from .views import RecommendationIdentityManagementView
from .views import RecommendationProfilePreviewView
from .views import RecommendationContextView
from .eligibility_views import RecommendationEligibilityView, RecommendationEligibilityRevokeView, RecommendationEligibilityApplyView

app_name = 'recommendations'

from .exploration_views import (ExplorationCatalogView, ExplorationContractView,
    ExplorationListView, ExplorationDetailView, ExplorationContextView, ExplorationRecordReferenceView, ExplorationOptionsView)

from .access_admin_views import AccessControlView, AccessApplicationsView, AccessApplicationView
from .series_views import SeriesRelationsView, SeriesWorkspaceView, SeriesDetailView, SeriesWantView, SeriesRecordView, SeriesAnnotationsView
from .exploration_views import SeriesExplorationListView, SeriesExplorationContextView, SeriesExplorationDetailView
from .series_reminder_views import SeriesRemindersView, SeriesReminderPresentationView
from .credits_views import (CreditsSearchView, CreditsSummaryView, CreditsRecordView, CreditsEntityView,
                           CreditsWorksView, CreditsDetailView, CreditsWantView)
from .creator_views import (CreatorProfileView, CreatorFollowCreateView, PrivateCreatorFollowView,
                           CreatorWorkspaceView, CreatorFollowsWorkspaceView, CreatorRefreshView)
from .creator_activity_views import CreatorActivityView, CreatorActivityPreferenceView

urlpatterns = [
    path('creators/refresh/', CreatorRefreshView.as_view(), name='creator-refresh'),
    path('creators/activity/', CreatorActivityView.as_view(), name='creator-activity'),
    path('creators/activity/preferences/', CreatorActivityPreferenceView.as_view(), name='creator-activity-preferences'),
    path('creators/follows/workspace/', CreatorFollowsWorkspaceView.as_view(), name='creator-follows-workspace'),
    path('credits/entities/<str:kind>/<int:person_id>/workspace/', CreatorWorkspaceView.as_view(), name='creator-workspace'),
    path('creators/follows/', PrivateCreatorFollowView.as_view(), name='creator-follows'),
    path('creators/follows/<str:kind>/<int:person_id>/', PrivateCreatorFollowView.as_view(), name='creator-follow'),
    path('credits/entities/<str:kind>/<int:person_id>/profile/', CreatorProfileView.as_view(), name='creator-profile'),
    path('credits/entities/<str:kind>/<int:person_id>/follow/', CreatorFollowCreateView.as_view(), name='creator-follow-create'),
    path('identities/manage/', RecommendationIdentityManagementView.as_view(), name='identity-management'),
    path('credits/search/', CreditsSearchView.as_view(), name='credits-search'),
    path('credits/subjects/<int:bangumi_id>/', CreditsSummaryView.as_view(), name='credits-summary'),
    path('credits/record/<int:record_id>/', CreditsRecordView.as_view(), name='credits-record'),
    path('credits/entities/<str:kind>/<int:person_id>/', CreditsEntityView.as_view(), name='credits-entity'),
    path('credits/entities/<str:kind>/<int:person_id>/works/', CreditsWorksView.as_view(), name='credits-works'),
    path('credits/entities/<str:kind>/<int:person_id>/items/<int:target_id>/', CreditsDetailView.as_view(), name='credits-detail'),
    path('credits/entities/<str:kind>/<int:person_id>/items/<int:target_id>/want/', CreditsWantView.as_view(), name='credits-want'),
    path('series/reminders/presentation/', SeriesReminderPresentationView.as_view(), name='series-reminder-presentation'),
    path('series/reminders/', SeriesRemindersView.as_view(), name='series-reminders'),
    path('series/annotations/', SeriesAnnotationsView.as_view(), name='series-annotations'),
    path('explore/series/', SeriesExplorationListView.as_view(), name='series-explore-list'),
    path('explore/series/context/', SeriesExplorationContextView.as_view(), name='series-explore-context'),
    path('explore/series/<int:bangumi_id>/', SeriesExplorationDetailView.as_view(), name='series-explore-detail'),
    path('series/record/<int:record_id>/', SeriesRecordView.as_view(), name='series-record'),
    path('series/<int:bangumi_id>/workspace/', SeriesWorkspaceView.as_view(), name='series-workspace'),
    path('series/<int:bangumi_id>/items/<int:target_id>/', SeriesDetailView.as_view(), name='series-detail'),
    path('series/<int:bangumi_id>/items/<int:target_id>/want/', SeriesWantView.as_view(), name='series-want'),
    path('series/<int:bangumi_id>/', SeriesRelationsView.as_view(), name='series-relations'),
    path('explore/', ExplorationListView.as_view(), name='explore-list'),
    path('explore/context/', ExplorationContextView.as_view(), name='explore-context'),
    path('explore/record/<int:record_id>/', ExplorationRecordReferenceView.as_view(), name='explore-record'),
    path('explore/<int:bangumi_id>/', ExplorationDetailView.as_view(), name='explore-detail'),
    path('explore/catalog/', ExplorationCatalogView.as_view(), name='explore-catalog'),
    path('explore/contract/', ExplorationContractView.as_view(), name='explore-contract'),
    path('explore/options/', ExplorationOptionsView.as_view(), name='explore-options'),
    path('admin/control/', AccessControlView.as_view()),
    path('admin/applications/', AccessApplicationsView.as_view()),
    path('admin/applications/<int:user_id>/', AccessApplicationView.as_view()),
    path('', RecommendationListView.as_view(), name='list'),
    path('capabilities/', RecommendationCapabilitiesView.as_view(), name='capabilities'),
    path('context/', RecommendationContextView.as_view(), name='context'),
    path('eligibility/', RecommendationEligibilityView.as_view(), name='eligibility'),
    path('eligibility/apply/', RecommendationEligibilityApplyView.as_view(), name='eligibility-apply'),
    path('eligibility/revoke/', RecommendationEligibilityRevokeView.as_view(), name='eligibility-revoke'),
    path('profile/', RecommendationProfileView.as_view(), name='profile'),
    path('profile/preview/', RecommendationProfilePreviewView.as_view(), name='profile-preview'),
    path('preferences/', RecommendationPreferenceView.as_view(), name='preferences'),
    path('identities/', RecommendationIdentityReviewView.as_view(), name='identities'),
    path('identities/batch/', RecommendationIdentityBatchView.as_view(), name='identity-batch'),
    path('feedback/', RecommendationFeedbackView.as_view(), name='feedback'),
    path('feedback/undo/', RecommendationFeedbackUndoView.as_view(), name='feedback-undo'),
    path('feedback/hidden/', RecommendationHiddenFeedbackView.as_view(), name='feedback-hidden'),
    path('<int:bangumi_id>/', RecommendationDetailView.as_view(), name='detail'),
    path('<int:bangumi_id>/want/', RecommendationWantView.as_view(), name='want'),
]
