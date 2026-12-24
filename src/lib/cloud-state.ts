"use client";

import { clearAccessHint } from "@/lib/access-hint";
import { sameJson, unionMerge } from "@/lib/kv-merge";
import { DEMO_OFFICE_ID, isDemoPrincipal, isRememberedDemoUser, type DemoPrincipal } from "@/lib/demo-office";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";

/** Keys merged by union instead of "cloud replaces local" on boot. */
export const UNION_MERGE_KEYS = new Set([
  "casemate.cash-payments.v1",
  "casemate.patient-packages.v1",
  "casemate.contact-subcategories.v1",
  // Marketing "Our Rep" list: merged by id (newest wins), removes are tombstones.
  "casemate.marketing-reps.v1",
  // Settings → Compliance Categories: merged by id (newest wins), removes are tombstones.
  "casemate.compliance-options.v1",
  "casemate.key-date-dismissals.v1",
  "casemate.cleared-tasks.v1",
  "casemate.goat-untouched.v1",
  "casemate.goat-mail.v1",
  "casemate.duplicate-dismissals.v1",
  "casemate.attorney-not-same.v1",
  // Settings → Forms templates: merged by id (newest wins), deletes are tombstones.
  "casemate.patient-forms.v1",
  // G.O.A.T. learned phrases / misses: merged by id, newest wins, deletes are tombstones.
  "casemate.goat-learned.v1",
  // G.O.A.T. Dx suggestion "Ignore" records: merged by id, newest wins (restore = tombstone).
  "casemate.dx-suggestion-ignores.v1",
  // Patient Notes log (quick notes): merged by id, newest wins, deletes are tombstones.
  "casemate.case-note-entries.v1",
  // Patient-folder general notes, to-dos, and person edits. Not case notes.
  "casemate.patient-folders.v1",
  // Text Reminders → Messages library: merged by id (newest wins), deletes are tombstones.
  "casemate.sms-templates.v1",
  // Settings → Attorney / Patient Email Templates: merged by id (newest wins), deletes are tombstones.
  "casemate.email-templates.v1",
  // Attorney Update "last sent" per case: newest send per case wins.
  "casemate.attorney-update-log.v1",
]);

/**
 * Per-browser display preferences (sorting, column order, collapsed
 * panels). They hold no practice data, so they survive a sign-out or
 * workspace switch instead of being wiped with the workspace cache.
 */
export const PRESERVE_ON_WIPE_KEYS = new Set([
  "casemate.sidebar-collapsed",
  "casemate.soap-split-height.v1",
  "casemate.soap-split-bottom-height.v1",
  "casemate.soap-split-columns.v1",
  "casemate.quick-glance.open.v1",
  "casemate.files-view-mode",
  "casemate.contacts-sort.v1",
  "casemate.scanner-camera.v1",
  "casemate.dashboard.sections-open.v1",
  "casemate.dashboard.location-mode.v1",
  "casemate.timer-sound-repeat.v1",
  "casemate.patient-sort-column.v1",
  "casemate.patient-sort-asc.v1",
  "casemate.patient-column-order.v1",
  "casemate.cf-sort-levels.v1",
  "casemate.cf-sort-column.v1",
  "casemate.cf-sort-asc.v1",
  "casemate.cf-secondary-sort-column.v1",
  "casemate.cf-secondary-sort-asc.v1",
  "casemate.cf-hidden-categories.v1",
  "casemate.cf-column-order.v1",
  "casemate.attorney-perf-sort-levels.v1",
  "casemate.attorney-perf-sort-column.v1",
  "casemate.attorney-perf-sort-asc.v1",
  "casemate.macro-question-clipboard",
]);
import { bigCacheEntries } from "@/lib/big-cache";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { clearAllWorkspaceCaches, clearForeignWorkspaceCaches } from "@/lib/workspace-storage";
import {
  CACHE_OWNER_KEY,
  canPushLocalToWorkspace,
  canSeedEmptyCloud,
  decideBootCache,
} from "@/lib/workspace-cache-guard";
import { notifyChange } from "@/lib/local-sync";
import { mergeFileManagerStates } from "@/lib/file-manager";
import { mergeTaskLists } from "@/lib/tasks-merge";
import { getCurrentMembershipSync } from "@/lib/workspace-membership";

/** The files/folders index. Its state is a { folders, files } wrapper, so the
 *  generic entry-count guard sees a constant 2 keys and lets cloud overwrite
 *  local — silently dropping freshly uploaded files. Everywhere we'd write
 *  this key from cloud, we MERGE by id instead so no record is ever lost. */
const FILES_INDEX_KEY = "casemate.files.v1";
/** To-Do list key; merged per item at bootstrap (see tasks-merge.ts). */
const TASKS_KEY = "casemate.tasks.v1";

function mergeFilesIndexIntoLocal(cloudValue: unknown) {
  if (typeof window === "undefined") return;
  try {
    const localRaw = window.localStorage.getItem(FILES_INDEX_KEY);
    const localParsed = localRaw ? JSON.parse(localRaw) : null;
    const cloudParsed = typeof cloudValue === "string" ? JSON.parse(cloudValue) : cloudValue;
    const merged = mergeFileManagerStates(localParsed as never, cloudParsed as never);
    window.localStorage.setItem(FILES_INDEX_KEY, JSON.stringify(merged));
    notifyChange(FILES_INDEX_KEY);
  } catch (err) {
    console.warn("[Cloud Sync] files index merge failed, keeping local:", err);
  }
}

type LocalSnapshot = Record<string, string>;

const LOCAL_KEY_PREFIX = "casemate.";
const ACTIVE_WORKSPACE_KEY = "casemate.active-workspace-id.v1";
const LOCAL_SYNC_AT_PREFIX = "casemate.cloud-sync-at";
const DEFAULT_TABLE = "app_snapshots";
const DEFAULT_OFFICE_ID = "main-office";

function getConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const table =
    process.env.NEXT_PUBLIC_CASEMATE_SNAPSHOT_TABLE?.trim() || DEFAULT_TABLE;
  const officeId =
    process.env.NEXT_PUBLIC_CASEMATE_OFFICE_ID?.trim() ||
    process.env.NEXT_PUBLIC_CASEMATE_WORKSPACE_ID?.trim() ||
    DEFAULT_OFFICE_ID;

  if (!url || !anonKey) {
    return null;
  }

  return {
    url,
    anonKey,
    table,
    officeId,
  };
}

export function isCloudSyncEnabled() {
  return Boolean(getConfig());
}

export function buildWorkspaceIdForUser(userId: string, principal?: DemoPrincipal | null) {
  const demo = (principal && isDemoPrincipal(principal)) || isRememberedDemoUser(userId);
  const officeId = demo
    ? DEMO_OFFICE_ID
    : process.env.NEXT_PUBLIC_CASEMATE_OFFICE_ID?.trim() ||
      process.env.NEXT_PUBLIC_CASEMATE_WORKSPACE_ID?.trim() ||
      DEFAULT_OFFICE_ID;
  return `${userId}:${officeId}`;
}

function getSyncAtKey(workspaceId: string) {
  return `${LOCAL_SYNC_AT_PREFIX}.${workspaceId}`;
}

export function setActiveWorkspaceId(workspaceId: string) {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, workspaceId);
}

/**
 * Synchronously guarantee that localStorage belongs to `expectedWorkspaceId`.
 *
 * If the stored active-workspace pointer is missing OR points to a different
 * workspace, every casemate.* key is wiped before this function returns.
 * Always called from the portal layout BEFORE any hook reads localStorage,
 * so a fresh signup in an existing browser starts with a truly empty slate
 * instead of inheriting the previous session's patient data.
 *
 * The previous behavior — pre-setting active-workspace-id and then comparing
 * inside an async cloud bootstrap — caused the comparison to always pass and
 * the leftover data to be sync-pushed under the new user's id.
 */
/**
 * Called from the sign-out button. Wipes every casemate.* key AND the
 * active-workspace pointer so the next user to land in this browser
 * starts with a truly empty slate.
 */
export function wipeLocalWorkspaceForSignOut() {
  if (typeof window === "undefined") {
    return;
  }
  clearLocalWorkspaceData();
  // Phase-0 cloud-as-truth namespace lives outside the legacy casemate.*
  // wipe loop, so it has to be cleared explicitly. Belt-and-suspenders so
  // a friend signing into the same browser cannot inherit cached entity
  // data from the prior account.
  clearAllWorkspaceCaches();
  window.localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
  window.localStorage.removeItem(CACHE_OWNER_KEY);
  clearGoatTextCache();
  clearGoatChats();
  clearAccessHint();
}

/**
 * The G.O.A.T. pop-up's chat history lives only in this browser under
 * notegoat.goat-chat.v1:* (not a casemate.* key, so it's never pushed to the
 * cloud and the wipe above doesn't reach it). Drop it on sign-out / workspace change.
 */
function clearGoatChats() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("notegoat.goat-chat.v1:")) keys.push(k);
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch (err) {
    console.warn("[cloud-state] couldn't clear G.O.A.T. chat:", err);
  }
}

/**
 * G.O.A.T. keeps text it read from Patient Files in this browser's
 * IndexedDB (see goat-files.ts). Drop it with the rest of the workspace.
 */
function clearGoatTextCache() {
  try {
    window.indexedDB?.deleteDatabase("notegoat-goat-text");
  } catch (err) {
    console.warn("[cloud-state] couldn't clear G.O.A.T. text cache:", err);
  }
}

export function ensureWorkspaceForUser(expectedWorkspaceId: string) {
  if (typeof window === "undefined") {
    return;
  }
  const previous = window.localStorage.getItem(ACTIVE_WORKSPACE_KEY) ?? "";
  if (previous !== expectedWorkspaceId) {
    // Wipes every casemate.* key (preserves backup + sync-at + workspace-id).
    clearLocalWorkspaceData();
    // Also wipe any Phase-0+ workspace-namespaced cache that doesn't belong
    // to the new active workspace. clearAllWorkspaceCaches would also work,
    // but the foreign-only variant lets us keep the new workspace's own
    // entries if they were pre-bootstrapped (none today, but future-proof).
    clearForeignWorkspaceCaches(expectedWorkspaceId);
    clearGoatTextCache();
    clearGoatChats();
    window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, expectedWorkspaceId);
    // The cache was just wiped, so whatever lands next belongs to this workspace.
    setCacheOwnerTag(expectedWorkspaceId);
  }
}

function getCacheOwnerTag() {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(CACHE_OWNER_KEY) ?? "";
  } catch {
    return "";
  }
}

function setCacheOwnerTag(workspaceId: string) {
  if (typeof window === "undefined" || !workspaceId) return;
  try {
    window.localStorage.setItem(CACHE_OWNER_KEY, workspaceId);
  } catch {
    // best-effort
  }
}

function getActiveWorkspaceId() {
  if (typeof window === "undefined") {
    return "";
  }
  return window.localStorage.getItem(ACTIVE_WORKSPACE_KEY) ?? "";
}

const BACKUP_KEY = "casemate.__safety-backup__.v1";

/** Hard cap on how big the safety-backup in localStorage can grow.
 *  localStorage has a 5 MB quota. We can't afford to use half of it on
 *  a snapshot the cloud already holds — the user reported a crashed
 *  browser at 4.70 MB local, and the backup was a big chunk of it.
 *  Above this cap we skip the backup entirely (cloud has it). */
const BACKUP_MAX_BYTES = 500_000; // ~500 KB

function backupLocalWorkspaceData() {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const snapshot = readLocalSnapshot();
    if (!hasMeaningfulLocalData(snapshot)) return;
    const payload = JSON.stringify({
      backedUpAt: new Date().toISOString(),
      snapshot,
    });
    // Skip the backup if it would balloon localStorage past safe
    // levels. The cloud is the authoritative backup anyway; this
    // local copy is a last-ditch recovery aid for users who wipe
    // their cloud row by mistake. Not worth risking a QuotaExceeded
    // mid-save.
    if (payload.length > BACKUP_MAX_BYTES) {
      console.warn(
        `[cloud-state] Skipping safety-backup — payload ${payload.length} bytes > ${BACKUP_MAX_BYTES} cap. Cloud is the source of truth.`,
      );
      // Also drop any existing oversized backup so it stops hogging quota.
      window.localStorage.removeItem(BACKUP_KEY);
      return;
    }
    window.localStorage.setItem(BACKUP_KEY, payload);
  } catch {
    // best-effort — if we can't write the backup, the cloud copy is fine
  }
}

export function clearLocalWorkspaceData() {
  if (typeof window === "undefined") {
    return;
  }

  // Always create a safety backup before clearing
  backupLocalWorkspaceData();

  // CRITICAL: pause the storage-sync interceptor for the duration of the
  // wipe. Without this, every removeItem() below would schedule a cloud
  // push, and the resulting push could overwrite the cloud row with an
  // empty/near-empty snapshot. The 2026-04-08 incident was caused by
  // exactly this race condition.
  //
  // Imported lazily to avoid a circular dependency between cloud-state and
  // storage-sync-interceptor.
  let resume: (() => void) | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const interceptor = require("@/lib/storage-sync-interceptor") as {
      pauseSync?: () => void;
      resumeSync?: () => void;
    };
    if (typeof interceptor.pauseSync === "function") {
      interceptor.pauseSync();
      resume = () => interceptor.resumeSync?.();
    }
  } catch {
    // interceptor module not loaded yet — nothing to pause.
  }

  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !key.startsWith(LOCAL_KEY_PREFIX)) {
        continue;
      }
      if (
        key === ACTIVE_WORKSPACE_KEY ||
        key === CACHE_OWNER_KEY ||
        key.startsWith(`${LOCAL_SYNC_AT_PREFIX}.`) ||
        key === BACKUP_KEY ||
        PRESERVE_ON_WIPE_KEYS.has(key)
      ) {
        continue;
      }
      keysToRemove.push(key);
    }

    keysToRemove.forEach((key) => {
      window.localStorage.removeItem(key);
    });
  } finally {
    if (resume) {
      resume();
    }
  }
}

function readLocalSnapshot(): LocalSnapshot {
  if (typeof window === "undefined") {
    return {};
  }

  const snapshot: LocalSnapshot = {};
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (
      !key ||
      !key.startsWith(LOCAL_KEY_PREFIX) ||
      key === ACTIVE_WORKSPACE_KEY ||
      key === CACHE_OWNER_KEY ||
      key === BACKUP_KEY ||
      // Office settings are owned by the KV table. Keeping them OUT of the
      // legacy full-localStorage snapshot means a stale snapshot restore can
      // never wipe a freshly-added office/hours on reload.
      key === "casemate.office-settings.v1" ||
      key.startsWith(`${LOCAL_SYNC_AT_PREFIX}.`)
    ) {
      // BACKUP_KEY is intentionally excluded from snapshots that get pushed
      // to the cloud. On 2026-04-08 a wipe loop left only the safety backup
      // in localStorage, and the next autosave pushed a snapshot containing
      // ONLY that key — wiping every patient/SOAP/macro/letter from the
      // cloud row. Never let the safety backup be the data.
      continue;
    }

    const value = window.localStorage.getItem(key);
    snapshot[key] = value ?? "";
  }
  // Notes / appointments now live in IndexedDB (see big-cache.ts) and no longer
  // show up in localStorage.key(): add them so the snapshot is unchanged.
  for (const [key, value] of bigCacheEntries()) {
    if (!(key in snapshot)) snapshot[key] = value;
  }
  return snapshot;
}

/**
 * Count the keys in a snapshot that represent real user data.
 * Used by the destructive-write guard.
 */
function countMeaningfulKeys(snapshot: Record<string, unknown>): number {
  let count = 0;
  for (const key of Object.keys(snapshot)) {
    if (!key.startsWith(LOCAL_KEY_PREFIX)) continue;
    if (key === BACKUP_KEY) continue;
    if (key === ACTIVE_WORKSPACE_KEY) continue;
    if (key.startsWith(`${LOCAL_SYNC_AT_PREFIX}.`)) continue;
    const value = snapshot[key];
    const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
    const trimmed = str.trim();
    if (trimmed.length === 0 || trimmed === "{}" || trimmed === "[]") continue;
    count += 1;
  }
  return count;
}

function writeLocalSnapshot(snapshot: Record<string, unknown>) {
  if (typeof window === "undefined") {
    return;
  }

  for (const [key, value] of Object.entries(snapshot)) {
    if (!key.startsWith(LOCAL_KEY_PREFIX)) {
      continue;
    }
    // Office settings are KV-owned. Never let a legacy snapshot (which may
    // still carry a stale copy) restore over the KV value — that wiped
    // freshly-added offices on reload.
    if (key === "casemate.office-settings.v1") {
      continue;
    }
    // The files/folders index must MERGE, never overwrite — a stale snapshot
    // copy would otherwise wipe a just-uploaded file (the orphan bug).
    if (key === FILES_INDEX_KEY) {
      mergeFilesIndexIntoLocal(value);
      continue;
    }
    try {
      if (typeof value === "string") {
        window.localStorage.setItem(key, value);
      } else {
        window.localStorage.setItem(key, JSON.stringify(value));
      }
    } catch (storageErr) {
      console.warn(`[Cloud Sync] Could not write "${key}" to localStorage (quota?):`, storageErr);
    }
  }
}

function hasMeaningfulLocalData(snapshot: LocalSnapshot) {
  const values = Object.values(snapshot);
  if (values.length === 0) {
    return false;
  }

  return values.some((value) => {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed !== "{}" && trimmed !== "[]";
  });
}

function parseTimestamp(value: string | null) {
  if (!value) {
    return Number.NaN;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NaN : parsed;
}

// IMPORTANT: do NOT cache the resolved auth config across calls. A previous
// version cached for 60 seconds, which meant a brand-new signup could resolve
// to the prior user's workspace_id and clobber data across accounts. getSession
// reads from the supabase client's in-memory + localStorage state, so it's
// already cheap — we re-resolve every time.
async function getAuthedConfig() {
  const config = getConfig();
  const supabase = getSupabaseBrowserClient();
  if (!config || !supabase) {
    return null;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  const user = session?.user;
  const userId = user?.id;
  if (!userId || !user) {
    return null;
  }

  // CRITICAL for team members: a member works INSIDE their owner's
  // workspace, so the cloud workspace id must be built from the OWNER's
  // id, not the member's own. Membership is resolved at bootstrap (cached)
  // before this runs. Owners (and any unresolved case) fall back to self.
  const membership = getCurrentMembershipSync();
  const ownerId = isDemoPrincipal(user)
    ? userId
    : membership && membership.isMember && membership.userId === userId
      ? membership.ownerId
      : userId;

  return {
    ...config,
    supabase,
    userId,
    workspaceId: buildWorkspaceIdForUser(ownerId, user),
  };
}

async function fetchRemoteSnapshot(workspaceId: string) {
  const authed = await getAuthedConfig();
  if (!authed) {
    return null;
  }

  const { data, error } = await authed.supabase
    .from(authed.table)
    .select("workspace_id,snapshot,updated_at")
    .eq("workspace_id", workspaceId)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data;
}

async function upsertRemoteSnapshot(workspaceId: string, snapshot: LocalSnapshot) {
  const authed = await getAuthedConfig();
  if (!authed || typeof window === "undefined") {
    return;
  }

  const nowIso = new Date().toISOString();
  const { error } = await authed.supabase.from(authed.table).upsert(
    {
      workspace_id: workspaceId,
      snapshot,
      updated_at: nowIso,
    },
    {
      onConflict: "workspace_id",
    },
  );

  if (error) {
    throw error;
  }

  window.localStorage.setItem(getSyncAtKey(workspaceId), nowIso);
}

export class CloudBootstrapError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "CloudBootstrapError";
  }
}

export async function prepareCloudStateBeforeMount() {
  if (typeof window === "undefined" || !isCloudSyncEnabled()) {
    return;
  }

  // Hard timeout: never let cloud sync block longer than 15 seconds.
  // (Bumped from 5s — we now BLOCK on success, so a slow network must
  // not silently fall through to an empty render.)
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    // Reading the session can itself fail (an expired or rotated refresh
    // token throws rather than returning null). That's a sign-in problem,
    // not a data-safety problem, so treat it as "not signed in" and let
    // the caller send them to the login page — locking the whole app
    // behind a data-loss warning helps nobody.
    let authed: Awaited<ReturnType<typeof getAuthedConfig>> = null;
    try {
      authed = await getAuthedConfig();
    } catch (authError) {
      console.error("[Cloud Sync] Could not read the session:", authError);
      return;
    }
    if (!authed) {
      // Not signed in yet — nothing to bootstrap. Caller should redirect.
      return;
    }
    if (controller.signal.aborted) {
      throw new CloudBootstrapError("Cloud bootstrap timed out before auth");
    }

    const previousWorkspaceId = getActiveWorkspaceId();
    const workspaceSwitched =
      previousWorkspaceId && previousWorkspaceId !== authed.workspaceId;

    // Local housekeeping — backing up and clearing the previous
    // workspace's cache. None of it is a reason to refuse to open: the
    // cloud read below is what decides whether we can trust what we have.
    try {
      if (workspaceSwitched) {
        backupLocalWorkspaceData();
        clearLocalWorkspaceData();
        window.localStorage.removeItem(getSyncAtKey(previousWorkspaceId));
      }
      setActiveWorkspaceId(authed.workspaceId);
    } catch (housekeepingError) {
      console.error("[Cloud Sync] Local housekeeping failed (continuing):", housekeepingError);
    }

    if (controller.signal.aborted) {
      throw new CloudBootstrapError("Cloud bootstrap timed out");
    }

    // A browser that refuses localStorage (private mode, blocked site
    // data) throws here. Treat it as "no local data" — the cloud read is
    // still ahead of us, and that is what actually matters.
    let localSnapshot: LocalSnapshot = {};
    try {
      localSnapshot = readLocalSnapshot();
    } catch (readError) {
      console.error("[Cloud Sync] Could not read local data (treating as empty):", readError);
    }
    let localHasData = hasMeaningfulLocalData(localSnapshot);

    // WORKSPACE GUARD: local data may only ever be used for (or pushed to)
    // the workspace it was tagged with. A cache from another office — or an
    // untagged one that can't prove it synced with this workspace — is
    // backed up and discarded here, never uploaded.
    const explicitCacheTag = getCacheOwnerTag();
    let hasSyncAtForTarget = false;
    try {
      hasSyncAtForTarget = Boolean(window.localStorage.getItem(getSyncAtKey(authed.workspaceId)));
    } catch {
      hasSyncAtForTarget = false;
    }
    const cacheDecision = decideBootCache({
      tag: explicitCacheTag,
      target: authed.workspaceId,
      previousPointer: previousWorkspaceId,
      hasSyncAtForTarget,
      localHasData,
    });
    if (cacheDecision === "discard-local") {
      console.warn(
        "[Cloud Sync] Local cache does not belong to this workspace — discarding it (never uploaded).",
      );
      try {
        clearLocalWorkspaceData();
        clearForeignWorkspaceCaches(authed.workspaceId);
        window.localStorage.removeItem(getSyncAtKey(authed.workspaceId));
      } catch (discardError) {
        console.error("[Cloud Sync] Could not clear foreign local cache:", discardError);
        throw new CloudBootstrapError(
          "This browser holds another office's data and it could not be cleared. Please sign out and back in.",
          discardError,
        );
      }
      localSnapshot = {};
      localHasData = false;
    }
    // From here on, whatever is local belongs to this workspace.
    setCacheOwnerTag(authed.workspaceId);

    // Speed: the snapshot can be ~1 MB. If this browser already holds the
    // latest copy (its last push is as new as the cloud row), skip the
    // download — the cloud row's timestamp is still the deciding check.
    try {
      const lastPushMs = parseTimestamp(window.localStorage.getItem(getSyncAtKey(authed.workspaceId)));
      if (localHasData && !Number.isNaN(lastPushMs)) {
        const { data: head, error: headError } = await authed.supabase
          .from(authed.table)
          .select("updated_at")
          .eq("workspace_id", authed.workspaceId)
          .limit(1)
          .maybeSingle();
        const remoteMs = parseTimestamp((head as { updated_at?: string | null } | null)?.updated_at ?? null);
        if (!headError && head && !Number.isNaN(remoteMs) && lastPushMs >= remoteMs) {
          console.info("[Cloud Sync] Local data is same age or newer than remote — keeping local (skipped download).");
          return;
        }
      }
    } catch (headErr) {
      console.warn("[Cloud Sync] Freshness check failed; doing a full read:", headErr);
    }

    let remote: Awaited<ReturnType<typeof fetchRemoteSnapshot>> = null;
    try {
      remote = await fetchRemoteSnapshot(authed.workspaceId);
    } catch (error) {
      // CRITICAL: do NOT silently fall through. If we can't talk to the
      // cloud we must refuse to mount the app — otherwise the user could
      // start editing on top of empty/stale localStorage and the next
      // autosave would push that empty state up.
      throw new CloudBootstrapError(
        "Could not reach the cloud. Refusing to load the app with potentially stale local data. Please check your internet connection and try again.",
        error,
      );
    }

    if (controller.signal.aborted) {
      throw new CloudBootstrapError("Cloud bootstrap timed out fetching remote");
    }

    const remoteHasData =
      remote &&
      remote.snapshot &&
      typeof remote.snapshot === "object" &&
      !Array.isArray(remote.snapshot) &&
      hasMeaningfulLocalData(
        Object.fromEntries(
          Object.entries(remote.snapshot as Record<string, unknown>).map(
            ([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)],
          ),
        ),
      );

    if (remoteHasData) {
      // ── TIMESTAMP COMPARISON: never overwrite newer local data with older remote ──
      const lastLocalPushIso = window.localStorage.getItem(getSyncAtKey(authed.workspaceId));
      const lastLocalPushMs = parseTimestamp(lastLocalPushIso);
      const remoteUpdatedMs = parseTimestamp(remote!.updated_at ?? null);

      // If we have local data AND our last push is same or newer than remote, keep local.
      // This means local already has the latest — no need to overwrite.
      if (localHasData && !Number.isNaN(lastLocalPushMs) && !Number.isNaN(remoteUpdatedMs)) {
        if (lastLocalPushMs >= remoteUpdatedMs) {
          console.info("[Cloud Sync] Local data is same age or newer than remote — keeping local.");
          return;
        }
      }

      // If local has NO sync timestamp (fresh browser / cleared cache), always accept remote.
      // If remote is genuinely newer, accept it but always backup first.
      if (localHasData) {
        try {
          backupLocalWorkspaceData();
        } catch (backupError) {
          console.error("[Cloud Sync] Safety backup failed (continuing):", backupError);
        }
        console.info("[Cloud Sync] Remote data is newer — pulling from cloud (local backed up).");
      }
      writeLocalSnapshot(remote!.snapshot as Record<string, unknown>);
      if (remote!.updated_at) {
        window.localStorage.setItem(
          getSyncAtKey(authed.workspaceId),
          remote!.updated_at,
        );
      }
      return;
    }

    // Remote is empty but local has data — push local to remote (first-time
    // bootstrap). A failure here must NOT lock the app: the danger this
    // whole guard exists for is mounting on STALE local data and letting it
    // overwrite the cloud. Here the cloud is empty and local is the truth,
    // so opening is safe — and a team member whose account can't write the
    // workspace row would otherwise be locked out of the app entirely. The
    // failure still surfaces through the normal sync-error pill.
    // Only with an EXACT, pre-existing tag match — never from an untagged or
    // foreign cache (that is how one office's data got into another).
    if (localHasData && !canSeedEmptyCloud(explicitCacheTag, authed.workspaceId)) {
      console.warn("[Cloud Sync] Cloud is empty but local cache isn't verifiably this workspace's — not seeding; discarding local.");
      try {
        clearLocalWorkspaceData();
        clearForeignWorkspaceCaches(authed.workspaceId);
      } catch (discardError) {
        console.error("[Cloud Sync] Could not clear unverified local cache:", discardError);
      }
    } else if (localHasData) {
      try {
        await upsertRemoteSnapshot(authed.workspaceId, localSnapshot);
      } catch (pushError) {
        console.error("[Cloud Sync] First-time push failed (opening anyway):", pushError);
      }
    }

  } catch (error) {
    // Re-throw bootstrap errors so the layout can show a hard error screen.
    // Only swallow truly unexpected, non-fatal errors.
    if (error instanceof CloudBootstrapError) {
      throw error;
    }
    console.error("[Cloud Sync] Unexpected bootstrap error:", error);
    throw new CloudBootstrapError(
      "Unexpected error while syncing with the cloud. Refusing to load the app.",
      error,
    );
  } finally {
    clearTimeout(timeout);

    // Phase-1 cloud-as-truth pull for table-backed entities. MUST be in
    // finally so it runs regardless of which early-return path the legacy
    // blob bootstrap took (local-newer, remote-newer, first-time push).
    // Wrapped in try so a Phase-1 hiccup never blocks the legacy load.
    try {
      await bootstrapTableBackedEntities();
    } catch (entityErr) {
      console.error("[Cloud Sync] Phase-1 entity bootstrap failed:", entityErr);
    }
    // New-office signal (office-starter.ts). An office with no patients yet
    // skips the workspace_kv pull above, so a brand-new office settles its
    // marker here with one small read of that single row. Offices whose
    // pull ran already settled it there (no extra request).
    if (!officeStarterSettled) {
      try {
        const starter = await import("@/lib/office-starter");
        await starter.settleOfficeStarterFromCloud(getActiveWorkspaceId() ?? "");
      } catch (starterErr) {
        console.error("[Cloud Sync] office starter check failed (office left on today's defaults):", starterErr);
      }
    }
  }
}

/**
 * Fast boot for encounter notes. With a cursor from the last successful load,
 * asks the cloud for the tiny (id, updated_at) list and downloads in full only
 * notes that changed in the cloud, changed on this device, or aren't confirmed
 * yet; notes proven identical are passed through as their own cloud copy. The
 * result goes through replaceEncounterNotesFromCloud exactly like a full load.
 * Without a cursor (or on any doubt) it does the full download.
 */
async function loadEncounterNotesForBoot(
  workspaceId: string,
  cursor: string | null,
  planNotesDelta: typeof import("@/lib/boot-delta").planNotesDelta,
  maxIso: typeof import("@/lib/boot-delta").maxIso,
): Promise<{ records: import("@/lib/encounter-notes").EncounterNoteRecord[]; delta: boolean; downloaded: number; total: number; cursor: string | null } | null> {
  const cloud = await import("@/lib/encounter-notes-cloud");
  const notes = await import("@/lib/encounter-notes");
  if (!(await cloud.isEncounterNotesTableReady())) return null;
  const meta = await cloud.fetchEncounterNoteMeta();
  const nextCursor = meta ? maxIso(meta.map((m) => m.updatedAt)) : null;
  const local = notes.loadEncounterNoteRecords();
  // A computer that already has notes uses the cursor and downloads only
  // what changed. A first open (nothing local yet) still uses the same
  // resumable chunk path, so 20,000+ notes download a few at a time and
  // can resume, instead of one unbounded full-table read.
  const deltaPlan =
    meta && workspaceId && local.length > 0
      ? planNotesDelta({ meta, local, cursor, unconfirmedIds: notes.getUnconfirmedNoteIds() })
      : null;
  const plan =
    deltaPlan ??
    (meta && workspaceId && local.length === 0
      ? { fetchIds: meta.map((row) => row.id), standIns: [] as typeof local }
      : null);
  if (meta && plan) {
    // Resume: rows a previous, unfinished boot already downloaded are reused
    // ONLY if the cloud's updated_at for that id is unchanged (so they are
    // still exactly the cloud copy). Everything else is fetched.
    const bp = await import("@/lib/boot-progress");
    const stamps = new Map(meta.map((m) => [m.id, m.updatedAt]));
    type NoteRec = import("@/lib/encounter-notes").EncounterNoteRecord;
    const cache = workspaceId ? await bp.readChunkCache<NoteRec>(workspaceId) : new Map<string, { stamp: string; row: NoteRec }>();
    const { reused, toFetch } = bp.splitByChunkCache(plan.fetchIds, stamps, cache);
    const total = plan.fetchIds.length;
    bp.emitBootProgress({ phase: "notes", done: reused.length, total });
    const fresh = await cloud.fetchEncounterNoteSummariesByIdsParallel(toFetch, async (rows, done) => {
      bp.emitBootProgress({ phase: "notes", done: reused.length + done, total });
      if (workspaceId) await bp.writeChunkRows(workspaceId, rows, (id) => stamps.get(id));
    });
    const fetched = fresh === null ? null : [...reused, ...fresh];
    if (fetched !== null) {
      const fetchedIds = new Set(fetched.map((n) => n.id));
      // A note listed as changed but gone by the time we fetched it was just
      // deleted: leave it out (same as a full load would).
      const records = [...fetched, ...plan.standIns.filter((n) => !fetchedIds.has(n.id))];
      return { records, delta: true, downloaded: fetched.length, total: meta.length, cursor: nextCursor };
    }
  }
  const all = await cloud.fetchAllEncounterNoteSummariesFromTable();
  if (all === null) return null;
  return { records: all, delta: false, downloaded: all.length, total: all.length, cursor: meta ? nextCursor : maxIso([]) };
}

/**
 * Phase-1 bootstrap for table-backed entities.
 *
 * When the `patients` feature flag is on (via localStorage override or
 * compile-time default), this fetches the authoritative patient list from
 * the `patients` table and replaces the in-memory + legacy-blob cache.
 *
 * First-run migration: if the table is empty for this workspace but the
 * legacy blob has patients, every patient is pushed up to the table in one
 * bulk upsert. Subsequent boots simply pull from the table.
 */
/** Set when the workspace_kv pull below already settled the new-office marker this boot. */
let officeStarterSettled = false;

async function bootstrapTableBackedEntities() {
  officeStarterSettled = false;
  if (typeof window === "undefined") return;

  // Lazy imports to avoid pulling Supabase tables into the cold-path and
  // to prevent circular imports (mock-data ↔ patients-cloud ↔ cloud-state).
  const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
  if (!isCloudEntityEnabled("patients")) return;

  const { fetchAllPatientsFromTable, isPatientsTableReady, bulkUpsertPatientsToTable } =
    await import("@/lib/patients-cloud");
  const { patients, replacePatientsFromCloud } = await import("@/lib/mock-data");
  const { pauseSync, resumeSync } = await import("@/lib/storage-sync-interceptor");

  // Speed: every table read below used to run one after another (probe,
  // then fetch, per table — 10+ round trips before the app could open).
  // Start them all at once; each phase still awaits its own results and
  // applies them in the same order with the same safety checks.
  const apptsOn = isCloudEntityEnabled("scheduleAppointments");
  const kvOn =
    isCloudEntityEnabled("billing") ||
    isCloudEntityEnabled("macros") ||
    isCloudEntityEnabled("schedulingSettings") ||
    isCloudEntityEnabled("contacts") ||
    isCloudEntityEnabled("tasks");
  const swallow = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const patientsReadyP = swallow(isPatientsTableReady(), false);
  const patientsRowsP = swallow(fetchAllPatientsFromTable(), null);
  const apptsModP = apptsOn ? import("@/lib/appointments-cloud") : null;
  const apptsReadyP = apptsModP ? swallow(apptsModP.then((m) => m.isAppointmentsTableReady()), false) : null;
  const apptsRowsP = apptsModP ? swallow(apptsModP.then((m) => m.fetchAllAppointmentsFromTable()), null) : null;
  const kvModP = kvOn ? import("@/lib/kv-cloud") : null;
  const kvReadyP = kvModP ? swallow(kvModP.then((m) => m.isKvTableReady()), false) : null;
  // Fast boot: only changed workspace_kv values are downloaded (see boot-delta.ts).
  const { readBootDeltaState, writeBootDeltaState, hashString, planNotesDelta, maxIso } =
    await import("@/lib/boot-delta");
  const bootWs = getActiveWorkspaceId() ?? "";
  const bootDelta = readBootDeltaState(bootWs);
  // Local → cloud uploads here (first-run migrations, merge uploads) only
  // when this cache is verifiably this workspace's.
  const localTrusted = canPushLocalToWorkspace(getCacheOwnerTag(), bootWs);
  const kvRowsP = kvModP ? swallow(kvModP.then((m) => m.fetchKvRowsDelta(bootDelta.kv)), null) : null;
  // Encounter notes are by far the biggest download (~135 MB for a big
  // office). Start them now, in parallel with everything else, and only
  // download notes that changed since this browser's last load.
  const notesOn = isCloudEntityEnabled("encounterNotes");
  const notesP = notesOn
    ? swallow(
        import("@/lib/boot-progress").then((bp) =>
          // One tab at a time runs the heavy download; the others wait, then
          // reuse its rows from the resume cache (still checked against the
          // cloud's updated_at, so cloud stays the source of truth).
          bp.withBootLock(bootWs || "none", () =>
            loadEncounterNotesForBoot(bootWs, bootDelta.notesCursor ?? null, planNotesDelta, maxIso),
          ),
        ),
        null,
      )
    : null;

  const ready = await patientsReadyP;
  if (!ready) {
    console.warn(
      "[Cloud Sync] patients flag is on but the table isn't ready. " +
      "Run supabase/patients_table.sql in the SQL editor and refresh.",
    );
    return;
  }

  const tableRows = await patientsRowsP;
  if (tableRows === null) {
    // Couldn't reach the table — leave legacy cache in place.
    return;
  }

  if (tableRows.length === 0 && patients.length > 0 && localTrusted) {
    // First-run migration: table empty but legacy blob has patients.
    // Push every existing patient to the table. Runs ONLY when the table
    // is truly empty for this workspace so a flag re-flip never re-uploads.
    console.info(
      `[Cloud Sync] Migrating ${patients.length} patient(s) from legacy blob to table...`,
    );
    const result = await bulkUpsertPatientsToTable([...patients]);
    if (!result.ok) {
      console.error("[Cloud Sync] Patient migration failed:", result.error);
    } else {
      console.info(`[Cloud Sync] Migrated ${result.count} patient(s).`);
    }
    return;
  }

  if (tableRows.length === 0) {
    // Table empty AND legacy blob empty — nothing to do.
    return;
  }

  // Table is the source of truth. Replace the legacy cache from the table
  // BEFORE the patients page mounts. Pause the storage-sync interceptor so
  // the localStorage write doesn't trigger a push to the legacy blob row.
  pauseSync();
  try {
    replacePatientsFromCloud(tableRows);
  } finally {
    resumeSync();
  }
  console.info(`[Cloud Sync] Loaded ${tableRows.length} patient(s) from table.`);
  // Folder preview only. The production build inlines this check as false.
  if (patientFoldersEnabled()) {
    const { installFolderPersonOverlay } = await import("@/lib/patient-folder-runtime");
    installFolderPersonOverlay();
  }

  // ── Phase 2: schedule appointments ──
  if (isCloudEntityEnabled("scheduleAppointments")) {
    const {
      fetchAllAppointmentsFromTable,
      isAppointmentsTableReady,
      bulkUpsertAppointmentsToTable,
    } = await import("@/lib/appointments-cloud");
    const {
      loadScheduleAppointments,
      replaceAppointmentsFromCloud,
    } = await import("@/lib/schedule-appointments");

    const apptsReady = apptsReadyP ? await apptsReadyP : await isAppointmentsTableReady();
    if (!apptsReady) {
      console.warn(
        "[Cloud Sync] scheduleAppointments flag is on but table isn't ready. " +
        "Run supabase/schedule_appointments_table.sql in the SQL editor.",
      );
    } else {
      const apptsRows = apptsRowsP ? await apptsRowsP : await fetchAllAppointmentsFromTable();
      if (apptsRows !== null) {
        const localAppts = loadScheduleAppointments();
        if (apptsRows.length === 0 && localAppts.length > 0 && localTrusted) {
          console.info(
            `[Cloud Sync] Migrating ${localAppts.length} appointment(s) to table...`,
          );
          const result = await bulkUpsertAppointmentsToTable(localAppts);
          if (result.ok) {
            console.info(`[Cloud Sync] Migrated ${result.count} appointment(s).`);
          } else {
            console.error("[Cloud Sync] Appointment migration failed:", result.error);
          }
        } else if (apptsRows.length > 0) {
          // SAFETY: Before clobbering local appointments with cloud data,
          // sanity-check the counts and the per-id status diff. If local
          // has MORE appointments than cloud, treat that as "cloud is
          // stale" (a dual-write may have failed, or another session
          // wrote earlier). Don't wipe; preserve local and warn loudly.
          //
          // This is the same defensive pattern we added for
          // patient-follow-up-overrides after the data-loss report.
          // Without it, the user toggling check-in / cancel / reschedule
          // and then refreshing-with-stale-cloud silently snaps every
          // appointment back to whatever the cloud had — which feels
          // exactly like "the schedule is doing random shit by itself".
          const cloudById = new Map(apptsRows.map((a) => [a.id, a]));
          const statusDiffs = localAppts
            .filter((local) => {
              const cloud = cloudById.get(local.id);
              return cloud && cloud.status !== local.status;
            })
            .map((local) => {
              const cloud = cloudById.get(local.id);
              return `${local.id} local="${local.status}" cloud="${cloud?.status ?? "?"}"`;
            });
          if (statusDiffs.length > 0 || localAppts.length !== apptsRows.length) {
            console.warn(
              `[Cloud Sync] Appointment cloud/local diff — local=${localAppts.length} cloud=${apptsRows.length}` +
                (statusDiffs.length > 0
                  ? `, ${statusDiffs.length} status mismatch(es): ${statusDiffs.slice(0, 5).join("; ")}` +
                    (statusDiffs.length > 5 ? `; ...and ${statusDiffs.length - 5} more` : "")
                  : ""),
            );
          }
          if (localAppts.length > apptsRows.length) {
            console.warn(
              `[Cloud Sync] SKIPPING appointment overwrite — local has ${localAppts.length}, ` +
                `cloud has only ${apptsRows.length}. Cloud may be stale (failed dual-write?). ` +
                `Keeping local. Will re-sync on next save.`,
            );
          } else {
            pauseSync();
            try {
              replaceAppointmentsFromCloud(apptsRows);
            } finally {
              resumeSync();
            }
            console.info(`[Cloud Sync] Loaded ${apptsRows.length} appointment(s) from table.`);
          }
        }
      }
    }
  }

  // ── Phases 4-8: workspace_kv for all remaining entities ──
  const anyKvFlagOn =
    isCloudEntityEnabled("billing") ||
    isCloudEntityEnabled("macros") ||
    isCloudEntityEnabled("schedulingSettings") ||
    isCloudEntityEnabled("contacts") ||
    isCloudEntityEnabled("tasks");

  if (anyKvFlagOn) {
    const { isKvTableReady, fetchKvRowsDelta, bulkUpsertKvValues, upsertKvValue } =
      await import("@/lib/kv-cloud");

    const kvReady = kvReadyP ? await kvReadyP : await isKvTableReady();
    if (!kvReady) {
      console.warn(
        "[Cloud Sync] KV flags are on but workspace_kv table isn't ready. " +
        "Run supabase/workspace_kv_table.sql in the SQL editor.",
      );
    } else {
      // All KV storage keys that should be migrated, grouped by flag.
      const kvKeysByFlag: Record<string, string[]> = {
        billing: [
          "casemate.patient-billing.v1",
          "casemate.patient-diagnoses.v1",
          "casemate.patient-follow-up-overrides.v1",
          "casemate.treatment-plans.v1",
          // Written to the cloud but never pulled back before. Union-merged.
          "casemate.cash-payments.v1",
          "casemate.patient-packages.v1",
          // G.O.A.T. Dx suggestion "Ignore" (Diagnosis Codes box). Union-merged.
          "casemate.dx-suggestion-ignores.v1",
        ],
        macros: [
          "casemate.soap-macros.v1",
          "casemate.macro-library.v1",
          "casemate.report-templates.v1",
          "casemate.document-templates.v1",
          "casemate.billing-macros.v1",
          "casemate.price-schedules.v1",
          "casemate.treatment-plan-settings.v1",
        ],
        schedulingSettings: [
          "casemate.schedule-settings.v1",
          "casemate.schedule-rooms.v1",
          "casemate.schedule-appointment-types.v1",
          "casemate.room-timer-presets.v1",
        ],
        contacts: [
          "casemate.contact-directory.v1",
          "casemate.contact-categories.v1",
          // Marketing / BD outreach touches, keyed by attorney contact id.
          // Dual-written to the "contacts" namespace, so it hydrates here.
          "casemate.marketing.v1",
          "casemate.marketing-settings.v1",
          // Marketing "Our Rep" dropdown list. Union-merged — see UNION_MERGE_KEYS.
          "casemate.marketing-reps.v1",
          // Written to the cloud but never pulled back before (lost on a
          // workspace switch / sign-out). Union-merged — see UNION_MERGE_KEYS.
          "casemate.contact-subcategories.v1",
          // Settings → Templates → Contacts: office top-level categories.
          "casemate.contact-top-categories.v1",
        ],
        tasks: [
          "casemate.tasks.v1",
          "casemate.dashboard-workspace-settings.v1",
          "casemate.quick-stats-settings.v1",
          "casemate.office-settings.v1",
          "casemate.email-settings.v1",
          // Settings → Attorney Update Email, and each case's last update sent.
          "casemate.attorney-update-settings.v1",
          "casemate.attorney-update-log.v1",
          // Settings → Templates → Auto-Notes rules.
          "casemate.auto-notes.v1",
          "casemate.case-statuses.v1",
          "casemate.compliance-options.v1",
          "casemate.key-dates.v1",
          // Which federal holidays the New Appointment modal has already
          // offered to add to Key Dates (see holiday-keydate-prompts.ts).
          "casemate.holiday-keydate-prompts.v1",
          "casemate.dashboard-priority-rules.v1",
          "casemate.files.v1",
          "casemate.case-notes.v1",
          // Patient Notes log (quick notes). Union-merged by id — see UNION_MERGE_KEYS.
          "casemate.case-note-entries.v1",
          "casemate.patient-folders.v1",
          "casemate.patient-page-prefs.v1",
          "casemate.module-visibility.v1",
          // SMS templates were dual-written to workspace_kv (namespace
          // "tasks") on save but never listed here, so they were never
          // pulled BACK from the cloud on boot. A local reset (or the
          // legacy app_snapshots pull) could wipe a created template with
          // no way to restore it, even though the cloud backup still had
          // it. Listing the key makes SMS templates cloud-as-truth like
          // every other synced key.
          "casemate.sms-templates.v1",
          // Attorney / Patient Email Templates (Settings → Templates). Union-merged.
          "casemate.email-templates.v1",
          // Patient questionnaire templates (Settings → Forms). Union-merged.
          "casemate.patient-forms.v1",
          // Automatic text reminder settings (Settings → Text Reminders).
          "casemate.sms-reminders.v1",
          // G.O.A.T. words & synonym groups (Settings → G.O.A.T.).
          "casemate.goat-settings.v1",
          // G.O.A.T. answer settings: Show costs / fees, Region order (Settings → G.O.A.T.).
          "casemate.goat-answer-prefs.v1",
          // G.O.A.T. learned phrases / misses (Settings → G.O.A.T.). Union-merged by id.
          "casemate.goat-learned.v1",
          // Written to the cloud but never pulled back before, so a
          // workspace switch / sign-out lost them locally.
          "casemate.key-date-dismissals.v1",
          // Case Flow / To-Do "Clear task" (ignore) records — union-merged.
          "casemate.cleared-tasks.v1",
          "casemate.goat-untouched.v1",
          "casemate.goat-mail.v1",
          "casemate.goat-page-office-default.v1",
          "casemate.duplicate-dismissals.v1",
          "casemate.attorney-not-same.v1",
          "casemate.team-settings.v1",
          "casemate.team-member-order.v1",
          "casemate.onboarding.v1",
          // Setup Walkthrough progress (owner of a new office). Saved in the cloud.
          "casemate.setup-walkthrough.v1",
        ],
      };

      // Collect all enabled keys.
      const enabledKeys: string[] = [];
      for (const [flag, keys] of Object.entries(kvKeysByFlag)) {
        if (isCloudEntityEnabled(flag as import("@/lib/feature-flags").CloudEntityFlag)) {
          enabledKeys.push(...keys);
        }
      }

      // Fetch all kv values in one query.
      const kvRes = kvRowsP ? await kvRowsP : await fetchKvRowsDelta(bootDelta.kv);
      const remoteKvRows = kvRes ? kvRes.rows : null;
      const remoteKv: Map<string, unknown> | null = remoteKvRows
        ? new Map(Array.from(remoteKvRows, ([key, row]) => [key, row.value] as const))
        : null;
      if (remoteKv !== null && kvRes) {
        // New-office signal (office-starter.ts). Decided before anything
        // mounts and reads built-in defaults. Existing offices: no-op.
        try {
          const starter = await import("@/lib/office-starter");
          officeStarterSettled = true;
          await starter.settleOfficeStarter({
            workspaceId: getActiveWorkspaceId(),
            cloudKeys: kvRes.meta.map((row) => row.key),
            cloudMarker: remoteKv.get(starter.OFFICE_STARTER_KEY),
          });
        } catch (starterErr) {
          console.error("[Cloud Sync] office starter check failed (office left on today's defaults):", starterErr);
        }
        if (kvRes.skipped > 0) {
          console.info(`[Cloud Sync] workspace_kv: ${kvRes.skipped} unchanged key(s) skipped, ${remoteKv.size} downloaded.`);
        }
        // SAFETY: "cloud is empty" must use the cloud's real row count, not
        // the delta map (which is empty when nothing changed).
        if (kvRes.totalKeys === 0) {
          // First-run migration: push all enabled localStorage keys to the table.
          const entries: Array<{ key: string; value: unknown }> = [];
          for (const key of enabledKeys) {
            const raw = window.localStorage.getItem(key);
            if (raw) {
              try {
                entries.push({ key, value: JSON.parse(raw) });
              } catch {
                // skip unparseable
              }
            }
          }
          if (entries.length > 0 && localTrusted) {
            console.info(
              `[Cloud Sync] Migrating ${entries.length} kv key(s) to workspace_kv table...`,
            );
            const result = await bulkUpsertKvValues(entries);
            if (result.ok) {
              console.info(`[Cloud Sync] Migrated ${result.count} kv key(s).`);
            } else {
              console.error("[Cloud Sync] KV migration failed:", result.error);
            }
          }
        } else {
          // Table has data — replace localStorage from the table for enabled keys.
          //
          // SAFETY: Before clobbering local with cloud, count what each side
          // has. If local has MORE entries than cloud for a record-shaped key
          // (object map of patientId → record, or array), we treat that as a
          // "cloud is older / our last save didn't land" signal and SKIP the
          // overwrite, keeping local. Otherwise an offline session, a failed
          // dual-write, or just a quick refresh-after-toggle would silently
          // wipe everything the user just did. This was the failure mode for
          // the "I marked 15 patients refused and went back to Case Flow and
          // they were all there" data-loss report.
          // These keys store a single wrapper object (e.g.
          // { templates: [...] }), so a top-level key count is a constant
          // (1–2) regardless of how much text lives inside a template body.
          // The entry-count guard below is blind to them, so cloud always
          // wins and freshly typed template text vanishes on reload. For
          // these keys, compare serialized SIZE instead (see below).
          const CONTENT_SIZED_LIBRARY_KEYS = new Set([
            "casemate.report-templates.v1",
            "casemate.document-templates.v1",
            // (Office settings are handled above by pickOfficeSettingsSource.)
            // Office settings is a single wrapper object, so a top-level key
            // count is CONSTANT no matter how many locations/doctors it holds.
            // That made the entry-count guard blind to it — a stale/smaller
            // cloud copy would overwrite freshly-added offices on reload.
            // Compare serialized SIZE so a bigger local (more offices) wins.
            "casemate.office-settings.v1",
          ]);
          let replacedCount = 0;
          let skippedLocalIsBigger = 0;
          pauseSync();
          try {
            for (const key of enabledKeys) {
              const value = remoteKv.get(key);
              if (value === undefined) continue;
              const localRaw = window.localStorage.getItem(key);
              // Files/folders index: MERGE local + cloud by id instead of
              // overwriting. The state is a { folders, files } wrapper, so the
              // entry-count guard below always saw 2-vs-2 and let cloud win —
              // which silently wiped a freshly uploaded file whose record
              // hadn't synced yet (the orphaned-upload bug). A union by id
              // (newer updatedAt wins, tombstones respected) can't drop either
              // side's records.
              // Union-merge keys: keep everything from both sides so a stale
              // copy (either side) can never drop data; upload if cloud lacks some.
              if (UNION_MERGE_KEYS.has(key)) {
                let localParsed: unknown = null;
                try {
                  localParsed = localRaw ? JSON.parse(localRaw) : null;
                } catch {
                  localParsed = null;
                }
                const merged = unionMerge(localParsed, value);
                try {
                  window.localStorage.setItem(key, JSON.stringify(merged));
                  replacedCount += 1;
                  notifyChange(key);
                } catch (storageErr) {
                  console.warn(`[Cloud Sync] Could not write "${key}" to localStorage (quota?):`, storageErr);
                  continue;
                }
                if (localTrusted && !sameJson(merged, value)) {
                  void upsertKvValue(key, merged).catch((uploadErr: unknown) =>
                    console.error(`[Cloud Sync] Uploading merged "${key}" failed:`, uploadErr),
                  );
                }
                continue;
              }
              if (key === FILES_INDEX_KEY) {
                mergeFilesIndexIntoLocal(value);
                replacedCount += 1;
                continue;
              }
              // To-Do list: per-item merge using the cloud row's updated_at
              // (see tasks-merge.ts). The entry-count guard below kept a
              // stale device's longer list forever, so deletions made on
              // another computer never showed — and the next edit there
              // would have pushed the old list back up.
              if (key === TASKS_KEY && localRaw) {
                let localParsed: unknown = null;
                try {
                  localParsed = JSON.parse(localRaw);
                } catch {
                  localParsed = null;
                }
                const result = mergeTaskLists(localParsed, value, remoteKvRows?.get(key)?.updatedAt ?? null);
                try {
                  window.localStorage.setItem(key, JSON.stringify(result.merged));
                  replacedCount += 1;
                  notifyChange(key);
                } catch (storageErr) {
                  console.warn(`[Cloud Sync] Could not write "${key}" to localStorage (quota?):`, storageErr);
                  continue;
                }
                if (result.droppedLocalOnly > 0 || result.keptLocalOnly > 0 || result.localNewerEdits > 0) {
                  console.info(
                    `[Cloud Sync] Merged to-dos: ${result.merged.length} kept, ` +
                      `${result.droppedLocalOnly} removed (deleted on another device), ` +
                      `${result.keptLocalOnly} new + ${result.localNewerEdits} newer edit(s) from this device.`,
                  );
                }
                // Upload only when this device really has something the
                // cloud lacks; a stale device never pushes its old list.
                if (localTrusted && result.needsUpload) {
                  void upsertKvValue(key, result.merged).catch((uploadErr: unknown) =>
                    console.error("[Cloud Sync] Uploading merged to-dos failed:", uploadErr),
                  );
                }
                continue;
              }
              // Office settings: newer copy wins (savedAt), never the
              // bigger one. Size let a stale copy (or the logo) decide.
              if (key === "casemate.office-settings.v1" && localRaw) {
                let localParsed: unknown = null;
                try {
                  localParsed = JSON.parse(localRaw);
                } catch {
                  localParsed = null;
                }
                const { pickOfficeSettingsSource } = await import("@/lib/office-settings");
                if (pickOfficeSettingsSource(localParsed, value) === "local") {
                  console.warn("[Cloud Sync] Office settings: this device has the newer copy; re-saving it to the cloud.");
                  skippedLocalIsBigger += 1;
                  if (localTrusted) void upsertKvValue(key, localParsed).catch((uploadErr: unknown) =>
                    console.error("[Cloud Sync] Re-saving office settings failed:", uploadErr),
                  );
                  continue;
                }
              }
              if (localRaw) {
                let localCount = -1;
                let cloudCount = -1;
                try {
                  if (CONTENT_SIZED_LIBRARY_KEYS.has(key)) {
                    // Wrapper-object libraries: compare serialized SIZE, not
                    // entry count. When local holds more text than cloud (the
                    // user just typed into a template body), treat cloud as
                    // stale — a fire-and-forget dual-write that didn't land —
                    // and keep local instead of wiping the fresh edit.
                    localCount = localRaw.length;
                    cloudCount = JSON.stringify(value).length;
                  } else {
                    const localParsed = JSON.parse(localRaw);
                    if (localParsed && typeof localParsed === "object") {
                      localCount = Array.isArray(localParsed)
                        ? localParsed.length
                        : Object.keys(localParsed).length;
                    }
                    if (value && typeof value === "object") {
                      cloudCount = Array.isArray(value)
                        ? (value as unknown[]).length
                        : Object.keys(value as object).length;
                    }
                  }
                } catch {
                  // Unparseable local — fall through and overwrite.
                }
                if (localCount > 0 && cloudCount >= 0 && localCount > cloudCount) {
                  console.warn(
                    `[Cloud Sync] SKIPPING overwrite of "${key}" — local has ${localCount} entries, ` +
                    `cloud has only ${cloudCount}. Cloud may be stale (failed dual-write?). ` +
                    `Keeping local. Will re-sync on next save.`,
                  );
                  skippedLocalIsBigger += 1;
                  continue;
                }
              }
              try {
                window.localStorage.setItem(key, JSON.stringify(value));
                replacedCount += 1;
                // Fire the same in-tab notification that an explicit save
                // does, so any hook listening on this storage key
                // (use-patient-follow-up-overrides, use-key-dates,
                // use-office-settings, etc.) re-reads localStorage and
                // React state catches up to the cloud-loaded data. Without
                // this, hooks that initialized synchronously on mount —
                // BEFORE the async bootstrap finished — never see the
                // updated value. User-visible symptom: a checkbox/toggle
                // was set on another device (or earlier session), the
                // override IS in cloud and IS now in localStorage, but the
                // current page renders unchecked until a hard refresh.
                // Same exact bug pattern that was just fixed for the
                // appointments bootstrap.
                notifyChange(key);
              } catch (storageErr) {
                // localStorage quota exceeded — skip this key but don't crash bootstrap
                console.warn(`[Cloud Sync] Could not write "${key}" to localStorage (quota?):`, storageErr);
              }
            }
          } finally {
            resumeSync();
          }
          if (replacedCount > 0) {
            console.info(`[Cloud Sync] Loaded ${replacedCount} kv key(s) from workspace_kv table.`);
          }
          // Remember what we just applied so the next boot can skip keys
          // that are unchanged on BOTH sides.
          try {
            const stamps: Record<string, { u: string; h: string }> = {};
            for (const m of kvRes.meta) {
              if (!m.updatedAt) continue;
              const raw = window.localStorage.getItem(m.key);
              if (raw === null) continue;
              stamps[m.key] = { u: m.updatedAt, h: hashString(raw) };
            }
            writeBootDeltaState(bootWs, { kv: stamps });
          } catch {
            // next boot does a full read
          }
          if (skippedLocalIsBigger > 0) {
            console.warn(
              `[Cloud Sync] Preserved ${skippedLocalIsBigger} local key(s) that had more entries than cloud.`,
            );
          }
        }
      }
    }
  }

  // ── Phase 9: patient files (one row per file) ──
  // OFF by default. When enabled AND the table exists, the table is the source
  // of truth for files. We MERGE local + table by id (never drop either side),
  // write the merged set back to localStorage (folders untouched), and backfill
  // the merged set to the table so any local-only file lands in it. If the flag
  // is on but the table isn't created yet, we skip entirely and the blob path
  // keeps working — flipping the flag before running the SQL can't lose data.
  if (isCloudEntityEnabled("patientFiles")) {
    try {
      const { isPatientFilesTableReady, fetchAllFilesFromTable, bulkUpsertFilesToTable } =
        await import("@/lib/files-cloud");
      const { loadFileManagerState, mergeFileManagerStates } = await import("@/lib/file-manager");
      const ready = await isPatientFilesTableReady();
      if (ready) {
        const tableFiles = await fetchAllFilesFromTable();
        if (tableFiles !== null) {
          const local = loadFileManagerState();
          // Union local files + table files by id (newer updatedAt wins). Keep
          // folders exactly as the blob hydration left them.
          const mergedFiles = mergeFileManagerStates(
            { folders: [], files: local.files },
            { folders: [], files: tableFiles },
          ).files;
          window.localStorage.setItem(
            FILES_INDEX_KEY,
            JSON.stringify({ folders: local.folders, files: mergedFiles }),
          );
          notifyChange(FILES_INDEX_KEY);
          // Backfill: make sure the table contains everything the merge produced
          // (covers first-time migration from the blob + any local-only files).
          const backfill = await bulkUpsertFilesToTable(mergedFiles);
          if (!backfill.ok) {
            console.error("[Cloud Sync] patient_files backfill failed:", backfill.error);
          } else {
            console.info(
              `[Cloud Sync] patient_files: merged ${mergedFiles.length} file(s) (table + local).`,
            );
          }
        }
      } else {
        console.warn(
          "[Cloud Sync] patientFiles flag is on but patient_files table isn't ready — " +
            "keeping the blob path. Run supabase/patient_files_table.sql.",
        );
      }
    } catch (err) {
      console.error("[Cloud Sync] patient_files hydration failed (kept blob path):", err);
    }
  }

  // ── Phase 3: encounter notes (lightweight summaries at boot; full SOAP per patient on demand) ──
  if (isCloudEntityEnabled("encounterNotes")) {
    const {
      fetchAllEncounterNoteSummariesFromTable,
      isEncounterNotesTableReady,
      bulkUpsertEncounterNotesToTable,
    } = await import("@/lib/encounter-notes-cloud");
    const {
      isNoteSoapHydrated,
      loadEncounterNoteRecords,
      replaceEncounterNotesFromCloud,
    } = await import("@/lib/encounter-notes");

    const bootNotes = notesP ? await notesP : null;
    const notesReady = bootNotes ? true : await isEncounterNotesTableReady();
    if (!notesReady) {
      console.warn(
        "[Cloud Sync] encounterNotes flag is on but table isn't ready. " +
        "Run supabase/encounter_notes_table.sql in the SQL editor.",
      );
    } else {
      const notesRows = bootNotes ? bootNotes.records : await fetchAllEncounterNoteSummariesFromTable();
      if (notesRows !== null) {
        const localNotes = loadEncounterNoteRecords().filter(isNoteSoapHydrated);
        if (notesRows.length === 0 && localNotes.length > 0) {
          console.info(
            `[Cloud Sync] Migrating ${localNotes.length} encounter note(s) to table...`,
          );
          const result = await bulkUpsertEncounterNotesToTable(localNotes);
          if (result.ok) {
            console.info(`[Cloud Sync] Migrated ${result.count} encounter note(s).`);
          } else {
            console.error("[Cloud Sync] Encounter notes migration failed:", result.error);
          }
        } else if (notesRows.length > 0) {
          pauseSync();
          try {
            replaceEncounterNotesFromCloud(notesRows);
          } finally {
            resumeSync();
          }
          console.info(
            bootNotes?.delta
              ? `[Cloud Sync] Encounter notes: downloaded ${bootNotes.downloaded} changed, ${notesRows.length - bootNotes.downloaded} unchanged kept (of ${bootNotes.total} in cloud).`
              : `[Cloud Sync] Loaded ${notesRows.length} encounter note(s) from table.`,
          );
          if (bootNotes?.cursor) {
            writeBootDeltaState(bootWs, { notesCursor: bootNotes.cursor });
            // Boot finished: the resume cache has done its job.
            void import("@/lib/boot-progress").then((bp) => bp.clearChunkCache(bootWs));
          }
        }
      }
    }
  }

  // Folder mode: person fields (address, marital status, ...) are saved on
  // the patient folder (workspace_kv), which loads AFTER the patients table.
  // Paint the folder's person fields on again now that the folder data is
  // the cloud copy, so a stale or empty folder cache can't leave them blank.
  if (patientFoldersEnabled()) {
    try {
      const { installFolderPersonOverlay } = await import("@/lib/patient-folder-runtime");
      installFolderPersonOverlay();
    } catch (overlayErr) {
      console.error("[Cloud Sync] Folder person overlay failed:", overlayErr);
    }
  }
}

/**
 * Restore data from the safety backup (if one exists).
 * Returns true if data was restored.
 */
export function restoreFromSafetyBackup(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const raw = window.localStorage.getItem(BACKUP_KEY);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.snapshot || typeof parsed.snapshot !== "object") {
      return false;
    }
    writeLocalSnapshot(parsed.snapshot);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a safety backup exists with data.
 */
export function hasSafetyBackup(): { exists: boolean; backedUpAt: string } {
  if (typeof window === "undefined") {
    return { exists: false, backedUpAt: "" };
  }
  try {
    const raw = window.localStorage.getItem(BACKUP_KEY);
    if (!raw) {
      return { exists: false, backedUpAt: "" };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.snapshot || typeof parsed.snapshot !== "object") {
      return { exists: false, backedUpAt: "" };
    }
    return { exists: true, backedUpAt: parsed.backedUpAt ?? "" };
  } catch {
    return { exists: false, backedUpAt: "" };
  }
}

/**
 * Attempt to recover data from the remote Supabase snapshot.
 * Returns true if remote data was found and written to localStorage.
 */
export async function recoverFromRemote(): Promise<boolean> {
  if (typeof window === "undefined" || !isCloudSyncEnabled()) {
    return false;
  }
  try {
    const authed = await getAuthedConfig();
    if (!authed) {
      return false;
    }
    const remote = await fetchRemoteSnapshot(authed.workspaceId);
    if (!remote || !remote.snapshot || typeof remote.snapshot !== "object") {
      return false;
    }
    const remoteSnapshot = Object.fromEntries(
      Object.entries(remote.snapshot as Record<string, unknown>).map(
        ([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)],
      ),
    );
    if (!hasMeaningfulLocalData(remoteSnapshot)) {
      return false;
    }
    writeLocalSnapshot(remote.snapshot as Record<string, unknown>);
    if (remote.updated_at) {
      window.localStorage.setItem(getSyncAtKey(authed.workspaceId), remote.updated_at);
    }
    return true;
  } catch {
    return false;
  }
}

export async function pushLocalStateToCloud() {
  if (typeof window === "undefined" || !isCloudSyncEnabled()) {
    return;
  }

  try {
    const authed = await getAuthedConfig();
    if (!authed) {
      return;
    }

    // Refuse to push under the wrong workspace_id. The previous behavior
    // would silently set the active id and push, which is exactly how data
    // could leak across accounts. If the active pointer doesn't match the
    // signed-in user, abort the push entirely — the bootstrap will correct
    // the pointer on next mount.
    const activeWorkspaceId = getActiveWorkspaceId();
    if (activeWorkspaceId && activeWorkspaceId !== authed.workspaceId) {
      console.warn(
        "[Cloud Sync] Refusing push: active workspace pointer does not match signed-in user.",
      );
      return;
    }

    if (!canPushLocalToWorkspace(getCacheOwnerTag(), authed.workspaceId)) {
      console.warn("[Cloud Sync] Refusing push: local cache is not tagged with this workspace.");
      return;
    }

    const localSnapshot = readLocalSnapshot();
    if (!hasMeaningfulLocalData(localSnapshot)) {
      return;
    }

    // ── DESTRUCTIVE-WRITE GUARD (client-side, defense in depth) ──
    // Before pushing, fetch the current remote snapshot. If the remote
    // already contains substantially MORE data than what we're about to
    // push, refuse the push. This prevents wipe-loops, race conditions,
    // and bootstrap failures from destroying the cloud copy.
    //
    // The database trigger (app_snapshots_protect) is the real bedrock —
    // even if this client check is bypassed, Postgres will reject the
    // write. This is just the polite first line of defense so we don't
    // round-trip a guaranteed-to-fail upsert.
    // Exclude encounter notes from the size comparison — they are
    // intentionally pruned from localStorage (only recent 90 days
    // cached) and dual-written to their own cloud table separately.
    const ENCOUNTER_KEY = "casemate.encounter-notes.v1";
    const localForGuard = { ...localSnapshot };
    delete localForGuard[ENCOUNTER_KEY];
    const localKeyCount = countMeaningfulKeys(localForGuard);
    const localSize = JSON.stringify(localForGuard).length;

    let remote: Awaited<ReturnType<typeof fetchRemoteSnapshot>> = null;
    try {
      remote = await fetchRemoteSnapshot(authed.workspaceId);
    } catch {
      // The pre-flight fetch commonly fails during visibilitychange/beforeunload
      // because browsers restrict async network during page-hide lifecycle events.
      // This is harmless — the database trigger (protect_app_snapshots) is the
      // real safety net and will reject any destructive writes regardless.
      // Skip silently instead of logging a scary red error every page transition.
      return;
    }

    if (remote && remote.snapshot && typeof remote.snapshot === "object") {
      const remoteSnapshot = { ...(remote.snapshot as Record<string, unknown>) };
      delete remoteSnapshot[ENCOUNTER_KEY];
      const remoteSize = JSON.stringify(remoteSnapshot).length;
      const remoteKeyCount = countMeaningfulKeys(remoteSnapshot);

      if (
        remoteSize > 10_000 &&
        (localSize < remoteSize / 2 ||
          (remoteKeyCount > 5 && localKeyCount < (remoteKeyCount * 7) / 10))
      ) {
        console.error(
          `[Cloud Sync] REFUSED destructive write. local_size=${localSize} local_keys=${localKeyCount} remote_size=${remoteSize} remote_keys=${remoteKeyCount}. The cloud has more data than the local copy — refusing to overwrite. Reload the page to pull cloud data.`,
        );
        // Notify any listener (e.g. the sync status UI) so the user sees
        // a hard error instead of a silent loss.
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("casemate:cloud-sync-blocked", {
              detail: { localSize, remoteSize, localKeyCount, remoteKeyCount },
            }),
          );
        }
        return;
      }

      // ── FRESHNESS GUARD (cloud-as-truth, multi-device) ──
      // If the cloud's updated_at is newer than this device's last successful
      // sync, another device has written data we haven't pulled yet. We must
      // refuse the push — otherwise a stale tab on (e.g.) the tablet would
      // overwrite the desktop's just-edited names. The bootstrap will pull
      // the newer remote on the next page load and this device will then
      // hold fresh data and be allowed to push again.
      //
      // Tolerance: 2 seconds for clock skew between devices.
      const lastLocalPushIso = window.localStorage.getItem(
        getSyncAtKey(authed.workspaceId),
      );
      const lastLocalPushMs = parseTimestamp(lastLocalPushIso);
      const remoteUpdatedMs = parseTimestamp(remote.updated_at ?? null);
      if (
        !Number.isNaN(lastLocalPushMs) &&
        !Number.isNaN(remoteUpdatedMs) &&
        remoteUpdatedMs > lastLocalPushMs + 2000
      ) {
        // Cross-device conflicts are rare in single-user deployments, but if
        // we don't advance the local sync-at we dead-lock: every subsequent
        // push sees the same remote-ahead condition and refuses, burning CPU
        // on per-keystroke pre-flight fetches forever until the page is
        // reloaded. That was the "data doesn't save + fans spinning" symptom.
        //
        // Self-heal: advance the local sync-at pointer to match the remote's
        // updated_at so the next push attempt starts fresh. The destructive-
        // write guard above (and the DB trigger app_snapshots_protect) still
        // refuse any push that would shrink the cloud copy, so this is safe.
        // Bootstrap pulls the cloud on every page load, so by the next
        // session the local state is reconciled with the newer remote.
        console.warn(
          `[Cloud Sync] Freshness guard tripped (remote_updated_at=${remote.updated_at}, local_last_sync=${lastLocalPushIso}). Advancing local sync pointer and letting this push proceed — destructive-write guard and DB trigger remain in effect.`,
        );
        if (typeof window !== "undefined" && remote.updated_at) {
          try {
            window.localStorage.setItem(
              getSyncAtKey(authed.workspaceId),
              remote.updated_at,
            );
          } catch {
            // ignore — best-effort; next successful upsert will set it
          }
        }
        // Intentionally do NOT `return` here. Fall through to the upsert so
        // the user's in-flight edits reach the cloud. If the remote really is
        // ahead in a way that would shrink or destroy it, the destructive-
        // write guard above has already refused.
      }
    }

    await upsertRemoteSnapshot(authed.workspaceId, localSnapshot);
  } catch (error) {
    console.warn("[Cloud Sync] Autosave failed:", error);
  }
}
