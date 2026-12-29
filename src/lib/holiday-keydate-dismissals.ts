"use client";

/**
 * Federal holiday dates the owner dismissed from Key Dates.
 * A dismissed date is not suggested again. Saved in the cloud like the
 * rest of Key Dates (workspace_kv), not only in this browser.
 */

const STORAGE_KEY = "casemate.holiday-keydate-dismissals.v1";
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function normalizeList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && datePattern.test(entry.trim())) out.push(entry.trim());
  }
  return Array.from(new Set(out)).sort();
}

export function loadDismissedHolidayDates(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return new Set(raw ? normalizeList(JSON.parse(raw)) : []);
  } catch {
    return new Set();
  }
}

export function saveDismissedHolidayDates(dates: Iterable<string>) {
  if (typeof window === "undefined") return;
  const sorted = normalizeList(Array.from(dates));
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // Quota or private mode — the cloud copy below still records it.
  }
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(STORAGE_KEY, "tasks", sorted));
}

export async function saveDismissedHolidayDatesToCloud(dates: Iterable<string>) {
  const sorted = normalizeList(Array.from(dates));
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sorted));
    } catch {
      // Quota — the cloud write below is the source of truth.
    }
  }
  const { getSupabaseBrowserClient } = await import("@/lib/supabase-browser");
  if (!getSupabaseBrowserClient()) throw new Error("Supabase not configured");
  const { upsertKvValue } = await import("@/lib/kv-cloud");
  await upsertKvValue(STORAGE_KEY, sorted);
}

export function dismissHolidayDate(dateIso: string) {
  const next = loadDismissedHolidayDates();
  next.add(dateIso);
  saveDismissedHolidayDates(next);
}

export async function dismissHolidayDateToCloud(dateIso: string) {
  const next = loadDismissedHolidayDates();
  next.add(dateIso);
  await saveDismissedHolidayDatesToCloud(next);
}

export async function loadDismissedHolidayDatesFromCloud(): Promise<Set<string> | null> {
  if (typeof window === "undefined") return null;
  try {
    const { fetchKvValue } = await import("@/lib/kv-cloud");
    const remote = await fetchKvValue<unknown>(STORAGE_KEY);
    if (remote === null || remote === undefined) return null;
    const merged = new Set([...normalizeList(remote), ...loadDismissedHolidayDates()]);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(merged).sort()));
    } catch {
      // Quota or private mode — the in-memory set below is still correct.
    }
    return merged;
  } catch {
    return null;
  }
}

export const holidayKeyDateDismissalsStorageKey = STORAGE_KEY;
