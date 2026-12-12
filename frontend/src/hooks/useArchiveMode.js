import { createContext, useContext } from "react";

/**
 * Archive mode: LicenseTrack records finished purchases only. Alerts,
 * sourcing, orders and renewals are off. App provides the value from global
 * settings: true or false, or null until the settings have loaded. Every
 * screen reads it through these hooks, never directly.
 */
export const ArchiveModeContext = createContext(false);

export function useArchiveMode() {
  return useContext(ArchiveModeContext) === true;
}

/**
 * Whether sourcing, pending-order and alert data may be requested: only once
 * the setting is known and archive mode is off, so nothing unused is sent.
 */
export function useProcurementDataEnabled() {
  return useContext(ArchiveModeContext) === false;
}
