import { useRef, useEffect, useMemo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import Icon from "../../ui/Icon.jsx";
import LicenseGroupRow from "./LicenseGroupRow.jsx";
import LicenseTableFooter from "./LicenseTableFooter.jsx";
import LicenseTableHeader from "./LicenseTableHeader.jsx";
import LicenseTableRowCells from "./LicenseTableRowCells.jsx";
import { hiddenMatchesText, getUpcomingReplacementState, getVisibleColumns, rowStyle, VIRTUAL_THRESHOLD } from "./licenseTableShared.js";
import { useArchiveMode } from "../../../hooks/useArchiveMode.js";

export default function LicenseTable({
  filtered,
  loading = false,
  hiddenByStatusCount = 0,
  onShowAllStatuses,
  sorted,
  paginatedItems,
  licenses,
  departments,
  datesFromOptions,
  datesToOptions,
  customFieldValuesMap,
  activeColumns,
  visList,
  displayCurrency,
  userSettings,
  setUserSettings,
  handleHideColumn,
  sortCol,
  sortDir,
  handleSortCol,
  selectedIds,
  setSelectedIds,
  filterRowOpen,
  columnFilters,
  setColumnFilters,
  hasColumnFilters,
  currentPage,
  setCurrentPage,
  pageSize,
  setPageSize,
  totalPages,
  hoveredCol,
  setHoveredCol,
  selectedId,
  setSelectedId,
  inlineEditEnabled,
  onInlineFieldSave,
  layoutVersion,
  groupRows = null,
  groupCount = 0,
  expandedGroupIds = new Set(),
  onToggleGroup,
  showGroupableColumns = false,
}) {
  const archiveMode = useArchiveMode();
  const tblWrapRef = useRef(null);
  const selectAllRef = useRef(null);
  const dragHappenedRef = useRef(false);

  const grouped = Array.isArray(groupRows);
  const useVirtual = grouped || filtered.length > VIRTUAL_THRESHOLD;
  const displayRows = useVirtual ? sorted : paginatedItems;
  const allDisplayedSelected = displayRows.length > 0 && displayRows.every((license) => selectedIds.has(license.id));
  const someDisplayedSelected = displayRows.some((license) => selectedIds.has(license.id));
  const visibleColumns = getVisibleColumns(activeColumns, visList);
  const licensesById = useMemo(() => new Map(licenses.map((license) => [license.id, license])), [licenses]);

  const rowVirtualizer = useVirtualizer({
    count: grouped ? groupRows.length : filtered.length,
    getScrollElement: () => tblWrapRef.current,
    estimateSize: () => 40,
    overscan: 10,
  });

  // The table body scrolls inside the pinned panel (see .lp-sticky-panel), so
  // the sticky column-title row stays visible. Measure that row's height so the
  // optional filter row pins directly beneath it, surviving font/zoom changes.
  useEffect(() => {
    const measure = () => {
      if (!tblWrapRef.current) return;
      const titleRow = tblWrapRef.current.querySelector("thead tr:first-child");
      if (titleRow) {
        tblWrapRef.current.style.setProperty("--lp-head-row-h", `${titleRow.offsetHeight}px`);
      }
    };
    const frame = window.requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
    };
  }, [filterRowOpen, filtered.length, layoutVersion, useVirtual, grouped]);

  useEffect(() => {
    if (useVirtual && tblWrapRef.current) {
      tblWrapRef.current.scrollTop = 0;
    }
  }, [filtered.length, useVirtual, grouped]);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someDisplayedSelected && !allDisplayedSelected;
    }
  }, [someDisplayedSelected, allDisplayedSelected]);

  const renderRow = (license) => {
    const upcomingReplacement = getUpcomingReplacementState(license, licensesById.get(license.renewedToId));
    return (
      <tr
        key={license.id}
        tabIndex={0}
        onClick={() => {
          if (!inlineEditEnabled) setSelectedId(license.id);
        }}
        onKeyDown={(e) => {
          if (!inlineEditEnabled && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setSelectedId(license.id);
          }
        }}
        aria-selected={selectedId === license.id}
        title={upcomingReplacement?.hasCoverageGap
          ? `${upcomingReplacement.gapDays}-day coverage gap before renewal`
          : upcomingReplacement?.label}
        className={inlineEditEnabled ? "lp-row-inline-edit" : undefined}
        style={{
          ...rowStyle(license, upcomingReplacement, archiveMode),
          ...(selectedId === license.id ? {
            outline: "2px solid var(--accent)",
            outlineOffset: -2,
            position: "relative",
            zIndex: 1,
          } : {}),
        }}
      >
        <LicenseTableRowCells
          license={license}
          upcomingReplacement={upcomingReplacement}
          visibleColumns={visibleColumns}
          selectedIds={selectedIds}
          setSelectedIds={setSelectedIds}
          licenses={licenses}
          customFieldValuesMap={customFieldValuesMap}
          displayCurrency={displayCurrency}
          userSettings={userSettings}
          inlineEditEnabled={inlineEditEnabled}
          onInlineFieldSave={onInlineFieldSave}
        />
      </tr>
    );
  };

  return (
    <>
      <div
        className="lp-tbl-wrap"
        ref={tblWrapRef}
      >
        <table className="license-table" style={{ tableLayout: "fixed" }}>
          <LicenseTableHeader
            visibleColumns={visibleColumns}
            selectAllRef={selectAllRef}
            allDisplayedSelected={allDisplayedSelected}
            displayRows={displayRows}
            selectionLabel={useVirtual ? "Select all filtered licenses" : "Select all licenses on this page"}
            setSelectedIds={setSelectedIds}
            dragHappenedRef={dragHappenedRef}
            setUserSettings={setUserSettings}
            setHoveredCol={setHoveredCol}
            hoveredCol={hoveredCol}
            handleSortCol={handleSortCol}
            sortCol={sortCol}
            sortDir={sortDir}
            handleHideColumn={handleHideColumn}
            filterRowOpen={filterRowOpen}
            columnFilters={columnFilters}
            setColumnFilters={setColumnFilters}
            departments={departments}
            datesFromOptions={datesFromOptions}
            datesToOptions={datesToOptions}
            showGroupableColumns={showGroupableColumns}
          />
          <tbody>
            {filtered.length === 0 ? (loading ? null : (
              <tr>
                <td colSpan={visibleColumns.length}>
                  <div className="empty">
                    <Icon name="file" size={32} color="var(--text-3)" />
                    <h3>No licenses found</h3>
                    {hiddenByStatusCount > 0 ? (
                      <p>
                        {hiddenMatchesText(hiddenByStatusCount)}.{" "}
                        <button type="button" className="lp-hidden-matches-show" onClick={onShowAllStatuses}>
                          Show all
                        </button>
                      </p>
                    ) : (
                      <p>Adjust search/filters or add a license.</p>
                    )}
                  </div>
                </td>
              </tr>
            )) : useVirtual ? (() => {
              const virtualItems = rowVirtualizer.getVirtualItems();
              const paddingTop = virtualItems.length > 0 ? virtualItems[0].start : 0;
              const paddingBottom = virtualItems.length > 0
                ? rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end
                : 0;
              return (
                <>
                  {paddingTop > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={visibleColumns.length} style={{ height: paddingTop, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {virtualItems.map((virtualRow) => {
                    if (!grouped) return renderRow(sorted[virtualRow.index]);
                    const row = groupRows[virtualRow.index];
                    if (row.type === "line") return renderRow(row.license);
                    return (
                      <LicenseGroupRow
                        key={`group:${row.node.id}`}
                        node={row.node}
                        colSpan={visibleColumns.length}
                        expanded={expandedGroupIds.has(row.node.id)}
                        onToggle={onToggleGroup}
                        locale={userSettings?.numberFormatLocale ?? "en-US"}
                        userSettings={userSettings}
                      />
                    );
                  })}
                  {paddingBottom > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={visibleColumns.length} style={{ height: paddingBottom, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </>
              );
            })() : (
              displayRows.map(renderRow)
            )}
          </tbody>
        </table>
      </div>
      <LicenseTableFooter
        useVirtual={useVirtual}
        grouped={grouped}
        groupCount={groupCount}
        filtered={filtered}
        hasColumnFilters={hasColumnFilters}
        currentPage={currentPage}
        pageSize={pageSize}
        setPageSize={setPageSize}
        setCurrentPage={setCurrentPage}
        totalPages={totalPages}
        userSettings={userSettings}
      />
    </>
  );
}
