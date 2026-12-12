import React, { lazy, Suspense } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "./queryKeys.js";
import {
  invalidateCompletenessRules,
  invalidateCustomFieldDefinitions,
  invalidateImportState,
  invalidateNotifications,
  invalidatePortfolioState,
} from "./queryInvalidation.js";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import PageErrorFallback from "./components/PageErrorFallback.jsx";
import LicensesPage from "./components/pages/LicensesPage.jsx";
import { createManualEntryData } from "./constants/licenseData.js";
import { useArchiveMode } from "./hooks/useArchiveMode.js";
import { DEFAULT_PAGE, isPageAvailable } from "./utils/appRoutes.js";

const InvoiceConfirmModal = lazy(() => import("./components/licenses/InvoiceConfirmModal.jsx"));
const RenewalWorkbenchPage = lazy(() => import("./components/pages/RenewalWorkbenchPage.jsx"));
const SourcingPage = lazy(() => import("./components/pages/SourcingPage.jsx"));
const PendingOrdersPage = lazy(() => import("./components/pages/PendingOrdersPage.jsx"));
const NotificationsPage = lazy(() => import("./components/pages/NotificationsPage.jsx"));
const ReportsPage = lazy(() => import("./components/pages/ReportsPage.jsx"));
const SettingsPage = lazy(() => import("./components/pages/SettingsPage.jsx"));
const AdminPage = lazy(() => import("./components/pages/AdminPage.jsx"));
const CSVImportPage = lazy(() => import("./components/pages/CSVImportPage.jsx"));
const ContractsPage = lazy(() => import("./components/pages/ContractsPage.jsx"));
const HelpPage = lazy(() => import("./components/pages/HelpPage.jsx"));

const renderPageError = (props) => <PageErrorFallback {...props} />;

export default function AppRouter({
  page: requestedPage,
  setPage,
  perms,
  currentUser,
  userSettings,
  setUserSettings,
  globalSettings,
  setGlobalSettings,
  showError,
  showSuccess,
  showToast,
  confirmData,
  setConfirmData,
  selectedId,
  setSelectedId,
  handleSetSelectedId,
  statsVisible,
  setStatsVisible,
  notifications,
  notificationData,
  notificationsLoading,
  notificationsError,
  notificationsFetching,
  onRetryNotifications,
  licenseFullView,
  handleFullView,
  highlightSourcingId,
  setHighlightSourcingId,
  highlightPendingOrderId,
  setHighlightPendingOrderId,
  openContractId,
  setOpenContractId,
  handleConfirm,
  handleCreateContract,
  handleRegisterNavGuard,
  interceptLeave,
  handleRegisterLeaveGuard,
  handleSettingsDiscard,
  handleSectionSaved,
  handleSidebarStatsChange,
}) {
  const queryClient = useQueryClient();
  const archiveMode = useArchiveMode();
  // App redirects a page hidden in archive mode; until then, show the default.
  const page = isPageAvailable(requestedPage, archiveMode) ? requestedPage : DEFAULT_PAGE;
  // Runs `proceed` now, or after the user discards an unsaved license edit.
  const leaveLicenseEditThen = (proceed) => {
    if (!interceptLeave?.(proceed)) proceed();
  };

  return (
    <>
      {/* Keyed by page: an error on one page is cleared by opening another. */}
      <ErrorBoundary key={page} label="Page" fallback={renderPageError}>
      <Suspense fallback={<div className="page-loading">Loading...</div>}>
        {page === "licenses" && (
          <LicensesPage
            selectedId={selectedId}
            setSelectedId={handleSetSelectedId}
            user={currentUser}
            userSettings={userSettings}
            setUserSettings={setUserSettings}
            globalSettings={globalSettings}
            showError={showError}
            showSuccess={showSuccess}
            showToast={showToast}
            onAddLicense={() => setConfirmData(createManualEntryData())}
            fullView={licenseFullView}
            onFullView={handleFullView}
            statsVisible={statsVisible}
            onSetStatsVisible={setStatsVisible}
            // Archive mode hides these pages: history shows the record without a link.
            onNavigateToSourcing={archiveMode ? undefined : (id) => leaveLicenseEditThen(() => { setPage("sourcing"); setHighlightSourcingId(id); })}
            onNavigateToPendingOrder={archiveMode ? undefined : (id) => leaveLicenseEditThen(() => { setPage("pending-orders"); setHighlightPendingOrderId(id); })}
            onNavigateToContract={(id) => leaveLicenseEditThen(() => { setPage("contracts"); setOpenContractId(id); })}
            onCreateContract={handleCreateContract}
            interceptLeave={interceptLeave}
            onRegisterLeaveGuard={handleRegisterLeaveGuard}
            onSourcingCreated={() => queryClient.invalidateQueries({ queryKey: queryKeys.sourcing })}
            onStatsChange={handleSidebarStatsChange}
            onPortfolioStateChange={() => invalidatePortfolioState(queryClient)}
          />
        )}

        {page === "renewal-workbench" && (
          <RenewalWorkbenchPage
            user={currentUser}
            userSettings={userSettings}
            setUserSettings={setUserSettings}
            globalSettings={globalSettings}
            showError={showError}
            showSuccess={showSuccess}
            onNavigateToLicense={(id) => { setPage("licenses"); handleSetSelectedId(id); }}
            onNavigateToSourcing={(id) => { setPage("sourcing"); setHighlightSourcingId(id); }}
            onNavigateToPendingOrder={(id) => { setPage("pending-orders"); setHighlightPendingOrderId(id); }}
          />
        )}

        {page === "sourcing" && currentUser.role !== "viewer" && (
          <SourcingPage
            user={currentUser}
            userSettings={userSettings}
            highlightId={highlightSourcingId}
            onClearHighlight={() => setHighlightSourcingId(null)}
            onPendingOrdersReload={() => queryClient.invalidateQueries({ queryKey: queryKeys.pendingOrders })}
            onRenewalsReload={() => queryClient.invalidateQueries({ queryKey: queryKeys.renewals })}
            onPortfolioStateChange={() => invalidatePortfolioState(queryClient)}
            onNavigateToPendingOrder={(id) => { setPage("pending-orders"); setHighlightPendingOrderId(id); }}
            onNavigateToLicense={(id) => { setPage("licenses"); handleSetSelectedId(id); }}
          />
        )}

        {page === "pending-orders" && currentUser.role !== "viewer" && (
          <PendingOrdersPage
            user={currentUser}
            userSettings={userSettings}
            showError={showError}
            showSuccess={showSuccess}
            onLicensesReload={() => queryClient.invalidateQueries({ queryKey: queryKeys.licenses })}
            onRenewalsReload={() => queryClient.invalidateQueries({ queryKey: queryKeys.renewals })}
            onPortfolioStateChange={() => invalidatePortfolioState(queryClient)}
            onNotificationsReload={() => invalidateNotifications(queryClient)}
            onNavigateToLicense={(id) => { handleSetSelectedId(id); setPage("licenses"); }}
            highlightId={highlightPendingOrderId}
            onClearHighlight={() => setHighlightPendingOrderId(null)}
          />
        )}

        {page === "notifications" && (
          <NotificationsPage
            notifications={notifications}
            notificationData={notificationData}
            notificationsLoading={notificationsLoading}
            notificationsError={notificationsError}
            notificationsFetching={notificationsFetching}
            onRetryNotifications={onRetryNotifications}
            globalSettings={globalSettings}
            setSelectedId={setSelectedId}
            setPage={setPage}
          />
        )}

        {page === "admin" && perms.canAdminSettings && (
          <AdminPage
            userSettings={userSettings}
            setUserSettings={setUserSettings}
            globalSettings={globalSettings}
            setGlobalSettings={setGlobalSettings}
            user={currentUser}
            onError={showError}
            onToast={showToast}
            onRefreshLicenses={() => queryClient.invalidateQueries({ queryKey: queryKeys.licenses })}
            onRefreshNotifications={() => invalidateNotifications(queryClient)}
            onCompletenessRulesChanged={() => invalidateCompletenessRules(queryClient)}
            onCustomFieldsChanged={() => invalidateCustomFieldDefinitions(queryClient)}
            onPortfolioReset={() => queryClient.invalidateQueries()}
            navGuard={{
              navigate: setPage,
              registerNavGuard: handleRegisterNavGuard,
              discard: handleSettingsDiscard,
              sectionSaved: handleSectionSaved,
            }}
            currentUserId={currentUser.id}
          />
        )}

        {page === "user-settings" && (
          <SettingsPage userSettings={userSettings} setUserSettings={setUserSettings} globalSettings={globalSettings} setGlobalSettings={setGlobalSettings} user={currentUser} onError={showError} onToast={showToast} onRefreshLicenses={() => queryClient.invalidateQueries({ queryKey: queryKeys.licenses })} onRefreshNotifications={() => invalidateNotifications(queryClient)} onCompletenessRulesChanged={() => invalidateCompletenessRules(queryClient)} onCustomFieldsChanged={() => invalidateCustomFieldDefinitions(queryClient)} navGuard={{ navigate: setPage, registerNavGuard: handleRegisterNavGuard, discard: handleSettingsDiscard, sectionSaved: handleSectionSaved }} _mySettingsOnly={true} />
        )}

        {page === "import" && currentUser.role !== "viewer" && (
          <CSVImportPage
            userSettings={userSettings}
            canManageImportMappings={currentUser.role === "admin"}
            onImportComplete={() => {
              invalidateImportState(queryClient);
            }}
            onGoToLicenses={() => { invalidateNotifications(queryClient); setPage("licenses"); }}
            navGuard={{ navigate: setPage, registerNavGuard: handleRegisterNavGuard }}
          />
        )}

        {page === "reports" && (
          <ReportsPage userSettings={userSettings} globalSettings={globalSettings} onError={showError} />
        )}

        {page === "contracts" && (
          <ContractsPage
            user={currentUser}
            userSettings={userSettings}
            showError={showError}
            onNavigateToLicense={(licenseId) => { setPage("licenses"); handleSetSelectedId(licenseId); }}
            openContractId={openContractId}
            onClearOpenContractId={() => setOpenContractId(null)}
          />
        )}

        {page === "help" && (
          <HelpPage />
        )}
      </Suspense>
      </ErrorBoundary>

      {confirmData && perms.canUpload && (
        <Suspense fallback={null}>
          <InvoiceConfirmModal
            data={confirmData}
            userSettings={userSettings}
            onConfirm={handleConfirm}
            onCancel={() => setConfirmData(null)}
          />
        </Suspense>
      )}
    </>
  );
}
