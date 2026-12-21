"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { wipeLocalWorkspaceForSignOut } from "@/lib/cloud-state";
import { clearBrowserSessionMarkers } from "@/lib/idle-logout";
import { clearLocalSupabaseAuthTokens, settleWithin } from "@/lib/auth-session-recovery";

/** Activity Log entry must never stall sign-out (logSignOut itself also caps at 1.5s). */
export const SIGN_OUT_LOG_DEADLINE_MS = 1_500;
/** supabase.auth.signOut() waits on the auth lock and a network logout call; cap it. */
export const SIGN_OUT_DEADLINE_MS = 2_000;

/**
 * The ONE sign-out path (the sidebar Sign Out button and the idle auto
 * sign-out both use it): end the Supabase session in THIS browser only
 * (scope "local"), so G.O.A.T.+ and other devices stay signed in, wipe every browser copy
 * of the office data (including the G.O.A.T. chat history), then go to Sign In.
 *
 * Every step has a deadline. If supabase.auth.signOut() hangs (stuck auth lock,
 * stalled connection after sleep) or reports an error (a timed-out logout call
 * leaves the saved session in place), the saved Supabase sign-in is removed
 * directly, so the Sign In page never finds a stale session afterwards.
 */
export async function signOutAndClearBrowser(
  loginPath = "/auth/login",
  kind: "auth.signed_out" | "auth.auto_signed_out" = "auth.signed_out",
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    clearLocalSupabaseAuthTokens();
    window.location.href = loginPath;
    return;
  }
  // Activity Log: record the sign-out while the session still exists (added on main in #374).
  await settleWithin(
    (async () => {
      try {
        const { logSignOut } = await import("@/lib/activity-log");
        await logSignOut(kind);
      } catch {
        // Logging must never block signing out.
      }
    })(),
    SIGN_OUT_LOG_DEADLINE_MS,
  );
  const outcome = await settleWithin(
    Promise.resolve().then(() => supabase.auth.signOut({ scope: "local" })),
    SIGN_OUT_DEADLINE_MS,
  );
  const signOutError = outcome.status === "done" ? (outcome.value as { error?: unknown } | undefined)?.error : null;
  if (outcome.status !== "done" || signOutError) {
    // signOut() did not confirm it cleared the session: clear it ourselves.
    clearLocalSupabaseAuthTokens();
  }
  // Wipe every casemate.* key so the next user to use this browser
  // starts with a truly empty slate. Defense-in-depth: the portal
  // bootstrap also re-checks on mount.
  try {
    wipeLocalWorkspaceForSignOut();
  } catch {
    // Still finish signing out.
  }
  clearBrowserSessionMarkers();
  window.location.href = loginPath;
}
