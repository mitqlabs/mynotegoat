/**
 * Idle auto sign-out — pure timer rules (no React, no browser), so they can
 * be tested in scripts/tests/idle-logout.test.ts.
 *
 * A signed-in user with no activity (mouse, keyboard, touch, scroll) for the
 * office's timeout is signed out. One minute before, a warning counts down.
 * Activity in ANY open tab counts: every tab shares one "last activity" time.
 */

export const IDLE_TIMEOUT_OPTIONS = [15, 30, 45, 60] as const;
export type IdleTimeoutMinutes = (typeof IDLE_TIMEOUT_OPTIONS)[number];
export const DEFAULT_IDLE_TIMEOUT_MINUTES: IdleTimeoutMinutes = 15;

/** How long before sign-out the warning appears. */
export const IDLE_WARNING_MS = 60_000;

/** Shared across tabs: the newest activity time (ms since epoch). */
export const IDLE_LAST_ACTIVITY_KEY = "notegoat.idle-logout.last-activity.v1";
/** Shared across tabs: set when one tab signs out for inactivity, so the others follow. */
export const IDLE_SIGNED_OUT_KEY = "notegoat.idle-logout.signed-out.v1";
/** Read once by the Sign In page to show "Signed Out After Inactivity". */
export const IDLE_NOTICE_KEY = "notegoat.idle-logout.notice.v1";

export const IDLE_SIGN_IN_PATH = "/auth/login?idle=1";

export function isIdleTimeoutMinutes(value: unknown): value is IdleTimeoutMinutes {
  return typeof value === "number" && (IDLE_TIMEOUT_OPTIONS as readonly number[]).includes(value);
}

/** Any stored value that isn't one of the allowed choices falls back to 15 minutes. */
export function normalizeIdleTimeoutMinutes(value: unknown): IdleTimeoutMinutes {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return isIdleTimeoutMinutes(n) ? n : DEFAULT_IDLE_TIMEOUT_MINUTES;
}

export function idleTimeoutMs(minutes: unknown): number {
  return normalizeIdleTimeoutMinutes(minutes) * 60_000;
}

/** The newest activity across this tab and the shared (other tabs') record. */
export function latestActivity(localAt: number, sharedAt: number | null | undefined): number {
  return typeof sharedAt === "number" && Number.isFinite(sharedAt) ? Math.max(localAt, sharedAt) : localAt;
}

export type IdlePhase = "active" | "warning" | "expired";

export interface IdleState {
  phase: IdlePhase;
  /** Milliseconds until sign-out (0 once expired). */
  remainingMs: number;
}

export function idleState(now: number, lastActivity: number, timeoutMs: number): IdleState {
  // A clock that jumped backwards (or a future stamp from another tab) counts as "just active".
  const idleMs = Math.max(0, now - lastActivity);
  const remainingMs = Math.max(0, timeoutMs - idleMs);
  if (remainingMs <= 0) return { phase: "expired", remainingMs: 0 };
  // Never warn for longer than the timeout itself (only matters for short test timeouts).
  const warningMs = Math.min(IDLE_WARNING_MS, Math.floor(timeoutMs / 2));
  if (remainingMs <= warningMs) return { phase: "warning", remainingMs };
  return { phase: "active", remainingMs };
}

/** "0:59" style countdown. Rounds up so 0:01 shows until the very last moment. */
export function formatCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
