import { useState } from "react";
import { updateGlobalSettings } from "../../../api/settings.js";
import { normalizeGlobalSettings } from "../../../utils/settingsNormalizer.js";
import { SectionHeader, SectionSaveButton } from "../SectionShared.jsx";
import { CURRENCIES } from "../../../constants/licenseData.js";
import NumberInput, { isValidNumberValue } from "../../ui/NumberInput.jsx";
import FieldLabel from "../../ui/FieldLabel.jsx";
import { ArchiveModeInactiveNotice } from "./ArchiveModeSection.jsx";
import { useArchiveMode } from "../../../hooks/useArchiveMode.js";

export default function RenewalsSection({ isOpen, isDirty, onToggle, markDirty, clearDirty, globalSettings, setGlobalSettings, userSettings, onError, onToast, navGuard }) {
  const archiveMode = useArchiveMode();
  const [saving, setSaving] = useState(false);
  const [showOtherCurrencies, setShowOtherCurrencies] = useState(false);
  // Keep the admin's display currency and every currency with a saved or
  // entered threshold visible; the rest sit behind "Show other currencies".
  const [pinnedCurrencies] = useState(() => new Set([
    userSettings?.displayCurrency || "EUR",
    ...Object.entries(globalSettings.highValueThresholds ?? {})
      .filter(([, value]) => String(value ?? "").trim() !== "")
      .map(([currency]) => currency),
  ]));
  const isPrimaryCurrency = (currency) => pinnedCurrencies.has(currency)
    || String(globalSettings.highValueThresholds?.[currency] ?? "").trim() !== "";
  const primaryCurrencies = CURRENCIES.filter(isPrimaryCurrency);
  const otherCurrencies = CURRENCIES.filter((currency) => !isPrimaryCurrency(currency));
  const renderThresholdInput = (currency) => (
    <div className="fg" key={currency}>
      <label htmlFor={`settings-high-value-threshold-${currency}`}>{currency}</label>
      <NumberInput
        id={`settings-high-value-threshold-${currency}`}
        placeholder="Not flagged"
        settings={userSettings}
        value={globalSettings.highValueThresholds?.[currency] ?? ""}
        onChange={(value) => {
          setGlobalSettings(s => ({ ...s, highValueThresholds: { ...(s.highValueThresholds ?? {}), [currency]: value } }));
          markDirty("renewals");
        }}
      />
    </div>
  );

  const handleSave = async () => {
    const thresholds = globalSettings.highValueThresholds ?? {};
    const payloadThresholds = {};
    for (const currency of CURRENCIES) {
      const raw = String(thresholds[currency] ?? "").trim();
      if (!raw) {
        payloadThresholds[currency] = "";
        continue;
      }
      if (!isValidNumberValue(raw) || Number(raw) < 0) {
        onError(`High-value threshold for ${currency} must be a non-negative number.`);
        return;
      }
      payloadThresholds[currency] = raw;
    }
    const actionDays = Number(globalSettings.renewalActionDays ?? globalSettings.notificationDays ?? 30);
    if (!Number.isInteger(actionDays) || actionDays < 0 || actionDays > 365) {
      onError("Renewal action days must be a whole number from 0 to 365.");
      return;
    }
    setSaving(true);
    const { data, error } = await updateGlobalSettings({
      high_value_thresholds: payloadThresholds,
      fiscal_year_start_month: globalSettings.fiscalYearStartMonth ?? 1,
      renewal_action_days: actionDays,
    });
    setSaving(false);
    if (error) { onError(error); return; }
    setGlobalSettings(s => normalizeGlobalSettings(data, s));
    navGuard?.sectionSaved?.({ global: normalizeGlobalSettings(data, globalSettings) });
    clearDirty("renewals");
    onToast("Settings saved.", "info");
  };

  return (
    <div className="setsec">
      <SectionHeader sectionKey="renewals" icon="refresh" title="Renewals" description="Renewal workbench configuration (global)" iconColor="var(--purple)" isOpen={isOpen} isDirty={isDirty} onToggle={onToggle} />
      <div className={`setsec-body${isOpen ? " open" : ""}`}>
        <div className="setsec-inner">
          {archiveMode && <ArchiveModeInactiveNotice what="These renewal settings" />}
          <div className="set-section-stack">
            <div className="fr">
              <div className="fg">
                <FieldLabel htmlFor="settings-renewal-action-days" info="Controls when procurement initiation and existing-successor linking become available. Expiration badges and notifications are unchanged.">Allow renewal actions X days before expiry</FieldLabel>
                <input
                  id="settings-renewal-action-days"
                  className="fi"
                  type="number"
                  min="0"
                  max="365"
                  step="1"
                  value={globalSettings.renewalActionDays ?? globalSettings.notificationDays ?? 30}
                  onChange={(e) => {
                    setGlobalSettings(s => ({ ...s, renewalActionDays: e.target.value }));
                    markDirty("renewals");
                  }}
                />
              </div>
            </div>
            <div className="fg">
              <FieldLabel as="span" info="Licenses with an estimated annual value at or above the threshold for their own currency are flagged as high-value in the Renewal Workbench. No currency conversion is applied; leave a currency blank to never flag it.">High-Value Thresholds</FieldLabel>
              <div className="set-currency-thresholds">
                {primaryCurrencies.map(renderThresholdInput)}
                {showOtherCurrencies && otherCurrencies.map(renderThresholdInput)}
              </div>
              {otherCurrencies.length > 0 && (
                <button
                  type="button"
                  className="btn btn-g btn-sm set-currency-toggle"
                  aria-expanded={showOtherCurrencies}
                  onClick={() => setShowOtherCurrencies((open) => !open)}
                >
                  {showOtherCurrencies ? "Hide other currencies" : `Show other currencies (${otherCurrencies.length})`}
                </button>
              )}
            </div>
            <div className="fr set-form-row-spaced">
              <div className="fg">
                <FieldLabel htmlFor="settings-fiscal-year-start-month" info="Quarter labels in the renewal calendar align to this month. January = calendar quarters.">Fiscal Year Start Month</FieldLabel>
                <select
                  id="settings-fiscal-year-start-month"
                  className="fi"
                  value={globalSettings.fiscalYearStartMonth ?? 1}
                  onChange={(e) => {
                    setGlobalSettings(s => ({ ...s, fiscalYearStartMonth: Number(e.target.value) }));
                    markDirty("renewals");
                  }}
                >
                  {["January","February","March","April","May","June","July","August","September","October","November","December"].map((name, idx) => (
                    <option key={idx + 1} value={idx + 1}>{name}</option>
                  ))}
                </select>
              </div>
            </div>
            <SectionSaveButton sectionKey="renewals" isDirty={isDirty} isSaving={saving} onSave={handleSave} />
          </div>
        </div>
      </div>
    </div>
  );
}
