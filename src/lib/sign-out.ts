"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { wipeLocalWorkspaceForSignOut } from "@/lib/cloud-state";
import { clearBrowserSessionMarkers } from "@/lib/idle-logout";

/**
 * The ONE sign-out path (the sidebar Sign Out button and the idle auto
 * sign-out both use it): end the Supabase session in THIS browser only
 * (scope "local"), so G.O.A.T.+ and other devices stay signed in, wipe every browser copy
 * of the office data (including the G.O.A.T. chat history), then go to Sign In.
 */
export async function signOutAndClearBrowser(
  loginPath = "/auth/login",
  kind: "auth.signed_out" | "auth.auto_signed_out" = "auth.signed_out",
): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    window.location.href = loginPath;
    return;
  }
  // Activity Log: record the sign-out while the session still exists (added on main in #374).
  try {
    const { logSignOut } = await import("@/lib/activity-log");
    await logSignOut(kind);
  } catch {
    // Logging must never block signing out.
  }
  await supabase.auth.signOut({ scope: "local" });
  // Wipe every casemate.* key so the next user to use this browser
  // starts with a truly empty slate. Defense-in-depth: the portal
  // bootstrap also re-checks on mount.
  wipeLocalWorkspaceForSignOut();
  clearBrowserSessionMarkers();
  window.location.href = loginPath;
}
