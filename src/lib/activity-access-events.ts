/**
 * Activity Log — access events (HIPAA audit trail): who OPENED what.
 *
 * Pure logic only (no browser, no Supabase) so it can be unit-tested. The
 * writes themselves go through the one existing helper, logActivity() in
 * src/lib/activity-log.ts.
 *
 * Entries stay small: action, ids, time, user and office. No patient names,
 * file names or note text.
 */

export const ACCESS_EVENTS = {
  "chart.viewed": { label: "Viewed Chart", category: "access" },
  "file.viewed": { label: "Viewed File", category: "files" },
  "file.downloaded": { label: "Downloaded File", category: "files" },
  "note.printed": { label: "Printed Note", category: "notes" },
  "auth.signed_in": { label: "Signed In", category: "access" },
  "auth.signed_out": { label: "Signed Out", category: "access" },
  "auth.auto_signed_out": { label: "Auto Signed Out", category: "access" },
} as const;

export type AccessEventAction = keyof typeof ACCESS_EVENTS;

export function isAccessEventAction(action: string): action is AccessEventAction {
  return Object.prototype.hasOwnProperty.call(ACCESS_EVENTS, action);
}

/** Title Case label for a new access event, or null for older change entries. */
export function accessEventLabel(action: string): string | null {
  return isAccessEventAction(action) ? ACCESS_EVENTS[action].label : null;
}

/** Repeat views of the same chart/file by the same user inside this window are one entry. */
export const VIEW_DEDUPE_WINDOW_MS = 10 * 60_000;
/** A double click on Download/Print within this window is one entry. */
export const CLICK_DEDUPE_WINDOW_MS = 3_000;

export function dedupeWindowFor(action: AccessEventAction): number {
  switch (action) {
    case "chart.viewed":
    case "file.viewed":
      return VIEW_DEDUPE_WINDOW_MS;
    case "file.downloaded":
    case "note.printed":
      return CLICK_DEDUPE_WINDOW_MS;
    default:
      return 0; // sign-in / sign-out are never deduplicated
  }
}

export function dedupeKey(input: {
  workspaceId: string;
  userId: string;
  action: AccessEventAction;
  patientId?: string;
  fileId?: string;
}): string {
  return [input.workspaceId, input.userId, input.action, input.patientId ?? "", input.fileId ?? ""].join("|");
}

export type DedupeStore = Record<string, number>;

/**
 * Returns true when this event should be written, and records the time.
 * Mutates `store` (old keys are pruned so it stays tiny).
 */
export function shouldLogAccessEvent(
  store: DedupeStore,
  key: string,
  action: AccessEventAction,
  now: number,
): boolean {
  const windowMs = dedupeWindowFor(action);
  if (windowMs > 0) {
    const last = store[key];
    if (typeof last === "number" && now - last < windowMs && now >= last) return false;
  }
  store[key] = now;
  // Prune anything older than the longest window.
  for (const k of Object.keys(store)) {
    if (now - store[k] > VIEW_DEDUPE_WINDOW_MS) delete store[k];
  }
  return true;
}

/**
 * Which chart a path opens: /patients/pf-<id> (Patient Profile) or
 * /patients/<id> (case page). Null for the patient list or anything else.
 */
export function chartPatientIdFromPath(pathname: string | null | undefined): string | null {
  if (!pathname) return null;
  const m = pathname.match(/^\/patients\/([^/?#]+)\/?$/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  if (!id || id === "new") return null;
  return id;
}

/** Simple filter for the Activity Log viewer. */
export type AccessFilter = "all" | "views" | "signins" | "changes";

export const ACCESS_FILTERS: ReadonlyArray<{ key: AccessFilter; label: string }> = [
  { key: "all", label: "All Activity" },
  { key: "views", label: "Views & Downloads" },
  { key: "signins", label: "Sign-Ins & Sign-Outs" },
  { key: "changes", label: "Changes" },
];

const VIEW_ACTIONS = new Set<string>(["chart.viewed", "file.viewed", "file.downloaded", "note.printed"]);
const SIGNIN_ACTIONS = new Set<string>(["auth.signed_in", "auth.signed_out", "auth.auto_signed_out"]);

export function matchesAccessFilter(action: string, filter: AccessFilter): boolean {
  switch (filter) {
    case "views":
      return VIEW_ACTIONS.has(action);
    case "signins":
      return SIGNIN_ACTIONS.has(action);
    case "changes":
      return !isAccessEventAction(action);
    default:
      return true;
  }
}
