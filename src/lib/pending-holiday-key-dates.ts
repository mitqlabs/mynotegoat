"use client";

/**
 * Suggested federal holidays waiting for approval.
 *
 * These are stored in their own cloud key, not in casemate.key-dates.v1.
 * Older open tabs normalize any unknown officeStatus to Closed and would
 * close the office if Pending lived in the main Key Dates list. A separate
 * key is ignored by those tabs, and by every reader of approved key dates.
 *
 * Reads and writes go to the cloud first. Missing Supabase or workspace
 * does not fall back to a local-only save.
 */

import { getSupabaseBrowserClient, getSessionUser } from "@/lib/supabase-browser";
import { buildWorkspaceIdForUser } from "@/lib/cloud-state";
import { createKeyDateId } from "@/lib/key-dates";
import { notifyChange } from "@/lib/local-sync";

const STORAGE_KEY = "casemate.pending-holiday-key-dates.v1";
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

export interface PendingHolidayRecord {
  id: string;
  date: string;
  reason: string;
}

function normalizeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizePendingHolidays(value: unknown): PendingHolidayRecord[] {
  if (!Array.isArray(value)) return [];
  const rows: PendingHolidayRecord[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Partial<PendingHolidayRecord>;
    const id = normalizeText(row.id);
    const date = normalizeText(row.date);
    const reason = normalizeText(row.reason);
    if (!id || !datePattern.test(date) || seen.has(date)) continue;
    seen.add(date);
    rows.push({ id, date, reason });
  }
  return rows.sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id));
}

export function loadPendingHolidays(): PendingHolidayRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? normalizePendingHolidays(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function mirrorPendingHolidays(rows: PendingHolidayRecord[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
    notifyChange(STORAGE_KEY);
  } catch {
    // Quota — the cloud row is the source of truth.
  }
}

async function getActiveWorkspaceId(): Promise<string | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data } = await getSessionUser(supabase);
  const userId = data.user?.id;
  if (!userId) return null;
  return buildWorkspaceIdForUser(userId, data.user);
}

export async function fetchPendingHolidaysFromCloud(): Promise<PendingHolidayRecord[]> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return [];
  const workspaceId = await getActiveWorkspaceId();
  if (!workspaceId) return [];
  const { data, error } = await supabase
    .from("workspace_kv")
    .select("value")
    .eq("workspace_id", workspaceId)
    .eq("key", STORAGE_KEY)
    .maybeSingle();
  if (error) throw new Error(`[pending-holidays] fetch failed: ${error.message}`);
  const rows = normalizePendingHolidays(data?.value);
  mirrorPendingHolidays(rows);
  return rows;
}

export async function writePendingHolidaysToCloud(rows: PendingHolidayRecord[]): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Supabase not configured");
  const workspaceId = await getActiveWorkspaceId();
  if (!workspaceId) throw new Error("No active workspace");
  const next = normalizePendingHolidays(rows);
  const { error } = await supabase
    .from("workspace_kv")
    .upsert(
      { workspace_id: workspaceId, key: STORAGE_KEY, value: next },
      { onConflict: "workspace_id,key" },
    );
  if (error) throw new Error(`[pending-holidays] write failed: ${error.message}`);
  mirrorPendingHolidays(next);
}

export function suggestPendingHolidays(
  current: PendingHolidayRecord[],
  entries: Array<{ date: string; reason: string }>,
  blockedDates: ReadonlySet<string> = new Set(),
): PendingHolidayRecord[] {
  const next = [...current];
  const taken = new Set(current.map((row) => row.date));
  for (const entry of entries) {
    const date = entry.date.trim();
    if (!datePattern.test(date) || taken.has(date) || blockedDates.has(date)) continue;
    taken.add(date);
    next.push({ id: createKeyDateId(), date, reason: entry.reason.trim() });
  }
  return normalizePendingHolidays(next);
}

export async function addPendingHolidaysToCloud(
  entries: Array<{ date: string; reason: string }>,
  blockedDates: ReadonlySet<string> = new Set(),
): Promise<PendingHolidayRecord[]> {
  if (!entries.length) return [];
  const current = await fetchPendingHolidaysFromCloud();
  const next = suggestPendingHolidays(current, entries, blockedDates);
  if (next.length === current.length) return [];
  await writePendingHolidaysToCloud(next);
  return next.filter((row) => !current.some((existing) => existing.id === row.id));
}

export async function removePendingHolidayFromCloud(id: string): Promise<PendingHolidayRecord | null> {
  const current = await fetchPendingHolidaysFromCloud();
  const removed = current.find((row) => row.id === id) ?? null;
  if (!removed) return null;
  await writePendingHolidaysToCloud(current.filter((row) => row.id !== id));
  return removed;
}

export const pendingHolidayKeyDatesStorageKey = STORAGE_KEY;
