"use client";

/**
 * Activity Log — who did what, for the admin Dashboard.
 *
 * Writes to public.audit_log (see supabase/activity_log.sql). Logging is
 * fire-and-forget and NEVER throws: an audit write must never break the
 * action it records. If the migration hasn't been run yet (no category /
 * patient columns), the entry is retried with the base columns only, with
 * the category kept inside `details`.
 *
 * Only milestones are logged — never keystrokes. A note is logged when it's
 * created, closed, reopened or deleted, not while it's being typed.
 */

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { getActiveWorkspaceIdSync } from "@/lib/workspace-storage";
import { getCurrentMembershipSync } from "@/lib/workspace-membership";
import { roleTierOf } from "@/lib/admin-access";
import { loadOfficeSettings } from "@/lib/office-settings";
import {
  ACCESS_EVENTS,
  dedupeKey,
  shouldLogAccessEvent,
  type AccessEventAction,
  type DedupeStore,
} from "@/lib/activity-access-events";

export const ACTIVITY_CATEGORIES = [
  { key: "appointments", label: "Appointments" },
  { key: "patients", label: "Patients" },
  { key: "notes", label: "Notes" },
  { key: "files", label: "Files" },
  { key: "tasks", label: "Tasks" },
  { key: "billing", label: "Billing" },
  { key: "treatmentPlans", label: "Treatment Plans" },
  { key: "keyDates", label: "Key Dates" },
  { key: "messages", label: "Messages" },
  { key: "team", label: "Team" },
  { key: "access", label: "Access" },
  { key: "log", label: "Log" },
] as const;

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number]["key"];

export interface ActivityEntryInput {
  category: ActivityCategory;
  /** Machine-readable action, e.g. "appointment.canceled". */
  action: string;
  /** Human-readable summary, e.g. "Canceled 09/07/2026 10:00 AM visit". */
  summary: string;
  patientId?: string;
  patientName?: string;
  /** Extra structured detail (before/after values, copied text…). */
  details?: Record<string, unknown>;
}

export interface ActivityEntry {
  id: string;
  createdAt: string;
  actorLabel: string;
  actorEmail: string;
  /** Auth user id of who did it (empty on very old rows). */
  actorUserId: string;
  /** The role the actor held when they did it: owner/admin/manager/staff. */
  actorRole: string;
  category: string;
  action: string;
  summary: string;
  patientId: string;
  patientName: string;
  details: Record<string, unknown>;
}

/** "2026-09-07" → "09/07/2026"; US dates pass through. */
export function activityDate(value: string | undefined | null): string {
  const raw = (value ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[2]}/${iso[3]}/${iso[1]}` : raw;
}

/** "14:30" → "2:30 PM"; anything else passes through. */
export function activityTime(value: string | undefined | null): string {
  const raw = (value ?? "").trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return raw;
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

export function actorLabel(): string {
  const membership = getCurrentMembershipSync();
  if (membership?.isMember) return membership.label || "Team Member";
  try {
    return loadOfficeSettings().doctorName?.trim() || "Owner";
  } catch {
    return "Owner";
  }
}

/**
 * Access events (views, downloads, prints, sign-ins). Same table, same
 * helper as every other entry. Small on purpose: ids only, no names or text.
 * `keepalive` lets a sign-out entry finish even as the page navigates away.
 */
export async function logAccessEvent(
  action: AccessEventAction,
  ids: { patientId?: string; fileId?: string } = {},
  options: { dedupeAlreadyChecked?: boolean; keepalive?: boolean } = {},
): Promise<void> {
  try {
    if (typeof window === "undefined") return;
    const supabase = getSupabaseBrowserClient();
    const workspaceId = getActiveWorkspaceIdSync();
    if (!supabase || !workspaceId) return;
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) return;
    if (
      !options.dedupeAlreadyChecked &&
      !checkAndRecordDedupe(
        dedupeKey({ workspaceId, userId: user.id, action, patientId: ids.patientId, fileId: ids.fileId }),
        action,
      )
    ) {
      return;
    }
    const meta = ACCESS_EVENTS[action];
    const row = {
      workspace_id: workspaceId,
      actor_user_id: user.id,
      actor_email: user.email ?? "",
      actor_label: actorLabel(),
      actor_role: roleTierOf(getCurrentMembershipSync()),
      category: meta.category,
      action,
      target: meta.label,
      patient_id: ids.patientId ?? "",
      patient_name: "",
      details: ids.fileId ? { fileId: ids.fileId } : {},
    };
    if (options.keepalive) {
      await insertKeepalive(row, session?.access_token ?? "");
      return;
    }
    await supabase.from("audit_log").insert(row);
  } catch {
    // Logging must never surface an error into the action being logged.
  }
}

async function insertKeepalive(row: Record<string, unknown>, accessToken: string): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon || !accessToken) {
    const supabase = getSupabaseBrowserClient();
    await supabase?.from("audit_log").insert(row);
    return;
  }
  await fetch(`${url.replace(/\/$/, "")}/rest/v1/audit_log`, {
    method: "POST",
    keepalive: true,
    headers: {
      "content-type": "application/json",
      apikey: anon,
      authorization: `Bearer ${accessToken}`,
      prefer: "return=minimal",
    },
    body: JSON.stringify(row),
  });
}

const DEDUPE_STORAGE_KEY = "notegoat.activity-access-dedupe.v1";

/**
 * Dedupe check, shared across tabs of the same browser (localStorage), so a
 * reload or tab focus doesn't repeat an entry. Returns true if it should log.
 */
function checkAndRecordDedupe(key: string, action: AccessEventAction): boolean {
  let store: DedupeStore = {};
  try {
    const raw = window.localStorage.getItem(DEDUPE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "number") store[k] = v;
      }
    }
  } catch {
    store = {};
  }
  const ok = shouldLogAccessEvent(store, key, action, Date.now());
  try {
    window.localStorage.setItem(DEDUPE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // storage full/blocked: still log, just without cross-reload dedupe
  }
  return ok;
}

/**
 * "Viewed File" / "Downloaded File" for a Patient File. Only files that sit
 * in a patient's folder are logged (office-wide files have no patient).
 * Stores ids only — never the file name.
 */
export function logPatientFileAccess(
  kind: "file.viewed" | "file.downloaded",
  file: { id: string; folderId: string },
): void {
  void (async () => {
    try {
      const [{ loadFileManagerState }, { patientIdForFolder }] = await Promise.all([
        import("@/lib/file-manager"),
        import("@/lib/file-naming"),
      ]);
      const patientId = patientIdForFolder(loadFileManagerState().folders, file.folderId);
      if (!patientId) return;
      await logAccessEvent(kind, { patientId, fileId: file.id });
    } catch {
      // never throw from logging
    }
  })();
}

/** "Printed Note" for a patient's note / PDF print-out. */
export function logNotePrinted(patientId: string | null | undefined): void {
  void logAccessEvent("note.printed", { patientId: patientId ?? "" });
}

const PENDING_SIGN_IN_KEY = "notegoat.activity-pending-sign-in.v1";

/**
 * Called right after a successful sign-in. The office workspace isn't known
 * yet at that moment, so the sign-in is remembered and written once the
 * portal has loaded the workspace (flushPendingSignIn).
 */
export function markSignInPending(): void {
  try {
    window.sessionStorage.setItem(PENDING_SIGN_IN_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

export function flushPendingSignIn(): void {
  try {
    if (typeof window === "undefined") return;
    const pending = window.sessionStorage.getItem(PENDING_SIGN_IN_KEY);
    if (!pending) return;
    if (!getActiveWorkspaceIdSync()) return;
    window.sessionStorage.removeItem(PENDING_SIGN_IN_KEY);
    void logAccessEvent("auth.signed_in");
  } catch {
    // ignore
  }
}

/**
 * Record a sign-out BEFORE supabase.auth.signOut() clears the session.
 * Auto sign-out (idle timeout) calls this with "auth.auto_signed_out".
 */
export async function logSignOut(kind: "auth.signed_out" | "auth.auto_signed_out" = "auth.signed_out"): Promise<void> {
  await Promise.race([
    logAccessEvent(kind, {}, { keepalive: true }),
    new Promise<void>((resolve) => setTimeout(resolve, 1500)),
  ]);
}

/** Record an activity. Safe to call from anywhere; never throws or awaits. */
export function logActivity(entry: ActivityEntryInput): void {
  void writeActivity(entry).catch(() => {
    // Logging must never surface an error into the action being logged.
  });
}

async function writeActivity(entry: ActivityEntryInput): Promise<void> {
  if (typeof window === "undefined") return;
  const supabase = getSupabaseBrowserClient();
  const workspaceId = getActiveWorkspaceIdSync();
  if (!supabase || !workspaceId) return;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const user = session?.user;
  if (!user) return;

  const base = {
    workspace_id: workspaceId,
    actor_user_id: user.id,
    actor_email: user.email ?? "",
    actor_label: actorLabel(),
    action: entry.action,
    target: entry.summary,
  };
  const { error } = await supabase.from("audit_log").insert({
    ...base,
    actor_role: roleTierOf(getCurrentMembershipSync()),
    category: entry.category,
    patient_id: entry.patientId ?? "",
    patient_name: entry.patientName ?? "",
    details: entry.details ?? {},
  });
  if (!error) return;
  // Pre-migration fallback: keep the entry, carry the extra fields in details.
  await supabase.from("audit_log").insert({
    ...base,
    details: {
      ...(entry.details ?? {}),
      actorRole: roleTierOf(getCurrentMembershipSync()),
      category: entry.category,
      patientId: entry.patientId ?? "",
      patientName: entry.patientName ?? "",
    },
  });
}

function rowToEntry(row: Record<string, unknown>): ActivityEntry {
  const details = (row.details && typeof row.details === "object" ? row.details : {}) as Record<string, unknown>;
  return {
    id: String(row.id),
    createdAt: String(row.created_at ?? ""),
    actorLabel: String(row.actor_label ?? "") || String(row.actor_email ?? "") || "Unknown",
    actorEmail: String(row.actor_email ?? ""),
    actorUserId: String(row.actor_user_id ?? ""),
    actorRole: String(row.actor_role || details.actorRole || ""),
    category: String(row.category || details.category || ""),
    action: String(row.action ?? ""),
    summary: String(row.target ?? ""),
    patientId: String(row.patient_id || details.patientId || ""),
    patientName: String(row.patient_name || details.patientName || ""),
    details,
  };
}

/** Newest-first page of the log for the active workspace. Null = can't read. */
export async function fetchActivity(options: {
  categories?: string[];
  sinceIso?: string;
  limit?: number;
}): Promise<ActivityEntry[] | null> {
  const supabase = getSupabaseBrowserClient();
  const workspaceId = getActiveWorkspaceIdSync();
  if (!supabase || !workspaceId) return null;
  let query = supabase
    .from("audit_log")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 500);
  if (options.sinceIso) query = query.gte("created_at", options.sinceIso);
  if (options.categories && options.categories.length > 0) query = query.in("category", options.categories);
  const { data, error } = await query;
  if (error) return null;
  return (data ?? []).map((row) => rowToEntry(row as Record<string, unknown>));
}
