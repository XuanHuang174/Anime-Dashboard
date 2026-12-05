import { Navigate, Route } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import SeriesNavigation from './SeriesNavigation.jsx'
import RecommendationRoute from './RecommendationRoute.jsx'
import PublicHomePage from '../App.jsx'
import PublicSiteLayout from '../components/PublicSiteLayout.jsx'
import { PublicRouteLoading } from '../components/PublicLoading.jsx'
import { publicRouteModules } from '../utils/publicRouteModules.js'
import ShowcasePage from '../pages/ShowcasePage.jsx'
import AdminProtectedRoute from '../components/AdminProtectedRoute.jsx'
import ProtectedRoute from '../components/ProtectedRoute.jsx'
import ActivatePage from '../pages/ActivatePage.jsx'
import AdminDashboard from '../pages/AdminDashboard.jsx'
import AdminLogin from '../pages/AdminLogin.jsx'
import Dashboard from '../pages/Dashboard.jsx'
import FeaturedColumn from '../pages/FeaturedColumn.jsx'
import LoginPage from '../pages/LoginPage.jsx'
import PublicUniverse from '../pages/PublicUniverse.jsx'
import { PublicHistoryTracker } from '../hooks/usePublicHistory.js'
import ResetPasswordPage from '../pages/ResetPasswordPage.jsx'

const Discover = lazy(publicRouteModules['/discover'])
const DiscoverDetail = lazy(() => import('../pages/DiscoverDetail.jsx'))
const Season = lazy(publicRouteModules['/season'])
const Rankings = lazy(publicRouteModules['/rankings'])
const QuickPick = lazy(publicRouteModules['/pick'])
const SiteFeedback = lazy(publicRouteModules['/feedback'])
const publicDiscovery = Page => <Suspense fallback={<PublicRouteLoading/>}><Page /></Suspense>

function AppRouter() {
  return (
    <><PublicHistoryTracker /><SeriesNavigation>
      <Route element={<PublicSiteLayout />}>
        <Route path="/" element={<PublicHomePage />} />
        <Route path="/discover" element={publicDiscovery(Discover)} />
        <Route path="/season" element={publicDiscovery(Season)} />
        <Route path="/rankings" element={publicDiscovery(Rankings)} />
        <Route path="/pick" element={publicDiscovery(QuickPick)} />
        <Route path="/feedback" element={publicDiscovery(SiteFeedback)} />
        <Route path="/discover/:bangumiId" element={publicDiscovery(DiscoverDetail)} />
        <Route path="/showcase" element={<ShowcasePage />} />
        <Route path="/featured" element={<FeaturedColumn />} />
        <Route path="/universe" element={<PublicUniverse />} />
        <Route path="/shared/:username" element={<Dashboard />} />
      </Route>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/activate" element={<ActivatePage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/recommendations/*" element={<ProtectedRoute><RecommendationRoute /></ProtectedRoute>} />
      <Route path="/admin-login" element={<AdminLogin />} />
      <Route
        path="/admin-dashboard"
        element={(
          <AdminProtectedRoute>
            <AdminDashboard />
          </AdminProtectedRoute>
        )}
      />
      <Route
        path="/admin-dashboard/:moduleKey"
        element={(
          <AdminProtectedRoute>
            <AdminDashboard />
          </AdminProtectedRoute>
        )}
      />
      <Route
        path="/admin-dashboard/public-journal-review/:username"
        element={(
          <AdminProtectedRoute>
            <Dashboard />
          </AdminProtectedRoute>
        )}
      />
      <Route
        path="/dashboard"
        element={(
          <ProtectedRoute>
            <Dashboard />
          </ProtectedRoute>
        )}
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </SeriesNavigation></>
  )
}

export default AppRouter
