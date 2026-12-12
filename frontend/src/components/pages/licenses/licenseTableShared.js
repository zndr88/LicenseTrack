import { daysBetween, todayStr } from "../../../utils/helpers.js";

export const VIRTUAL_THRESHOLD = 500;

export const NON_FILTERABLE_COLUMNS = ["select", "docs", "expiration", "status", "complete", "totalPoPrice", "calcTotal"];

export function isColumnFilterable(col) {
  return Boolean(col) && !NON_FILTERABLE_COLUMNS.includes(col.key);
}

export function hasUpcomingReplacement(license, successor) {
  return license.expiration.status === "expiring"
    && license.renewedToId != null
    && successor?.id === license.renewedToId
    && successor.expiration?.status === "upcoming";
}

export function getUpcomingReplacementState(license, successor, today = todayStr()) {
  if (!hasUpcomingReplacement(license, successor) || !successor.startDate) return null;

  const daysUntilStart = Math.max(0, daysBetween(today, successor.startDate));
  const gapDays = license.endDate
    ? Math.max(0, daysBetween(license.endDate, successor.startDate) - 1)
    : 0;

  return {
    daysUntilStart,
    hasCoverageGap: gapDays > 0,
    gapDays,
    label: daysUntilStart === 0 ? "Renews today" : `Renews in ${daysUntilStart} days`,
  };
}

export function rowStyle(license, upcomingReplacement = false, archiveMode = false) {
  if (license.expiration.status === "retired") return { opacity: 0.5 };
  if (license.expiration.status === "legacy") return { opacity: 0.55 };
  if (license.expiration.status === "renewed") return { opacity: 0.45, background: "var(--steel-dim)" };
  if (upcomingReplacement) return { background: "var(--orange-dim)", borderLeft: "3px solid var(--steel)" };
  if (license.retirementScheduled && (license.expiration.status === "active" || license.expiration.status === "expiring")) {
    return { background: "var(--bg-2)", borderLeft: "3px solid var(--text-3)" };
  }
  if (license.lifecycleStatus === "pending_renewal") {
    const borderColor = license.expiration.status === "expired"
      ? "var(--red)"
      : license.expiration.status === "expiring"
        ? "var(--orange)"
        : "var(--purple)";
    return { background: "var(--purple-dim)", borderLeft: `3px solid ${borderColor}` };
  }
  if (license.expiration.status === "upcoming") return { background: "var(--steel-dim)", borderLeft: "3px solid var(--steel)" };
  if (license.expiration.status === "expiring") return { background: "var(--orange-dim)", borderLeft: "3px solid var(--orange)" };
  // Archive mode: Expired is a fact, not a warning, so no red.
  if (license.expiration.status === "expired") {
    return archiveMode
      ? { borderLeft: "3px solid var(--text-3)" }
      : { background: "var(--red-dim)", borderLeft: "3px solid var(--red)" };
  }
  return undefined;
}

export function getVisibleColumns(activeColumns, visList) {
  return activeColumns.filter((col) => {
    if (col.exportOnly) return false;
    if (col.always) return true;
    if ((col.settingsKey && visList[col.settingsKey] === false)
      || ((col.key === "startDate" || col.key === "endDate") && visList.dates === false)) {
      return false;
    }
    return visList[col.key];
  });
}

// Wording shared by the status chip bar and the empty table state.
export function hiddenMatchesText(count) {
  return `${count} ${count === 1 ? "match" : "matches"} hidden by the status filter`;
}
