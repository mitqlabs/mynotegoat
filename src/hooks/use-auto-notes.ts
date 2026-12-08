"use client";

import { useCallback, useEffect, useState } from "react";
import { AUTO_NOTES_KEY, type AutoNoteSettings } from "@/lib/auto-notes";
import { loadAutoNoteSettings, saveAutoNoteSettings } from "@/lib/auto-notes-store";
import { onLocalChange } from "@/lib/local-sync";

/** Settings → Templates → Auto-Notes (shared by the office). */
export function useAutoNoteSettings() {
  const [settings, setSettings] = useState<AutoNoteSettings>(() => loadAutoNoteSettings());
  useEffect(() => onLocalChange(AUTO_NOTES_KEY, () => setSettings(loadAutoNoteSettings())), []);
  const update = useCallback((next: AutoNoteSettings) => {
    setSettings(next);
    saveAutoNoteSettings(next);
  }, []);
  return { settings, update };
}
