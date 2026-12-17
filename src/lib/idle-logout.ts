/**
 * Idle auto sign-out — pure timer, browser-close session, and safe return-path
 * rules (no React), so they can be tested in scripts/tests/idle-logout.test.ts.
 *
 * A signed-in user with no activity (mouse, keyboard, touch, scroll) for the
 * office's timeout is signed out. One minute before, a warning counts down.
 * Activity in ANY open tab counts: every tab shares one "last activity" time.
 *
 * Offices may also choose "browser_close" (sign out once the browser is closed,
 * tracked via a browser session cookie + armed marker) or "never" (stay signed
 * in until the user clicks Sign Out).
 */

export const IDLE_TIMEOUT_MINUTE_OPTIONS = [15, 30, 45, 60] as const;
export type IdleTimeoutMinutes = (typeof IDLE_TIMEOUT_MINUTE_OPTIONS)[number];
export const IDLE_TIMEOUT_SPECIAL_OPTIONS = ["browser_close", "never"] as const;
export type IdleTimeoutSpecial = (typeof IDLE_TIMEOUT_SPECIAL_OPTIONS)[number];
export const IDLE_TIMEOUT_OPTIONS = [
  ...IDLE_TIMEOUT_MINUTE_OPTIONS,
  ...IDLE_TIMEOUT_SPECIAL_OPTIONS,
] as const;
export type IdleTimeoutSettingValue = (typeof IDLE_TIMEOUT_OPTIONS)[number];
export const DEFAULT_IDLE_TIMEOUT_MINUTES: IdleTimeoutSettingValue = 15;

/** How long before sign-out the warning appears. */
export const IDLE_WARNING_MS = 60_000;

/** Shared across tabs: the newest activity time (ms since epoch). */
export const IDLE_LAST_ACTIVITY_KEY = "notegoat.idle-logout.last-activity.v1";
/** Shared across tabs: set when one tab signs out for inactivity, so the others follow. */
export const IDLE_SIGNED_OUT_KEY = "notegoat.idle-logout.signed-out.v1";
/** Read once by the Sign In page to show "Signed Out After Inactivity". */
export const IDLE_NOTICE_KEY = "notegoat.idle-logout.notice.v1";
/** Shared across tabs: armed once a browser session has been marked active in "browser_close" mode. */
export const IDLE_BROWSER_SESSION_ARMED_KEY = "notegoat.idle-logout.browser-session-armed.v1";
/** Session cookie (no Expires/Max-Age): shared across tabs/windows and cleared when the browser closes. */
export const BROWSER_SESSION_COOKIE_NAME = "notegoat_browser_session";

export const IDLE_SIGN_IN_PATH = "/auth/login?idle=1";

export function isIdleTimeoutMinutes(value: unknown): value is IdleTimeoutMinutes {
  return typeof value === "number" && (IDLE_TIMEOUT_MINUTE_OPTIONS as readonly number[]).includes(value);
}

export function isIdleTimeoutSetting(value: unknown): value is IdleTimeoutSettingValue {
  return value === "browser_close" || value === "never" || isIdleTimeoutMinutes(value);
}

/** Any stored value that isn't one of the allowed choices falls back to 15 minutes. */
export function normalizeIdleTimeoutMinutes(value: unknown): IdleTimeoutSettingValue {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "browser_close" || trimmed === "never") return trimmed;
    if (trimmed !== "") {
      const n = Number(trimmed);
      if (isIdleTimeoutMinutes(n)) return n;
    }
    return DEFAULT_IDLE_TIMEOUT_MINUTES;
  }
  return isIdleTimeoutMinutes(value) ? value : DEFAULT_IDLE_TIMEOUT_MINUTES;
}

/** Returns idle timeout in ms for numeric settings, or null for "browser_close" / "never". */
export function idleTimeoutMs(setting: unknown): number | null {
  const normalized = normalizeIdleTimeoutMinutes(setting);
  return typeof normalized === "number" ? normalized * 60_000 : null;
}

/** Title Case label for Settings → Office Information → Auto Sign-Out After Inactivity. */
export function idleTimeoutLabel(setting: unknown): string {
  const normalized = normalizeIdleTimeoutMinutes(setting);
  if (normalized === "browser_close") return "When Browser Closes";
  if (normalized === "never") return "Never";
  return `${normalized} Minutes`;
}

/** Activity Log summary for changing the Auto Sign-Out After Inactivity setting. */
export function idleTimeoutActivitySummary(setting: unknown): string {
  const normalized = normalizeIdleTimeoutMinutes(setting);
  if (normalized === "browser_close") return "Auto sign-out set to When Browser Closes";
  if (normalized === "never") return "Auto sign-out set to Never";
  return `Auto sign-out after inactivity set to ${normalized} minutes`;
}

/** Checks whether the browser session cookie is present in a document.cookie string. */
export function hasBrowserSessionCookie(cookieHeader: string): boolean {
  return new RegExp(`(?:^|;\\s*)${BROWSER_SESSION_COOKIE_NAME}=1(?:;|$)`).test(cookieHeader);
}

/** Session cookie string (intentionally no Expires or Max-Age so it clears on browser close). */
export function browserSessionCookieString(isSecure: boolean): string {
  return `${BROWSER_SESSION_COOKIE_NAME}=1; Path=/; SameSite=Lax${isSecure ? "; Secure" : ""}`;
}

export function clearBrowserSessionCookieString(isSecure: boolean): string {
  return `${BROWSER_SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${isSecure ? "; Secure" : ""}`;
}

export type BrowserCloseAction = "stay" | "arm" | "sign-out";

/**
 * Pure decision rule for "browser_close" mode:
 * - Cookie present → same browser session, stay signed in (and ensure armed).
 * - Cookie missing + armed → browser was closed since last session → sign out.
 * - Cookie missing + not armed → office just switched to "browser_close" while
 *   user was already signed in → arm now without abruptly kicking them out.
 */
export function evaluateBrowserCloseSession(input: {
  hasCookie: boolean;
  isArmed: boolean;
}): BrowserCloseAction {
  if (input.hasCookie) return "stay";
  return input.isArmed ? "sign-out" : "arm";
}

export function markBrowserSessionActive(): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  try {
    document.cookie = browserSessionCookieString(window.location.protocol === "https:");
  } catch {
    // ignore
  }
}

export function clearBrowserSessionArmed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(IDLE_BROWSER_SESSION_ARMED_KEY);
  } catch {
    // ignore
  }
}

export function clearBrowserSessionMarkers(): void {
  clearBrowserSessionArmed();
  if (typeof document === "undefined" || typeof window === "undefined") return;
  try {
    document.cookie = clearBrowserSessionCookieString(window.location.protocol === "https:");
  } catch {
    // ignore
  }
}

/**
 * Validates an internal same-origin return path for ?next=... on /auth/login.
 * Strictly blocks open redirects (//..., https://..., /\..., control chars)
 * and redirect loops (/auth/*, /api/*).
 */
export function safeAppReturnPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
  if (/[\\\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed, "https://notegoat.invalid");
    if (parsed.origin !== "https://notegoat.invalid") return null;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return null;
    if (parsed.pathname === "/auth" || parsed.pathname.startsWith("/auth/")) return null;
    if (parsed.pathname === "/api" || parsed.pathname.startsWith("/api/")) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/** Builds /auth/login with optional idle=1 and validated internal next=... return path. */
export function buildLoginPath(options?: { next?: string | null; idle?: boolean }): string {
  const params = new URLSearchParams();
  if (options?.idle) params.set("idle", "1");
  const safeNext = safeAppReturnPath(options?.next);
  if (safeNext && safeNext !== "/") params.set("next", safeNext);
  const query = params.toString();
  return query ? `/auth/login?${query}` : "/auth/login";
}

/** Current browser tab's safe relative path (pathname + search + hash), or null. */
export function currentReturnPath(): string | null {
  if (typeof window === "undefined") return null;
  return safeAppReturnPath(`${window.location.pathname}${window.location.search}${window.location.hash}`);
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
