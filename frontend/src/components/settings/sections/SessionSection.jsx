import { useEffect, useState } from "react";
import { updateGlobalSettings } from "../../../api/settings.js";
import { normalizeGlobalSettings } from "../../../utils/settingsNormalizer.js";
import { SectionHeader, SectionSaveButton } from "../SectionShared.jsx";
import FieldLabel from "../../ui/FieldLabel.jsx";

export const SESSION_TIMEOUT_MIN = 5;
export const SESSION_TIMEOUT_MAX = 1440;

export default function SessionSection({ isOpen, isDirty, onToggle, markDirty, clearDirty, globalSettings, setGlobalSettings, onError, onToast, navGuard }) {
  const [saving, setSaving] = useState(false);
  // The typed value stays in this section until it is saved: the shared
  // settings value drives the live sign-out timer.
  const savedTimeout = globalSettings.sessionTimeout;
  const [draft, setDraft] = useState(String(savedTimeout ?? ""));
  useEffect(() => {
    if (!isDirty) setDraft(String(savedTimeout ?? ""));
  }, [savedTimeout, isDirty]);

  const handleSave = async () => {
    const raw = draft.trim();
    const minutes = Number(raw);
    if (!raw || !Number.isInteger(minutes) || minutes < SESSION_TIMEOUT_MIN || minutes > SESSION_TIMEOUT_MAX) {
      onError(`Sign out after inactivity must be a whole number of minutes from ${SESSION_TIMEOUT_MIN} to ${SESSION_TIMEOUT_MAX}.`);
      return;
    }
    setSaving(true);
    const { data, error } = await updateGlobalSettings({ session_timeout: minutes });
    setSaving(false);
    if (error) { onError(error); return; }
    setGlobalSettings(s => normalizeGlobalSettings(data, s));
    navGuard?.sectionSaved?.({ global: normalizeGlobalSettings(data, globalSettings) });
    clearDirty("session");
    onToast("Settings saved.", "info");
  };

  return (
    <div className="setsec">
      <SectionHeader sectionKey="session" icon="clock" title="Sign-in Sessions" description="Automatic sign-out (global)" iconColor="var(--accent)" isOpen={isOpen} isDirty={isDirty} onToggle={onToggle} />
      <div className={`setsec-body${isOpen ? " open" : ""}`}>
        <div className="setsec-inner">
          <div className="set-section-stack">
            <div className="fr">
              <div className="fg">
                <FieldLabel htmlFor="settings-session-timeout" info="Everyone is signed out after this many minutes without activity. Lowering it can sign out people who are currently signed in.">Sign out after inactivity (minutes)</FieldLabel>
                <input
                  id="settings-session-timeout"
                  className="fi"
                  type="number"
                  min={SESSION_TIMEOUT_MIN}
                  max={SESSION_TIMEOUT_MAX}
                  step="1"
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    markDirty("session");
                  }}
                />
              </div>
            </div>
            <SectionSaveButton sectionKey="session" isDirty={isDirty} isSaving={saving} onSave={handleSave} />
          </div>
        </div>
      </div>
    </div>
  );
}
