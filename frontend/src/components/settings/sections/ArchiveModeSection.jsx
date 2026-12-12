import { useEffect, useState } from "react";
import { updateGlobalSettings } from "../../../api/settings.js";
import { normalizeGlobalSettings } from "../../../utils/settingsNormalizer.js";
import { SectionHeader, SectionSaveButton } from "../SectionShared.jsx";
import ConfirmDialog from "../../ui/ConfirmDialog.jsx";
import Toggle from "../../ui/Toggle.jsx";
import Icon from "../../ui/Icon.jsx";

export const ARCHIVE_MODE_OFF_WARNING =
  "Alerts start again, and LicenseTrack may send a large batch of emails for everything that is now due.";

export default function ArchiveModeSection({ isOpen, isDirty, onToggle, markDirty, clearDirty, globalSettings, setGlobalSettings, onError, onToast, navGuard }) {
  const [saving, setSaving] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  // The choice stays in this section until it is saved: the shared setting
  // changes what every page shows.
  const saved = globalSettings.archiveMode === true;
  const [draft, setDraft] = useState(saved);
  useEffect(() => {
    if (!isDirty) setDraft(saved);
  }, [saved, isDirty]);

  const save = async () => {
    setConfirmOff(false);
    setSaving(true);
    const { data, error } = await updateGlobalSettings({ archive_mode: draft });
    setSaving(false);
    if (error) { onError(error); return; }
    setGlobalSettings((s) => normalizeGlobalSettings(data, s));
    navGuard?.sectionSaved?.({ global: normalizeGlobalSettings(data, globalSettings) });
    clearDirty("archiveMode");
    onToast(draft ? "Archive mode is on." : "Archive mode is off.", "info");
  };

  const handleSave = () => {
    if (saved && !draft) setConfirmOff(true);
    else save();
  };

  return (
    <>
      <div className="setsec">
        <SectionHeader sectionKey="archiveMode" icon="archive" title="Archive Mode" description="Record finished purchases only (global)" iconColor="var(--text-2)" isOpen={isOpen} isDirty={isDirty} onToggle={onToggle} />
        <div className={`setsec-body${isOpen ? " open" : ""}`}>
          <div className="setsec-inner">
            <div className="set-section-stack">
              <div className="dp-toggle-row">
                <div className="dp-toggle-inner">
                  <div>
                    <div className="dp-toggle-title">Archive mode</div>
                    <div className="dp-toggle-desc">
                      LicenseTrack keeps your licenses, documents, contracts and reports, but sends no
                      alerts and hides Sourcing, Pending Orders and Renewals. No license shows as
                      Expiring: it is Active until its end date and Expired after it. Turning it off
                      brings everything back. Open sourcing requests, pending orders and renewals must
                      be finished or cancelled first.
                    </div>
                  </div>
                </div>
                <Toggle
                  value={draft}
                  ariaLabel="Archive mode"
                  onChange={(value) => {
                    setDraft(value);
                    if (value === saved) clearDirty("archiveMode");
                    else markDirty("archiveMode");
                  }}
                />
              </div>
              <SectionSaveButton sectionKey="archiveMode" isDirty={isDirty} isSaving={saving} onSave={handleSave} />
            </div>
          </div>
        </div>
      </div>
      {confirmOff && (
        <ConfirmDialog
          title="Turn off archive mode?"
          message={ARCHIVE_MODE_OFF_WARNING}
          confirmLabel="Turn off"
          onConfirm={save}
          onCancel={() => setConfirmOff(false)}
        />
      )}
    </>
  );
}

/** Shown in alert and renewal settings: they are kept but have no effect in archive mode. */
export function ArchiveModeInactiveNotice({ what }) {
  return (
    <div className="set-warning-box">
      <Icon name="info" size={14} color="var(--text-3)" className="set-warning-icon" />
      <span className="set-warning-text">
        <strong>Inactive in archive mode.</strong> {what} are kept and apply again when archive mode is turned off.
      </span>
    </div>
  );
}
