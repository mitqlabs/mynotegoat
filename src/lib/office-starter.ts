/**
 * Which built-in starting content an office sees.
 *
 * Appointment types, SOAP macros, charges, diagnosis codes, case statuses,
 * letter / report / email templates, text wording and the marketing rep list
 * are NOT saved until someone edits them. Until then the app shows defaults
 * that live in code. That is why this file exists.
 *
 *  - "legacy": today's built-in defaults. EVERY office that already exists is
 *    legacy and stays legacy. No marker is ever written for them. A missing,
 *    unreadable, or foreign marker means legacy, so nothing an existing office
 *    (or one of its team members) sees can change.
 *  - "blank":  an office created through the new sign-up form. It starts
 *    empty: no starter items, and no other office's wording.
 *
 * The signal:
 *  1. The sign-up form stamps the new account's user_metadata with
 *     office_starter = "blank". Nothing else sets it: existing accounts, team
 *     members (created by the owner), and the Demo Office never have it.
 *  2. On that owner's first boot the app writes ONE workspace_kv row,
 *     "casemate.office-starter.v1" = { starter: "blank", workspaceId, ... }.
 *     That row is the per-office signal team members and the server read.
 *     No database migration is needed.
 *  3. The browser keeps a cached copy (like every other workspace_kv key). A
 *     cached copy only counts when its workspaceId matches the active
 *     workspace, so signing into a new office and then into an old one in the
 *     same browser can never blank the old one.
 *
 * Pure module (no "use client"): the server reminder queue imports it too.
 */

export const OFFICE_STARTER_KEY = "casemate.office-starter.v1";

/** Signup user_metadata key. Written only by the create-account form. */
export const OFFICE_STARTER_METADATA_KEY = "office_starter";
export const OFFICE_STARTER_METADATA_VALUE = "blank";

export type OfficeStarter = "legacy" | "blank";

export interface OfficeStarterMarker {
  starter: "blank";
  workspaceId: string;
  decidedAt: string;
  version: 1;
}

const ACTIVE_WORKSPACE_KEY = "casemate.active-workspace-id.v1";

export function makeBlankStarterMarker(workspaceId: string, now = new Date()): OfficeStarterMarker {
  return { starter: "blank", workspaceId, decidedAt: now.toISOString(), version: 1 };
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * A marker is "blank" only when it says so AND (when a workspace is given)
 * it belongs to that workspace. Anything else is legacy.
 */
export function parseOfficeStarter(value: unknown, workspaceId?: string): OfficeStarter {
  const v = parseMaybeJson(value);
  if (!v || typeof v !== "object") return "legacy";
  const row = v as Partial<OfficeStarterMarker>;
  if (row.starter !== "blank") return "legacy";
  if (workspaceId !== undefined) {
    if (!workspaceId || typeof row.workspaceId !== "string" || row.workspaceId !== workspaceId) return "legacy";
  }
  return "blank";
}

let cachedRaw: string | null | undefined;
let cachedWs: string | undefined;
let cachedStarter: OfficeStarter = "legacy";

/**
 * Synchronous check used by every default getter. No window (server, tests
 * without a fake window) = legacy. Never throws.
 */
export function getOfficeStarter(): OfficeStarter {
  if (typeof window === "undefined") return "legacy";
  let raw: string | null = null;
  let ws = "";
  try {
    const store = window.localStorage;
    if (!store) return "legacy";
    raw = store.getItem(OFFICE_STARTER_KEY);
    ws = store.getItem(ACTIVE_WORKSPACE_KEY) ?? "";
  } catch {
    return "legacy";
  }
  if (raw === cachedRaw && ws === cachedWs) return cachedStarter;
  cachedRaw = raw;
  cachedWs = ws;
  cachedStarter = raw ? parseOfficeStarter(raw, ws) : "legacy";
  return cachedStarter;
}

export function isBlankOffice(): boolean {
  return getOfficeStarter() === "blank";
}

/** Signup metadata says this account was created by the new sign-up form. */
export function creationFlagFromMetadata(meta: unknown): boolean {
  if (!meta || typeof meta !== "object") return false;
  return (meta as Record<string, unknown>)[OFFICE_STARTER_METADATA_KEY] === OFFICE_STARTER_METADATA_VALUE;
}

export interface StarterDecisionInput {
  /** Signed-in user owns this workspace (not a team member). */
  isOwner: boolean;
  isDemo: boolean;
  /** True only when the account was flagged by the sign-up form. */
  creationFlag: boolean;
  /** Workspace being booted. */
  workspaceId: string;
  /** Keys present in the cloud for this workspace, or null when the cloud read failed. */
  cloudKeys: string[] | null;
}

/**
 * Should this boot write the blank marker? Only the owner of a non-demo
 * office flagged at sign-up, only when the cloud was read and has no marker
 * yet. Any doubt = do nothing (legacy).
 */
export function shouldMarkBlankStarter(input: StarterDecisionInput): boolean {
  if (input.isDemo || !input.isOwner) return false;
  if (!input.creationFlag) return false;
  if (!input.workspaceId) return false;
  if (!input.cloudKeys) return false;
  if (input.cloudKeys.includes(OFFICE_STARTER_KEY)) return false;
  return true;
}

function writeLocalMarker(value: unknown) {
  try {
    window.localStorage.setItem(OFFICE_STARTER_KEY, JSON.stringify(value));
  } catch {
    // best-effort cache; the cloud row is the record
  }
}

function dropLocalMarker() {
  try {
    window.localStorage.removeItem(OFFICE_STARTER_KEY);
  } catch {
    // ignore
  }
}

/**
 * Called once during cloud boot, BEFORE the app mounts and reads defaults.
 * Mirrors the cloud marker into this browser, or writes it for a brand-new
 * office. Never writes anything for an existing office.
 */
export async function settleOfficeStarter(input: {
  workspaceId: string;
  /** Every key in the cloud for this workspace, or null when the read failed. */
  cloudKeys: string[] | null;
  /** The marker row's value if this boot downloaded it (undefined when skipped as unchanged). */
  cloudMarker: unknown;
}): Promise<void> {
  if (typeof window === "undefined" || !input.workspaceId) return;
  const { workspaceId, cloudKeys } = input;

  if (cloudKeys === null) return; // cloud unknown: leave the cache as-is (it is workspace-checked anyway)

  if (cloudKeys.includes(OFFICE_STARTER_KEY)) {
    let marker = input.cloudMarker;
    if (marker === undefined) {
      // Delta boot skipped the row as unchanged. Keep a matching cache, else read the row.
      const cached = window.localStorage.getItem(OFFICE_STARTER_KEY);
      if (parseOfficeStarter(cached, workspaceId) === "blank") return;
      try {
        const { fetchKvValue } = await import("@/lib/kv-cloud");
        marker = await fetchKvValue(OFFICE_STARTER_KEY);
      } catch {
        return;
      }
    }
    if (parseOfficeStarter(marker, workspaceId) === "blank") writeLocalMarker(marker);
    else dropLocalMarker();
    return;
  }

  // No marker in the cloud. A cached copy is stale (or from elsewhere): drop it.
  const { getSupabaseBrowserClient } = await import("@/lib/supabase-browser");
  const { isDemoPrincipal } = await import("@/lib/demo-office");
  const { getCurrentMembershipSync } = await import("@/lib/workspace-membership");
  const supabase = getSupabaseBrowserClient();
  const user = supabase ? (await supabase.auth.getSession()).data.session?.user ?? null : null;
  const membership = getCurrentMembershipSync();
  const isOwner = Boolean(user && membership && membership.userId === user.id && !membership.isMember && membership.ownerId === user.id);
  const mark = shouldMarkBlankStarter({
    isOwner,
    isDemo: isDemoPrincipal(user),
    creationFlag: creationFlagFromMetadata(user?.user_metadata),
    workspaceId,
    cloudKeys,
  });
  if (!mark) {
    dropLocalMarker();
    return;
  }
  const marker = makeBlankStarterMarker(workspaceId);
  writeLocalMarker(marker);
  try {
    const { upsertKvValue } = await import("@/lib/kv-cloud");
    await upsertKvValue(OFFICE_STARTER_KEY, marker);
  } catch (err) {
    // Held by the save queue and retried; the next boot also retries.
    console.error("[office-starter] cloud write failed; will retry:", err);
  }
}

/**
 * Same as settleOfficeStarter, for a boot that did not pull workspace_kv (an
 * office with no patients yet, e.g. a brand-new one). Reads just the marker
 * row. A failed read changes nothing (today's defaults).
 */
export async function settleOfficeStarterFromCloud(workspaceId: string): Promise<void> {
  if (typeof window === "undefined" || !workspaceId) return;
  const { getSupabaseBrowserClient } = await import("@/lib/supabase-browser");
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  const { data, error } = await supabase
    .from("workspace_kv")
    .select("key, value")
    .eq("workspace_id", workspaceId)
    .eq("key", OFFICE_STARTER_KEY);
  if (error || !Array.isArray(data)) return;
  const row = (data as Array<{ key: string; value: unknown }>).find((r) => r.key === OFFICE_STARTER_KEY);
  await settleOfficeStarter({
    workspaceId,
    cloudKeys: row ? [OFFICE_STARTER_KEY] : [],
    cloudMarker: row ? row.value : undefined,
  });
}

/** Server side: does this workspace_kv value mark a blank office? */
export function isBlankOfficeMarker(value: unknown, workspaceId: string): boolean {
  return parseOfficeStarter(value, workspaceId) === "blank";
}
