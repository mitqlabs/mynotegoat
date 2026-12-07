"use client";

import { useCallback, useEffect, useState } from "react";
import { ATTORNEY_UPDATE_LOG_KEY, ATTORNEY_UPDATE_SETTINGS_KEY, type AttorneyUpdateLog, type AttorneyUpdateSettings } from "@/lib/attorney-update";
import { loadAttorneyUpdateLog, loadAttorneyUpdateSettings, saveAttorneyUpdateSettings } from "@/lib/attorney-update-store";
import { onLocalChange } from "@/lib/local-sync";

/** Settings → Attorney Update Email (shared by the office). */
export function useAttorneyUpdateSettings() {
  const [settings, setSettings] = useState<AttorneyUpdateSettings>(() => loadAttorneyUpdateSettings());
  useEffect(() => onLocalChange(ATTORNEY_UPDATE_SETTINGS_KEY, () => setSettings(loadAttorneyUpdateSettings())), []);
  const update = useCallback((next: AttorneyUpdateSettings) => {
    setSettings(next);
    saveAttorneyUpdateSettings(next);
  }, []);
  return { settings, update };
}

/** When each case's last attorney update was sent. */
export function useAttorneyUpdateLog(): AttorneyUpdateLog {
  const [log, setLog] = useState<AttorneyUpdateLog>(() => loadAttorneyUpdateLog());
  useEffect(() => onLocalChange(ATTORNEY_UPDATE_LOG_KEY, () => setLog(loadAttorneyUpdateLog())), []);
  return log;
}
