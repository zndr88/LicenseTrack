/**
 * Optional "Metric description" shown below a License Metric selector when the
 * metric is Other / Unknown. Value-based, like LicenseTypeOptInFields.
 */
export default function MetricDescriptionField({ idPrefix, licenseMetric, value, onChange }) {
  if (licenseMetric !== "other") return null;
  return (
    <div className="fg">
      <label htmlFor={`${idPrefix}-metric-description`}>Metric Description</label>
      <input
        id={`${idPrefix}-metric-description`}
        className="fi"
        maxLength={255}
        placeholder="e.g. Per named mailbox"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
