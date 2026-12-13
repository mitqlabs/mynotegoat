"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { wipeLocalWorkspaceForSignOut } from "@/lib/cloud-state";

/**
 * The ONE sign-out path (the sidebar Sign Out button and the idle auto
 * sign-out both use it): end the Supabase session, wipe every browser copy
 * of the office data (including the G.O.A.T. chat history), then go to Sign In.
 */
export async function signOutAndClearBrowser(loginPath = "/auth/login"): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    window.location.href = loginPath;
    return;
  }
  await supabase.auth.signOut();
  // Wipe every casemate.* key so the next user to use this browser
  // starts with a truly empty slate. Defense-in-depth: the portal
  // bootstrap also re-checks on mount.
  wipeLocalWorkspaceForSignOut();
  window.location.href = loginPath;
}
