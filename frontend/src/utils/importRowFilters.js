// Which preview rows belong to each summary label. The labels' counts and the
// row filter both come from here, so a count always matches what its filter shows.

export function isMaintenanceParentError(error) {
  return error.includes("parent_license_ref") || error.toLowerCase().includes("maintenance parent");
}

export function rowNeedsMaintenanceParent(row) {
  if (row.licenseType !== "maintenance" || row.importStatus !== "error") return false;
  return (row.validationErrors || []).some(isMaintenanceParentError);
}

export function rowHasOnlyMaintenanceParentError(row) {
  if (!rowNeedsMaintenanceParent(row)) return false;
  return (row.validationErrors || []).every(isMaintenanceParentError);
}

const parentChosen = (row, overrides) => Boolean(overrides[row.rowNumber]?.action);

export const IMPORT_ROW_FILTERS = {
  active: (row) => row.importStatus === "active",
  legacy: (row) => row.importStatus === "legacy_exempt" || row.importStatus === "legacy_incomplete",
  // Errors are rows the preview cannot fix; a missing maintenance parent is "Action required".
  error: (row) => row.importStatus === "error" && !rowHasOnlyMaintenanceParentError(row),
  action: (row, { rowOverrides }) => rowHasOnlyMaintenanceParentError(row) && !parentChosen(row, rowOverrides),
  skippedValues: (row) => (row.skippedValues?.length ?? 0) > 0,
  duplicates: (row) => (row.duplicateWarnings?.length ?? 0) > 0,
  skipped: (row, { skippedRows }) => skippedRows.has(row.rowNumber),
  legacyUnlinked: (row, { rowOverrides, skippedRows }) => !skippedRows.has(row.rowNumber)
    && rowOverrides[row.rowNumber]?.action === "import_legacy_unlinked",
};

export function filterImportRows(rows, filterKey, state) {
  const matches = IMPORT_ROW_FILTERS[filterKey];
  return matches ? rows.filter((row) => matches(row, state)) : rows;
}

export function countImportRows(rows, filterKey, state) {
  return filterImportRows(rows, filterKey, state).length;
}
