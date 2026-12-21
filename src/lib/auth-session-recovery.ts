/**
 * Sign-in recovery helpers (post auto sign-out "signal timed out" fix).
 *
 * Pure / injectable so scripts/tests/login-timeout.test.ts can exercise them
 * without a browser, network, or database.
 */

/** Supabase's browser auth storage keys: sb-<project-ref>-auth-token (+ -code-verifier, -user). */
const SUPABASE_AUTH_KEY = /^sb-.+-auth-token(?:-.*)?$/;
/** Legacy supabase-js v1 key, cleared too for safety. */
const LEGACY_AUTH_KEY = "supabase.auth.token";

export interface KeyValueStorage {
  readonly length: number;
  key(index: number): string | null;
  removeItem(key: string): void;
}

function collectAuthKeys(storage: KeyValueStorage | null | undefined): string[] {
  const keys: string[] = [];
  if (!storage) return keys;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && (SUPABASE_AUTH_KEY.test(k) || k === LEGACY_AUTH_KEY)) keys.push(k);
    }
  } catch {
    // Storage blocked: nothing to clear.
  }
  return keys;
}

/**
 * Remove Supabase's saved sign-in from this browser directly, without going
 * through supabase-js (which needs the auth lock and a network logout call).
 * Used when sign-out could not finish in time, so a stuck lock or stalled
 * request can never leave a stale session behind for the next Sign In.
 * Returns the keys removed.
 */
export function clearLocalSupabaseAuthTokens(
  storages?: Array<KeyValueStorage | null | undefined>,
): string[] {
  let list = storages;
  if (!list) {
    list = [];
    if (typeof window !== "undefined") {
      try {
        list.push(window.localStorage);
      } catch {
        // ignore
      }
      try {
        list.push(window.sessionStorage);
      } catch {
        // ignore
      }
    }
  }
  const removed: string[] = [];
  for (const storage of list) {
    for (const k of collectAuthKeys(storage)) {
      try {
        storage!.removeItem(k);
        removed.push(k);
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

/** Resolve with "timeout" if `promise` has not settled within `ms`. Never rejects. */
export async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ status: "done"; value: T } | { status: "error"; error: unknown } | { status: "timeout" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ status: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ status: "timeout" }), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ status: "done" as const, value }),
        (error) => ({ status: "error" as const, error }),
      ),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function errorText(error: unknown): { name: string; message: string } {
  if (!error) return { name: "", message: "" };
  if (typeof error === "string") return { name: "", message: error };
  const e = error as { name?: unknown; message?: unknown };
  return {
    name: typeof e.name === "string" ? e.name : "",
    message: typeof e.message === "string" ? e.message : "",
  };
}

/**
 * A request that was cut off by our own deadline (AbortSignal.timeout ->
 * "TimeoutError: signal timed out") or dropped by the network
 * ("Failed to fetch" / "Load failed" / "NetworkError"), typically right after
 * the computer wakes from sleep. Safe to retry once.
 */
export function isTransientAuthFailure(error: unknown): boolean {
  const { name, message } = errorText(error);
  if (!name && !message) return false;
  if (name === "TimeoutError") return true;
  if (/signal timed out|timed out|timeout/i.test(message) && name !== "AuthApiError") return true;
  if (name === "AbortError" && !/lock/i.test(message)) return true;
  if (/failed to fetch|load failed|networkerror|network request failed/i.test(message)) return true;
  return false;
}

export const SIGN_IN_TIMEOUT_MESSAGE =
  "Sign-in took too long to reach the server. Please check your connection and try again.";

/** Never show raw browser errors like "signal timed out" on the Sign In page. */
export function friendlySignInError(error: unknown, fallback = "We could not complete login. Please try again."): string {
  if (isTransientAuthFailure(error)) return SIGN_IN_TIMEOUT_MESSAGE;
  const { message } = errorText(error);
  return message || fallback;
}

export interface PasswordSignInClient {
  auth: {
    signInWithPassword(credentials: { email: string; password: string }): Promise<{
      error: { message: string; name?: string } | null;
    }>;
  };
}

/**
 * Sign in with email + password. If the first attempt fails with a transient
 * timeout / network error, retry once. Never throws: a thrown error is
 * returned as `{ error }` so the Sign In form can always reset its loading state.
 */
export async function signInWithPasswordRetry(
  client: PasswordSignInClient,
  credentials: { email: string; password: string },
  options: { beforeRetry?: () => void } = {},
): Promise<{ error: { message: string; name?: string } | null; attempts: number }> {
  const attempt = async () => {
    try {
      const { error } = await client.auth.signInWithPassword(credentials);
      return error ?? null;
    } catch (err) {
      const e = err as { message?: string; name?: string };
      return { message: e?.message ?? String(err), name: e?.name };
    }
  };
  const first = await attempt();
  if (!first || !isTransientAuthFailure(first)) return { error: first, attempts: 1 };
  try {
    options.beforeRetry?.();
  } catch {
    // ignore
  }
  const second = await attempt();
  return { error: second, attempts: 2 };
}

/**
 * Should the Sign In page skip its automatic "another window signed in, go
 * back in" restore? Yes while this form is submitting, and yes right after an
 * inactivity auto sign-out (IDLE_SIGNED_OUT_KEY set) — unless the saved
 * sign-in CHANGED since this page opened, which means another window really
 * did just sign in. A leftover stale session after auto sign-out must never
 * bounce the user back into the app or start a token refresh.
 */
export function shouldSkipLoginRestore(input: {
  submitting: boolean;
  idleSignedOut: boolean;
  authTokenAtMount: string | null;
  authTokenNow: string | null;
}): boolean {
  if (input.submitting) return true;
  if (!input.idleSignedOut) return false;
  return input.authTokenNow === input.authTokenAtMount || !input.authTokenNow;
}
