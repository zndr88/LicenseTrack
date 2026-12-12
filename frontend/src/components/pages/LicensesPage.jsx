import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_STATUS_FILTERS } from "../../constants/licenseData.js";
import { DEFAULT_DISPLAY_CURRENCY } from "../../constants/currencies.js";
import { formatCostByCurrency } from "../../utils/helpers.js";
import { formatNumber } from "../../utils/formatting.js";
import { getLicenseAttentionItems } from "../../utils/licenseAttention.js";
import { useLicenseData } from "../../hooks/useLicenseData.js";
import { useUserSettings } from "../../hooks/useUserSettings.js";
import Icon from "../ui/Icon.jsx";
import DetailPanel from "../licenses/DetailPanel.jsx";
import { exportFilteredCsv } from "./licenses/exportFilteredCsv.js";
import {
  COLUMN_DEFS,
  makeCustomFieldColumnDefs,
  mergeVisibleColumns,
  orderColumnDefs,
} from "./licenses/licenseColumns.js";
import { useLicenseActions } from "./licenses/useLicenseActions.js";
import { useLicensesPageData } from "./licenses/useLicensesPageData.js";
import { useLicenseTableState } from "./licenses/useLicenseTableState.js";
import LicenseAttentionPanel from "./licenses/LicenseAttentionPanel.jsx";
import PipelineStrip from "./licenses/PipelineStrip.jsx";
import LicenseBulkActions from "./licenses/LicenseBulkActions.jsx";
import LicenseStatusFilter from "./licenses/LicenseStatusFilter.jsx";
import LicenseTable from "./licenses/LicenseTable.jsx";
import LicenseToolbar from "./licenses/LicenseToolbar.jsx";
import LicenseGroupStrip from "./licenses/LicenseGroupStrip.jsx";
import DocumentPreviewPane from "./licenses/DocumentPreviewPane.jsx";
import { allGroupIds, findGroupPathIds, flattenGroups, groupLicenses, groupedLines } from "./licenses/registryGrouping.js";
import { useDocumentPreview } from "./licenses/useDocumentPreview.js";
import PoDocumentWarning from "./licenses/PoDocumentWarning.jsx";
import { manualPoTotalNote } from "../../utils/procurementTotals.js";
import { useArchiveMode } from "../../hooks/useArchiveMode.js";

export { exportFilteredCsv };

export default function LicensesPage({
  // Shared data from App
  selectedId,
  setSelectedId,
  user,
  userSettings,
  setUserSettings,
  globalSettings,
  showError,
  showSuccess,
  showToast,
  fullView: fullViewProp,
  onFullView,
  statsVisible,
  onSetStatsVisible,
  // For DetailPanel
  onNavigateToSourcing,
  onNavigateToPendingOrder,
  onNavigateToContract,
  onCreateContract,
  // Called after handleCreateRenewal so SourcingPage can refresh if mounted
  onSourcingCreated,
  // Reports portfolio-wide stats to App for the sidebar Portfolio Overview widget
  onStatsChange,
  onPortfolioStateChange,
  // Unsaved License Details edit: see interceptLeave in useAppNavigation
  interceptLeave,
  onRegisterLeaveGuard,
}) {
  const archiveMode = useArchiveMode();
  const displayCurrency = userSettings.displayCurrency ?? DEFAULT_DISPLAY_CURRENCY;
  const [inlineEditEnabled, setInlineEditEnabled] = useState(false);
  const appliedDefaultViewRef = useRef(null);
  const {
    documentPreview,
    openDocumentPreview,
    closeDocumentPreview,
    downloadPreviewDocument,
  } = useDocumentPreview({ showError });

  const {
    search, setSearch,
    statusFilters, setStatusFilters,
    currentPage, setCurrentPage,
    pageSize, setPageSize,
    sortCol, setSortCol, sortDir, setSortDir, handleSortCol,
    selectedIds, setSelectedIds,
    showBulkDeleteConfirm, setShowBulkDeleteConfirm,
    filterRowOpen, setFilterRowOpen,
    columnFilters, setColumnFilters, hasColumnFilters,
    hoveredCol, setHoveredCol,
    dismissedAttentionIds, setDismissedAttentionIds,
    groupBy, setGroupBy,
    expandedGroupIds, setExpandedGroupIds, toggleGroup,
    groupStripOpen, setGroupStripOpen,
  } = useLicenseTableState();

  // Local state
  useEffect(() => {
    if (fullViewProp) onSetStatsVisible(false);
  }, [fullViewProp, onSetStatsVisible]);

  useEffect(() => {
    if (selectedId) {
      onSetStatsVisible(false);
    } else if (!fullViewProp) {
      onSetStatsVisible(true);
    }
  }, [selectedId, fullViewProp, onSetStatsVisible]);

  const {
    licenses,
    licensesLoading,
    licensesError,
    loadLicenses,
    apiStats,
    sourcingItems,
    pendingOrders,
    contracts,
    customFieldDefs,
    customFieldValuesMap,
    auxiliaryIssues = [],
    retryAuxiliaryData,
    sourcingTotalsUnavailable = false,
    pendingOrderTotalsUnavailable = false,
  } = useLicensesPageData({ showError, includeContracts: Boolean(selectedId) });

  // Derived data
  const { sorted, stats, enriched, paginatedItems, totalPages, departments, hiddenByStatusCount } = useLicenseData(licenses, {
    search, statusFilters,
    columnFilters,
    currentPage, pageSize, sortCol, sortDir, globalSettings, userSettings, apiStats,
    customFieldDefs, customFieldValuesMap,
  });

  const groupNodes = useMemo(
    () => (groupBy.length > 0 ? groupLicenses(sorted, groupBy, { allLicenses: enriched, fallbackCurrency: displayCurrency }) : null),
    [sorted, groupBy, enriched, displayCurrency],
  );
  const groupRows = useMemo(
    () => (groupNodes ? flattenGroups(groupNodes, expandedGroupIds) : null),
    [groupNodes, expandedGroupIds],
  );
  const exportRows = useMemo(() => (groupNodes ? groupedLines(groupNodes) : sorted), [groupNodes, sorted]);

  const datesFromOptions = useMemo(
    () => [...new Set(licenses.map((l) => l.startDate?.slice(0, 4)).filter(Boolean))].sort().reverse().map((y) => ({ value: y, label: y })),
    [licenses]
  );
  const datesToOptions = useMemo(
    () => [...new Set(licenses.filter((l) => l.endDate).map((l) => l.endDate.slice(0, 4)))].sort().reverse().map((y) => ({ value: y, label: y })),
    [licenses]
  );

  const attentionItems = useMemo(
    () => getLicenseAttentionItems(enriched, dismissedAttentionIds),
    [enriched, dismissedAttentionIds]
  );
  const attentionLayoutVersion = `${attentionItems.length}:${dismissedAttentionIds.size}:${statsVisible}`;

  const handleDismissAttentionItems = useCallback((ids) => {
    setDismissedAttentionIds((previous) => new Set([...previous, ...ids]));
  }, [setDismissedAttentionIds]);

  const activeSourcingCount = useMemo(
    () => sourcingTotalsUnavailable ? null : sourcingItems.filter((s) => s.status !== "converted").length,
    [sourcingItems, sourcingTotalsUnavailable]
  );

  const activePendingCount = useMemo(
    () => pendingOrderTotalsUnavailable ? null : pendingOrders.filter((po) => po.status !== "converted").length,
    [pendingOrders, pendingOrderTotalsUnavailable]
  );

  const {
    handleSaveView,
    handleDeleteView,
    handleSetDefaultView,
    handleLoadView,
    handleHideColumn,
    handleSetVisibleColumn,
    handleSetVisibleColumnGroup,
    handleRevertToDefault,
  } = useUserSettings({
    userSettings, setUserSettings,
    statusFilters, setStatusFilters,
    columnFilters, setColumnFilters,
    sortCol, sortDir, setSortCol, setSortDir,
    groupBy, setGroupBy,
    showError, showSuccess,
  });

  useEffect(() => {
    const defaultView = userSettings.savedViews.find((view) => view.isDefault);
    if (!defaultView) {
      appliedDefaultViewRef.current = null;
      return;
    }
    if (appliedDefaultViewRef.current === defaultView.name) return;

    appliedDefaultViewRef.current = defaultView.name;
    void handleLoadView(defaultView);
  }, [userSettings.savedViews, handleLoadView]);

  useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilters, columnFilters, pageSize, setCurrentPage]);

  useEffect(() => {
    setCurrentPage((page) => Math.min(Math.max(1, page), totalPages));
  }, [totalPages, setCurrentPage]);

  useEffect(() => {
    setSelectedIds(new Set());
    setShowBulkDeleteConfirm(false);
  }, [search, statusFilters, columnFilters, currentPage, pageSize, setSelectedIds, setShowBulkDeleteConfirm]);

  useEffect(() => {
    if (onStatsChange && stats) {
      onStatsChange({
        active: stats.active ?? 0,
        upcoming: stats.upcoming ?? 0,
        pending: activePendingCount,
        expiring: stats.expiring ?? 0,
        expired: stats.expired ?? 0,
        renewed: stats.renewed ?? 0,
        retired: stats.retired ?? 0,
        legacy: stats.legacy ?? 0,
        renewalInProgress: stats.pending ?? 0,
        retirementScheduled: stats.retirementScheduled ?? 0,
      });
    }
  }, [stats, onStatsChange, activePendingCount]);

  const {
    handleLicenseUpdate,
    poDocumentWarning,
    dismissPoDocumentWarning,
    handleLicenseFieldPatch,
    handlePoTotalOverride,
    handleLicenseDelete,
    handleCreateRenewal,
    handleCreateRenewalBundle,
    handleCancelRenewal,
    handleUnlinkExistingSuccessor,
    handleBulkDelete,
  } = useLicenseActions({
    selectedId,
    selectedIds,
    setSelectedId,
    setSelectedIds,
    setShowBulkDeleteConfirm,
    showError,
    showToast,
    onPortfolioStateChange,
    onSourcingCreated,
    onNavigateToSourcing,
  });

  // After an inline edit, open the groups that now contain the edited line.
  const [revealLicenseId, setRevealLicenseId] = useState(null);
  useEffect(() => {
    if (revealLicenseId === null || !groupNodes) return;
    const path = findGroupPathIds(groupNodes, revealLicenseId);
    if (path.length > 0) {
      setExpandedGroupIds((previous) => new Set([...previous, ...path]));
    }
    setRevealLicenseId(null);
  }, [groupNodes, revealLicenseId, setExpandedGroupIds]);

  const handleInlineFieldSave = useCallback(async (id, field, value) => {
    if (groupBy.length > 0) setRevealLicenseId(id);
    return handleLicenseFieldPatch(id, field, value);
  }, [groupBy.length, handleLicenseFieldPatch]);

  // UI handlers
  useEffect(() => {
    const handler = (e) => {
      if (e.key === "Escape" && fullViewProp) {
        onFullView(false);
        onSetStatsVisible(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [fullViewProp, onFullView, onSetStatsVisible]);

  const handleToggleFullView = () => {
    const next = !fullViewProp;
    if (next) {
      onSetStatsVisible(false);
      onFullView(true);
    } else {
      onSetStatsVisible(true);
      onFullView(false);
    }
  };

  const handleToggleInlineEdit = useCallback(() => {
    if (inlineEditEnabled) {
      setInlineEditEnabled(false);
      return;
    }
    // Inline editing closes the detail panel; an unsaved edit there asks first.
    const enable = () => {
      setSelectedId(null);
      setInlineEditEnabled(true);
    };
    if (!interceptLeave?.(enable)) enable();
  }, [inlineEditEnabled, interceptLeave, setSelectedId]);

  // Derived column order
  // Custom field columns - dynamic, derived from admin-defined definitions
  const customFieldColDefs = makeCustomFieldColumnDefs(customFieldDefs);

  const allColumnDefs = [...COLUMN_DEFS, ...customFieldColDefs];
  const activeColumns = orderColumnDefs(allColumnDefs, userSettings.columnOrder);
  const visList = mergeVisibleColumns(userSettings.visibleInList);

  // DetailPanel
  const selectedLicense = licenses.find((l) => l.id === selectedId);
  const trackedLicenseCount = Math.max(0, licenses.length - (stats.legacy ?? 0));

  useEffect(() => {
    closeDocumentPreview();
  }, [selectedId, closeDocumentPreview]);

  return (
    <>
      <div className="page-header">
        <h2>License Overview</h2>
        <p>{formatNumber(trackedLicenseCount, userSettings)} licenses tracked{visList.totalPoPrice && stats.costByCurrency ? ` · ${formatCostByCurrency(stats.costByCurrency, userSettings.numberFormatLocale ?? "en-US")} active recurring cost${stats.excludedFromTotals > 0 ? ` (${stats.excludedFromTotals} excluded)` : ""}${stats.poOverridesNotInAnnual > 0 ? ` · ${manualPoTotalNote(stats.poOverridesNotInAnnual)}` : ""}` : ""}{hasColumnFilters ? " · column filters active" : ""}</p>
      </div>
      <div className={`page-content ${selectedLicense ? "lp-page-open" : ""}`}>
        {licensesLoading && (
          <div className="lp-loading">
            <div className="spinner" style={{ margin: 0, width: 18, height: 18 }} />
            Loading licenses...
          </div>
        )}
        {licensesError && (
          <div className="lp-error">
            <Icon name="alert" size={16} color="var(--red-text)" />
            <span>{licensesError}</span>
            <button className="lp-error-retry" onClick={loadLicenses}>Retry</button>
          </div>
        )}
        {auxiliaryIssues.length > 0 && (
          <div className="lp-partial-warning" role="status">
            <Icon name="alert" size={16} color="var(--orange-text)" />
            <span>
              Some supporting data could not be refreshed. Last available values are shown where possible: {auxiliaryIssues.map((issue) => issue.label).join(", ")}.
            </span>
            <button className="lp-partial-retry" onClick={retryAuxiliaryData}>Retry</button>
          </div>
        )}

        {statsVisible && !archiveMode && (
          <div className="ps-sticky-wrap">
          <PipelineStrip
            stats={{
              sourcing: activeSourcingCount,
              pending: activePendingCount,
              active: stats.active,
              upcoming: stats.upcoming,
              expiring: stats.expiring,
              expired: stats.expired,
              renewed: stats.renewed,
            }}
            breakdowns={{ expiring: stats.expiringBreakdown, expired: stats.expiredBreakdown }}
            onStageClick={(key) => {
              if (key === 'sourcing') {
                onNavigateToSourcing(null);
              } else if (key === 'pending') {
                onNavigateToPendingOrder(null);
              } else {
                const a = statusFilters.length === 1 && statusFilters[0] === key;
                setStatusFilters(a ? DEFAULT_STATUS_FILTERS : [key]);
                setCurrentPage(1);
              }
            }}
            activeFilters={statusFilters}
          />
          </div>
        )}
        {!archiveMode && (
        <LicenseAttentionPanel
          attentionItems={attentionItems}
          setSelectedId={setSelectedId}
          onDismissAll={handleDismissAttentionItems}
        />
        )}

        <div className="lp-split">
          {documentPreview ? (
            <DocumentPreviewPane
              preview={documentPreview}
              onClose={closeDocumentPreview}
              onDownload={downloadPreviewDocument}
            />
          ) : (
            <div className="tbl-wrap lp-sticky-panel">
              <LicenseToolbar
                search={search}
                setSearch={setSearch}
                setCurrentPage={setCurrentPage}
                filterRowOpen={filterRowOpen}
                setFilterRowOpen={setFilterRowOpen}
                hasColumnFilters={hasColumnFilters}
                setColumnFilters={setColumnFilters}
                statsVisible={statsVisible}
                onSetStatsVisible={onSetStatsVisible}
                fullViewProp={fullViewProp}
                handleToggleFullView={handleToggleFullView}
                loadLicenses={loadLicenses}
                selectedIds={selectedIds}
                setShowBulkDeleteConfirm={setShowBulkDeleteConfirm}
                userSettings={userSettings}
                handleSaveView={handleSaveView}
                handleDeleteView={handleDeleteView}
                handleSetDefaultView={handleSetDefaultView}
                handleLoadView={handleLoadView}
                handleRevertToDefault={handleRevertToDefault}
                handleSetVisibleColumn={handleSetVisibleColumn}
                handleSetVisibleColumnGroup={handleSetVisibleColumnGroup}
                activeColumns={activeColumns}
                visList={visList}
                filtered={exportRows}
                groupStripOpen={groupStripOpen}
                onToggleGroupStrip={() => setGroupStripOpen((open) => !open)}
                grouped={groupBy.length > 0}
                displayCurrency={displayCurrency}
                licenses={licenses}
                customFieldValuesMap={customFieldValuesMap}
                showError={showError}
                inlineEditEnabled={inlineEditEnabled}
                onToggleInlineEdit={handleToggleInlineEdit}
                canInlineEdit={user?.role === "admin" || user?.role === "editor"}
              />
              <LicenseStatusFilter
                statusFilters={statusFilters}
                setStatusFilters={setStatusFilters}
                setCurrentPage={setCurrentPage}
                hiddenByStatusCount={hiddenByStatusCount}
              />
              {(groupStripOpen || groupBy.length > 0) && (
                <LicenseGroupStrip
                  groupBy={groupBy}
                  onChange={setGroupBy}
                  onExpandAll={() => setExpandedGroupIds(new Set(allGroupIds(groupNodes ?? [])))}
                  onCollapseAll={() => setExpandedGroupIds(new Set())}
                />
              )}
            <LicenseTable
              filtered={sorted}
              loading={licensesLoading}
              hiddenByStatusCount={hiddenByStatusCount}
              onShowAllStatuses={() => { setStatusFilters([]); setCurrentPage(1); }}
              sorted={sorted}
              paginatedItems={paginatedItems}
              licenses={enriched}
              departments={departments}
              datesFromOptions={datesFromOptions}
              datesToOptions={datesToOptions}
              customFieldValuesMap={customFieldValuesMap}
              activeColumns={activeColumns}
              visList={visList}
              displayCurrency={displayCurrency}
              userSettings={userSettings}
              setUserSettings={setUserSettings}
              handleHideColumn={handleHideColumn}
              sortCol={sortCol}
              sortDir={sortDir}
              handleSortCol={handleSortCol}
              selectedIds={selectedIds}
              setSelectedIds={setSelectedIds}
              filterRowOpen={filterRowOpen}
              columnFilters={columnFilters}
              setColumnFilters={setColumnFilters}
              hasColumnFilters={hasColumnFilters}
              currentPage={currentPage}
              setCurrentPage={setCurrentPage}
              pageSize={pageSize}
              setPageSize={setPageSize}
              totalPages={totalPages}
              hoveredCol={hoveredCol}
              setHoveredCol={setHoveredCol}
              selectedId={selectedId}
              setSelectedId={setSelectedId}
              inlineEditEnabled={inlineEditEnabled}
              onInlineFieldSave={handleInlineFieldSave}
              layoutVersion={attentionLayoutVersion}
              groupRows={groupRows}
              groupCount={groupNodes?.length ?? 0}
              expandedGroupIds={expandedGroupIds}
              onToggleGroup={toggleGroup}
              showGroupableColumns={groupStripOpen || groupBy.length > 0}
            />
            </div>
          )}

          {selectedLicense && (
            <DetailPanel
              license={selectedLicense}
              userSettings={userSettings}
              globalSettings={globalSettings}
              user={user}
              allLicenses={licenses}
              sourcingItems={sourcingItems}
              pendingOrders={pendingOrders}
              contracts={contracts}
              onNavigateToSourcing={onNavigateToSourcing}
              onNavigateToPendingOrder={onNavigateToPendingOrder}
              onNavigateToContract={onNavigateToContract}
              onCreateContract={onCreateContract}
              onClose={() => setSelectedId(null)}
              onUpdate={handleLicenseUpdate}
              onPoTotalOverride={handlePoTotalOverride}
              onDelete={handleLicenseDelete}
              onCreateRenewal={handleCreateRenewal}
              onCreateRenewalBundle={handleCreateRenewalBundle}
              onCancelRenewal={handleCancelRenewal}
              onUnlinkExistingSuccessor={handleUnlinkExistingSuccessor}
              onNavigate={(id) => setSelectedId(id)}
              onPreviewDocument={openDocumentPreview}
              onRegisterLeaveGuard={onRegisterLeaveGuard}
            />
          )}
        </div>
      </div>
      <LicenseBulkActions
        showBulkDeleteConfirm={showBulkDeleteConfirm}
        setShowBulkDeleteConfirm={setShowBulkDeleteConfirm}
        selectedIds={selectedIds}
        licenses={licenses}
        handleBulkDelete={handleBulkDelete}
      />
      <PoDocumentWarning warning={poDocumentWarning} onClose={dismissPoDocumentWarning} />
    </>
  );
}
