import { LICENSE_TYPES, NON_EXPIRING_LICENSE_TYPES, RENEWAL_OPT_IN_LICENSE_TYPES } from "../constants/licenseData.js";

/**
 * A license type that never carries a fixed end date (perpetual/oem/freeware).
 * The backend enforces `end_date IS NULL` for these, so the UI suppresses the
 * end-date input rather than offering a separate toggle. Service and Other may
 * carry an end date.
 */
export function isNonExpiringLicenseType(licenseType) {
  return NON_EXPIRING_LICENSE_TYPES.includes(licenseType);
}

/** Clear the end date when the license type is non-expiring; otherwise return as-is. */
export function suppressEndDateForType(data) {
  if (!isNonExpiringLicenseType(data.licenseType)) return data;
  return { ...data, endDate: "" };
}

/** Service/Other offer a "Renewable?" opt-in; every other type renews by type. */
export function isRenewalOptInLicenseType(licenseType) {
  return RENEWAL_OPT_IN_LICENSE_TYPES.includes(licenseType);
}

/** Mirrors backend is_renewable_license: Service/Other renew only when marked renewable. */
export function isRenewableLicense(license) {
  if (isRenewalOptInLicenseType(license?.licenseType)) return license?.isRenewable === true;
  return true;
}

/** Mirrors backend type_description_missing: an Other purchase needs a short description. */
export function typeDescriptionMissing(licenseType, typeDescription) {
  return licenseType === "other" && String(typeDescription ?? "").trim() === "";
}

export const TYPE_DESCRIPTION_REQUIRED_MESSAGE = "Describe what this Other purchase is.";

/** "Yes"/"No" for Service/Other, "" for types where renewability is fixed by type. */
export function renewableLabel(license) {
  if (!isRenewalOptInLicenseType(license?.licenseType)) return "";
  return license?.isRenewable === true ? "Yes" : "No";
}

/** Payload values for the Service/Other opt-in fields, cleared for types that do not use them. */
export function typeOptInPayload(data) {
  const description = String(data?.typeDescription ?? "").trim();
  return {
    isRenewable: isRenewalOptInLicenseType(data?.licenseType) ? Boolean(data?.isRenewable) : null,
    typeDescription: data?.licenseType === "other" && description ? description : null,
  };
}

/** The metric description travels only with the Other metric; blank means none. */
export function metricDescriptionPayload(data) {
  const description = String(data?.metricDescription ?? "").trim();
  return { metricDescription: data?.licenseMetric === "other" && description ? description : null };
}

/** "Other / Unknown: <description>" for Other with a description, else the metric label. */
export function licenseMetricLabel(metrics, licenseMetric, metricDescription) {
  if (!licenseMetric) return null;
  const label = metrics.find((metric) => metric.value === licenseMetric)?.label || licenseMetric;
  return licenseMetric === "other" && metricDescription ? `${label}: ${metricDescription}` : label;
}

/** Registry/detail badge for included support on perpetual/OEM/freeware records. */
export function supportStatusBadge(license) {
  const days = license?.supportDaysRemaining;
  if (license?.supportStatus === "expired") {
    return { type: "red", label: "Maintenance expired" };
  }
  if (license?.supportStatus === "expiring") {
    return { type: "orange", label: days === 0 ? "Maintenance ends today" : `Maintenance ends in ${days}d` };
  }
  return null;
}

/** True when included support needs attention (expiring or expired). */
export function isSupportDue(license) {
  return ["expiring", "expired"].includes(license?.supportStatus);
}

const NEVER_PLANNED_TERM_TYPES = ["freeware", "perpetual"];

/** Mirrors the backend planned-successor rule: which lines can take part in a term chain. */
export function supportsPlannedTerms(item) {
  const licenseType = item?.licenseType;
  if (!licenseType || NEVER_PLANNED_TERM_TYPES.includes(licenseType)) return false;
  return isRenewableLicense(item);
}

/** Maintenance terms only follow maintenance terms, and other types never follow maintenance. */
export function canFollowInTermChain(predecessor, successor) {
  return (predecessor?.licenseType === "maintenance") === (successor?.licenseType === "maintenance");
}

export const INLINE_LICENSE_TYPE_HINT = "To change a license into Maintenance or Other, use Edit: Maintenance needs the license it covers, Other needs a type description.";

// Types that need a second value the single-field edit cannot take.
const FULL_EDIT_ONLY_TYPES = ["maintenance", "other"];

/**
 * License Type choices for the single-field (inline) edit. Changing to
 * Maintenance needs a parent license and changing to Other needs a type
 * description, so only the full edit form offers them. The current type
 * always stays in the list.
 */
export function inlineLicenseTypeOptions(currentType) {
  return LICENSE_TYPES.filter(
    (option) => option.value === currentType || !FULL_EDIT_ONLY_TYPES.includes(option.value),
  );
}
