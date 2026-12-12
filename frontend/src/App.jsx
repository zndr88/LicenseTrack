import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContract } from "./api/contracts.js";
import { getNotifications } from "./api/notifications.js";
import AppRouter from "./AppRouter.jsx";
import { queryKeys } from "./queryKeys.js";
import { fetchLicenseStats, fetchPendingOrders } from "./queryFns.js";
import { createManualEntryData } from "./constants/licenseData.js";

async function fetchNotifications() {
  const { data, error } = await getNotifications();
  if (error) throw new Error(error);
  if (!Array.isArray(data)) throw new Error("Notification data was not returned by the server.");
  return data;
}

function buildSidebarStats(stats, orders) {
  if (!stats) return null;
  return {
    active: (stats.total_active ?? 0) - (stats.total_expiring ?? 0),
    upcoming: stats.total_upcoming ?? 0,
    pending: orders.filter((po) => po.status !== "converted").length,
    expiring: stats.total_expiring ?? 0,
    expired: stats.total_expired ?? 0,
    renewed: stats.total_renewed ?? 0,
    retired: stats.total_retired ?? 0,
    legacy: stats.total_legacy ?? 0,
    renewalInProgress: stats.total_pending ?? 0,
    retirementScheduled: stats.total_retirement_scheduled ?? 0,
  };
}

async function fetchPortfolioStats(queryClient, archiveMode) {
  const [stats, orders] = await Promise.all([
    queryClient.fetchQuery({
      queryKey: queryKeys.licenseStats,
      queryFn: fetchLicenseStats,
    }),
    // Archive mode hides Pending Orders, so its list is not requested.
    archiveMode
      ? []
      : queryClient.fetchQuery({
        queryKey: queryKeys.pendingOrders,
        queryFn: fetchPendingOrders,
      }),
  ]);
  return buildSidebarStats(stats, orders);
}
import ChangePasswordModal from "./components/auth/ChangePasswordModal.jsx";
import LoginScreen from "./components/auth/LoginScreen.jsx";
import Sidebar from "./components/layout/Sidebar.jsx";
import TopBar from "./components/layout/TopBar.jsx";
import { ROLE_PERMISSIONS } from "./constants/permissions.js";
import { useAppNavigation } from "./hooks/useAppNavigation.js";
import { useUrlSync } from "./hooks/useUrlSync.js";
import { useAppSettings } from "./hooks/useAppSettings.js";
import { useAuth } from "./hooks/useAuth.js";
import { ArchiveModeContext } from "./hooks/useArchiveMode.js";
import { DEFAULT_PAGE, isPageAvailable } from "./utils/appRoutes.js";
import { useLicenseCreation } from "./hooks/useLicenseCreation.js";
import { useToast } from "./hooks/useToast.js";
import MessageBanner from "./components/ui/MessageBanner.jsx";
import { NumberFormatContext } from "./components/ui/NumberFormatContext.js";

const DEFAULT_SIDEBAR_STATS = { active: 0, upcoming: 0, pending: 0, expiring: 0, expired: 0, renewed: 0 };
const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";

export default function App() {
  const queryClient = useQueryClient();
  const { toast, showSuccess, showError, showToast, dismissToast } = useToast();
  const {
    userSettings,
    setUserSettings,
    globalSettings,
    setGlobalSettings,
    loadSettings,
    loadGlobalSettings,
    handleSectionSaved,
    handleSettingsDiscard,
    handleToggleSidebar,
  } = useAppSettings({ showError });
  const numberFormatSettings = useMemo(
    () => ({ numberFormatLocale: userSettings.numberFormatLocale }),
    [userSettings.numberFormatLocale],
  );
  const {
    currentUser,
    setCurrentUser,
    authBootstrapping,
    handleLogout,
  } = useAuth({
    sessionTimeout: globalSettings.sessionTimeout,
    showToast,
  });

  const archiveMode = globalSettings.archiveMode === true;
  // Until settings load, archive mode is unknown: requests for pages it may
  // hide wait for it.
  const archiveModeValue = typeof globalSettings.archiveMode === "boolean" ? globalSettings.archiveMode : null;
  const procurementDataEnabled = archiveModeValue === false;

  const notificationQuery = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: fetchNotifications,
    enabled: !!currentUser && procurementDataEnabled,
    placeholderData: keepPreviousData,
  });
  const notifications = !archiveMode && Array.isArray(notificationQuery.data) ? notificationQuery.data : [];
  const notificationDataAvailable = !archiveMode && Array.isArray(notificationQuery.data);

  // Switching archive mode reloads every query (below), so the key stays the same.
  const { data: sidebarStats = DEFAULT_SIDEBAR_STATS } = useQuery({
    queryKey: queryKeys.portfolioStats,
    queryFn: () => fetchPortfolioStats(queryClient, archiveMode),
    enabled: !!currentUser && archiveModeValue !== null,
  });

  const navigation = useAppNavigation({
    currentUser,
    setUserSettings,
  });

  const {
    page,
    setPage,
    handleSetPage,
    handleRegisterNavGuard,
    interceptLeave,
    handleRegisterLeaveGuard,
    confirmData,
    setConfirmData,
    selectedId,
    setSelectedId,
    handleSetSelectedId,
    statsVisible,
    setStatsVisible,
    openContractId,
    setOpenContractId,
    licenseFullView,
    handleFullView,
    highlightSourcingId,
    setHighlightSourcingId,
    highlightPendingOrderId,
    setHighlightPendingOrderId,
  } = navigation;

  // Deep links: the demo build is served from static hosting without an SPA
  // fallback, so it keeps in-memory navigation only.
  useUrlSync({
    enabled: Boolean(currentUser) && !DEMO_MODE,
    page,
    navigateToPage: handleSetPage,
    selectedId,
    selectLicense: handleSetSelectedId,
    interceptLeave,
  });

  // Switching archive mode changes statuses and what each page shows: reload
  // everything. The first value after sign-in is a load, not a switch.
  const loadedArchiveModeRef = useRef(undefined);
  useEffect(() => {
    const value = globalSettings.archiveMode;
    if (typeof value !== "boolean") return;
    const previous = loadedArchiveModeRef.current;
    loadedArchiveModeRef.current = value;
    if (typeof previous === "boolean" && previous !== value) queryClient.resetQueries();
  }, [globalSettings.archiveMode, queryClient]);

  // A page hidden in archive mode (also reached by an old link) opens License Overview.
  useEffect(() => {
    if (!isPageAvailable(page, archiveMode)) setPage(DEFAULT_PAGE);
  }, [page, archiveMode, setPage]);

  const handleSidebarStatsChange = useCallback((s) => {
    queryClient.setQueryData(queryKeys.portfolioStats, s);
  }, [queryClient]);

  useEffect(() => {
    if (currentUser) {
      loadSettings();
      loadGlobalSettings(currentUser);
    }
  }, [currentUser, loadSettings, loadGlobalSettings]);

  const handleConfirm = useLicenseCreation({
    setConfirmData,
    setPage,
    setSelectedId,
    showError,
  });

  const handleCreateContract = useCallback(async ({ contractNumber, publisherName }) => {
    const { data, error } = await createContract({ contract_number: contractNumber, publisher_name: publisherName });
    if (error) { showError(error); return; }
    setPage("contracts");
    setOpenContractId(data.id);
  }, [showError, setPage, setOpenContractId]);

  if (authBootstrapping) return null;

  if (!currentUser) return <LoginScreen onLogin={(u) => setCurrentUser(u)} />;

  if (currentUser.mustChangePassword && currentUser.authProvider !== "oidc") return (
    <ChangePasswordModal onSuccess={() => setCurrentUser((u) => ({ ...u, mustChangePassword: false }))} />
  );

  const perms = ROLE_PERMISSIONS[currentUser.role];
  const sidebarW = userSettings.sidebarCollapsed ? 52 : 240;

  return (
    <NumberFormatContext.Provider value={numberFormatSettings}>
    <ArchiveModeContext.Provider value={archiveModeValue}>
    <div className="app" style={{ paddingLeft: sidebarW }}>
      <Sidebar
        page={page}
        setPage={handleSetPage}
        setSelectedId={handleSetSelectedId}
        currentUser={currentUser}
        collapsed={userSettings.sidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
        showPortfolioOverview={userSettings.showPortfolioOverview !== false}
        stats={sidebarStats}
      />

      <div className="app-right">
        <TopBar
          page={page}
          onNavigate={handleSetPage}
          currentUser={currentUser}
          notifications={notifications}
          notificationsAvailable={notificationDataAvailable}
          notificationsLoading={notificationQuery.isPending}
          onLogout={handleLogout}
          perms={perms}
          onAddLicense={() => {
            const open = () => setConfirmData(createManualEntryData());
            if (!interceptLeave(open)) open();
          }}
        />
        {DEMO_MODE && (
          <div className="demo-banner" role="status">
            Demo mode - sample data, stored only in your browser, resets on logout or refresh.
          </div>
        )}

        <main className="main">
          <AppRouter
            page={page}
            setPage={setPage}
            perms={perms}
            currentUser={currentUser}
            userSettings={userSettings}
            setUserSettings={setUserSettings}
            globalSettings={globalSettings}
            setGlobalSettings={setGlobalSettings}
            showError={showError}
            showSuccess={showSuccess}
            showToast={showToast}
            confirmData={confirmData}
            setConfirmData={setConfirmData}
            selectedId={selectedId}
            setSelectedId={setSelectedId}
            handleSetSelectedId={handleSetSelectedId}
            statsVisible={statsVisible}
            setStatsVisible={setStatsVisible}
            notifications={notifications}
            notificationData={notificationQuery.data ?? null}
            notificationsLoading={notificationQuery.isPending}
            notificationsError={notificationQuery.isError ? notificationQuery.error?.message : null}
            notificationsFetching={notificationQuery.isFetching}
            onRetryNotifications={notificationQuery.refetch}
            licenseFullView={licenseFullView}
            handleFullView={handleFullView}
            highlightSourcingId={highlightSourcingId}
            setHighlightSourcingId={setHighlightSourcingId}
            highlightPendingOrderId={highlightPendingOrderId}
            setHighlightPendingOrderId={setHighlightPendingOrderId}
            openContractId={openContractId}
            setOpenContractId={setOpenContractId}
            handleConfirm={handleConfirm}
            handleCreateContract={handleCreateContract}
            handleRegisterNavGuard={handleRegisterNavGuard}
            interceptLeave={interceptLeave}
            handleRegisterLeaveGuard={handleRegisterLeaveGuard}
            handleSettingsDiscard={handleSettingsDiscard}
            handleSectionSaved={handleSectionSaved}
            handleSidebarStatsChange={handleSidebarStatsChange}
          />
        </main>
      </div>

      <MessageBanner floating message={toast} onDismiss={dismissToast} />
    </div>
    </ArchiveModeContext.Provider>
    </NumberFormatContext.Provider>
  );
}
