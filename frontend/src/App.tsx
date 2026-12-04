import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { lazy, Suspense, useLayoutEffect } from "react";
import { retainedCity } from "./pages/city/retainedCity";
import { CityRoute } from "./pages/city/CityRoute";
const TraineePage = lazy(() => import("./pages/TraineePage").then(module => ({ default: module.TraineePage })));
const TraineeCity = lazy(() => import("./pages/city/TraineeCity").then(module => ({ default: module.TraineeCity })));

import { useAuth } from "./auth/AuthContext";
import { useAccess } from "./auth/AccessContext";
import { SectionGuard } from "./components/SectionGuard";
import { appEntryRedirect } from "./navigation";
import { LoginPage } from "./auth/LoginPage";
import { AppLayout } from "./components/AppLayout";
import { DriverSimulator, usePhoneFrameBridge } from "./pages/DriverPhone";
import { ErrorState, Skeleton } from "./components/ui";
import { AdminOperatorsPage } from "./pages/AdminOperatorsPage";
import { AdminRequestsPage } from "./pages/AdminRequestsPage";
import { CabinetPage } from "./pages/CabinetPage";
import { RatingPage } from "./pages/RatingPage";
import { RacePage } from "./pages/RacePage";
import { ShopPage } from "./pages/ShopPage";
import { CoinsPage } from "./pages/CoinsPage";
import { UsersPage } from "./pages/UsersPage";
import { GroupsPage } from "./pages/GroupsPage";
import { PersonWindow, UserDetailPage } from "./pages/UserDetailPage";
import { PeriodsPage } from "./pages/PeriodsPage";
import { SessionsPage } from "./pages/SessionsPage";
import { AuditPage } from "./pages/AuditPage";
import { AccessPage } from "./pages/AccessPage";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { SummaryPage } from "./pages/SummaryPage";
import { TrainerHome } from "./pages/TrainingTools";
import { DriverAnalyticsPage } from "./pages/DriverAnalyticsPage";
import { LevelsAdminPage } from "./pages/LevelsAdminPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { EconomyPage } from "./pages/EconomyPage";
import { StoreAdminPage } from "./pages/StoreAdminPage";
import { LearningStudioPage } from "./pages/LearningStudioPage";
import { GamesPage } from "./pages/GamesPage";
import { WalletPage } from "./pages/WalletPage";
import { ReportsPage } from "./pages/ReportsPage";

const AccessAdminPage = lazy(() => import("./pages/AccessAdminPage").then((module) => ({ default: module.AccessAdminPage })));
const DriverAppPage = lazy(() => import("./pages/DriverAppPage").then((module) => ({ default: module.DriverAppPage })));
const ProfilePage = lazy(() => import("./pages/ProfilePage").then((module) => ({ default: module.ProfilePage })));
const SimulatorPage = lazy(() => import("./pages/SimulatorPage").then((module) => ({ default: module.SimulatorPage })));
const WorkSitesPage = lazy(() => import("./pages/WorkSitesPage").then(module => ({ default: module.WorkSitesPage })));
const WorkSitesGate = lazy(() => import("./pages/qr/WorkSitesGate").then(module => ({ default: module.WorkSitesGate })));
const QrAccessPage = lazy(() => import("./pages/qr/QrAccessPage").then(module => ({ default: module.QrAccessPage })));
const CityAdminPage = lazy(() => import("./pages/city/CityAdminPage").then(module => ({ default: module.CityAdminPage })));
const ScenarioPage = lazy(() => import("./pages/scenarios/ScenarioPage").then(module => ({ default: module.ScenarioPage })));
const VoiceTrainingPage = lazy(() => import("./pages/voice/VoiceTrainingPage").then(module => ({ default: module.VoiceTrainingPage })));
const VoiceHome = lazy(() => import("./pages/voice/VoiceTeamPage").then(module => ({ default: module.VoiceHome })));
const VoiceTeamCallPage = lazy(() => import("./pages/voice/VoiceTeamPage").then(module => ({ default: module.VoiceTeamCallPage })));
const VoiceScenariosPage = lazy(() => import("./pages/voice/VoiceScenariosPage").then(module => ({ default: module.VoiceScenariosPage })));

export function App() {
  const { user, loading, atLeast, restoreError, retryRestore } = useAuth();
  const access = useAccess();
  const location = useLocation();
  const cityOwner = user && !access.loading && !access.error && access.canPath("/training/city") ? `${user.id}:${user.role}` : null;
  useLayoutEffect(() => { retainedCity.setOwner(cityOwner); }, [cityOwner]);
  useLayoutEffect(() => () => retainedCity.clear(), []);
  const leavingPhone = usePhoneFrameBridge(!loading && !user && !restoreError);
  if (leavingPhone) return null;

  if (loading) {
    return (
      <div className="boot">
        <Skeleton height={44} width={220} radius="var(--radius-m)" />
      </div>
    );
  }

  if (!user && restoreError) return <div className="boot"><ErrorState error={restoreError} onRetry={retryRestore} /></div>;
  if (!user) return <LoginPage />;

  if (access.loading) return <div className="boot"><Skeleton height={44} width={220} /></div>;
  if (access.error) return <div className="boot"><ErrorState error={access.error} onRetry={access.refresh} /></div>;

  // Older installed apps keep /cabinet as their launch URL even after a manifest update.
  // Resolve it through current access instead of granting staff operator-only permissions.
  const entryRedirect = appEntryRedirect(location.pathname, access.home, access.canPath);
  if (entryRedirect) return <Navigate to={entryRedirect} replace />;

  return (
    <Routes>
      <Route path="/training/work-sites" element={<SectionGuard standalone><Suspense fallback={<div className="boot"><Skeleton height={300} /></div>}><WorkSitesGate><WorkSitesPage /></WorkSitesGate></Suspense></SectionGuard>} />
      <Route path="/simulator" element={<SectionGuard standalone><DriverSimulator app={<Suspense fallback={<div className="boot"><Skeleton height={44} width={220} /></div>}><DriverAppPage /></Suspense>} /></SectionGuard>} />
      <Route path="/simulator/attempts/:attemptId" element={<SectionGuard standalone><Suspense fallback={<Skeleton height={300} />}><SimulatorPage /></Suspense></SectionGuard>} />
      <Route element={<AppLayout />}>
        <Route path="/trainee" element={<Suspense fallback={<Skeleton height={400} />}><TraineePage /></Suspense>} />
        <Route path="/training/city" element={user.role === "trainee" ? <Suspense fallback={<div className="city-immersive city-immersive--empty" />}><TraineeCity /></Suspense> : <CityRoute />} />
        <Route path="/training/voice" element={<Suspense fallback={<Skeleton height={400} />}><VoiceHome /></Suspense>} />
        <Route path="/training/voice/calls/:attemptId" element={<Suspense fallback={<Skeleton height={400} />}><VoiceTeamCallPage /></Suspense>} />
        <Route path="/training/voice/attempts/:attemptId" element={<Suspense fallback={<Skeleton height={400} />}><VoiceTrainingPage /></Suspense>} />
        <Route path="/training/scenarios/:key" element={<Suspense fallback={<Skeleton height={400} />}><ScenarioPage /></Suspense>} />
        <Route path="/training/scenarios/attempts/:attemptId" element={<Suspense fallback={<Skeleton height={400} />}><ScenarioPage /></Suspense>} />
        <Route path="/admin/learning/city" element={<Suspense fallback={<Skeleton height={400} />}><CityAdminPage /></Suspense>} />
        <Route path="/admin/learning/voice-scenarios" element={<Suspense fallback={<Skeleton height={400} />}><VoiceScenariosPage /></Suspense>} />
        <Route path="/admin/learning/voice-scenarios/:scenarioId" element={<Suspense fallback={<Skeleton height={400} />}><VoiceScenariosPage /></Suspense>} />
        <Route path="/qr-access" element={<Suspense fallback={<Skeleton height={300} />}><QrAccessPage /></Suspense>} />
        <Route index element={<Navigate to={access.home} replace />} />
        <Route path="/admin/access" element={atLeast("admin") ? <Suspense fallback={<Skeleton height={300} />}><AccessAdminPage /></Suspense> : <AccessPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/cabinet" element={<CabinetPage />} />
        <Route path="/rating" element={<RatingPage />} />
        <Route path="/race" element={<RacePage />} />
        <Route path="/shop" element={<ShopPage />} />
        <Route path="/shop/coins" element={<CoinsPage />} />
        <Route path="/profile" element={<Suspense fallback={<Skeleton height={300} />}><ProfilePage /></Suspense>} />
        <Route path="/sessions" element={<Navigate to="/admin/sessions" replace />} />
        {/* «Мой прогресс» is gone: the level and the nearest achievements are in the cabinet. */}
        <Route path="/progress" element={<Navigate to="/cabinet" replace />} />
        <Route path="/wallet" element={<WalletPage />} />
        <Route path="/admin/wallet" element={<WalletPage administrative />} />
        <Route path="/games" element={<GamesPage />} />
        <Route path="/admin/games" element={<GamesPage administrative />} />
        <Route path="/admin/learning" element={<LearningStudioPage />} />
        <Route path="/trainer" element={<TrainerHome />} />
        <Route path="/admin/learning-analytics" element={<DriverAnalyticsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/admin/summary" element={<SummaryPage />} />
        <Route path="/admin/levels" element={<LevelsAdminPage />} />
        <Route path="/admin/settings" element={<SettingsPage />} />
        <Route path="/admin/economy" element={<EconomyPage />} />
        <Route path="/admin/store" element={<StoreAdminPage />} />
        <Route path="/admin/users" element={<><UsersPage /><PersonWindow /></>} />
        <Route path="/admin/users/:userId" element={<UserDetailPage />} />
        <Route path="/admin/groups" element={<><GroupsPage /><PersonWindow /></>} />
        <Route path="/admin/periods" element={<PeriodsPage />} />
        <Route path="/admin/sessions" element={access.isDeveloper ? <SessionsPage /> : <AccessPage />} />
        <Route path="/admin/audit" element={atLeast("admin") ? <AuditPage /> : <AccessPage />} />
        <Route
          path="/admin/operators"
          element={<><AdminOperatorsPage /><PersonWindow /></>}
        />
        <Route
          path="/admin/requests"
          element={<AdminRequestsPage />}
        />
        <Route path="*" element={<AccessPage missing />} />
      </Route>
    </Routes>
  );
}
