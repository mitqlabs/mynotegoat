"use client";

/**
 * Cloud-backed storage for the attorney update email. Both keys are
 * workspace_kv rows (namespace "tasks"); localStorage is only the cache the
 * rest of the app reads on boot.
 */
import {
  ATTORNEY_UPDATE_LOG_KEY,
  ATTORNEY_UPDATE_SETTINGS_KEY,
  getDefaultAttorneyUpdateSettings,
  mergeAttorneyUpdateLogs,
  normalizeAttorneyUpdateLog,
  normalizeAttorneyUpdateSettings,
  type AttorneyUpdateLog,
  type AttorneyUpdateSettings,
} from "@/lib/attorney-update";
import { notifyChange } from "@/lib/local-sync";

function readJson(key: string): unknown {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // The cloud write below is the record; a full browser cache is not fatal.
    console.warn(`[attorney-update] local cache write failed for ${key}:`, error);
  }
}

export function loadAttorneyUpdateSettings(): AttorneyUpdateSettings {
  const raw = readJson(ATTORNEY_UPDATE_SETTINGS_KEY);
  return raw ? normalizeAttorneyUpdateSettings(raw) : getDefaultAttorneyUpdateSettings();
}

export function saveAttorneyUpdateSettings(settings: AttorneyUpdateSettings) {
  if (typeof window === "undefined") return;
  writeLocal(ATTORNEY_UPDATE_SETTINGS_KEY, settings);
  notifyChange(ATTORNEY_UPDATE_SETTINGS_KEY);
  // Typing in the template saves once the person pauses, not every letter.
  if (settingsTimer) clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => {
    settingsTimer = null;
    void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(ATTORNEY_UPDATE_SETTINGS_KEY, "tasks", settings));
  }, 400);
}

let settingsTimer: ReturnType<typeof setTimeout> | null = null;

export function loadAttorneyUpdateLog(): AttorneyUpdateLog {
  return normalizeAttorneyUpdateLog(readJson(ATTORNEY_UPDATE_LOG_KEY));
}

/**
 * Stamp "update sent now" on a case. Merges with the latest cloud copy first
 * so two computers sending updates never wipe each other's dates.
 */
export async function recordAttorneyUpdateSent(patientId: string, by?: string): Promise<AttorneyUpdateLog> {
  const now = new Date().toISOString();
  const entry = { sentAt: now, updatedAt: now, ...(by ? { by } : {}) };
  let next = mergeAttorneyUpdateLogs(loadAttorneyUpdateLog(), { [patientId]: entry });
  writeLocal(ATTORNEY_UPDATE_LOG_KEY, next);
  notifyChange(ATTORNEY_UPDATE_LOG_KEY);
  try {
    const kv = await import("@/lib/kv-cloud");
    const remote = normalizeAttorneyUpdateLog(await kv.fetchKvValue(ATTORNEY_UPDATE_LOG_KEY));
    next = mergeAttorneyUpdateLogs(remote, mergeAttorneyUpdateLogs(loadAttorneyUpdateLog(), { [patientId]: entry }));
    writeLocal(ATTORNEY_UPDATE_LOG_KEY, next);
    notifyChange(ATTORNEY_UPDATE_LOG_KEY);
    await kv.dualWriteKv(ATTORNEY_UPDATE_LOG_KEY, "tasks", next);
  } catch (error) {
    console.error("[attorney-update] could not save last update sent to the cloud:", error);
  }
  return next;
}

/** Pull the cloud copy of the log into the cache (union, newest per case wins). */
export async function refreshAttorneyUpdateLogFromCloud(): Promise<AttorneyUpdateLog | null> {
  if (typeof window === "undefined") return null;
  try {
    const { fetchKvValue } = await import("@/lib/kv-cloud");
    const remote = await fetchKvValue(ATTORNEY_UPDATE_LOG_KEY);
    if (remote === null || remote === undefined) return null;
    const merged = mergeAttorneyUpdateLogs(normalizeAttorneyUpdateLog(remote), loadAttorneyUpdateLog());
    writeLocal(ATTORNEY_UPDATE_LOG_KEY, merged);
    notifyChange(ATTORNEY_UPDATE_LOG_KEY);
    return merged;
  } catch (error) {
    console.warn("[attorney-update] cloud read failed:", error);
    return null;
  }
}
