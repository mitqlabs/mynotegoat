"use client";

/**
 * Allow / Deny for an AI app asking to connect to NoteGoat as G.O.A.T.
 * Uses the person's own NoteGoat sign-in. Saves nothing in NoteGoat; Supabase
 * Auth records the consent and hands the AI app its code.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { consentPathFor } from "@/lib/mcp/consent-path";
import { consentErrorMeansSignedOut } from "@/lib/mcp/consent-errors";

type View =
  | { state: "loading" }
  | { state: "signed-out" }
  | { state: "error"; message: string }
  | { state: "ask"; clientName: string; email: string }
  | { state: "done"; message: string };

const boxClass =
  "w-full max-w-md rounded-[22px] border border-white/15 bg-[var(--bg-sidebar)] p-6 text-left text-white shadow-[0_20px_50px_rgba(8,24,38,0.45)]";

export function ConnectorConsent({ authorizationId, writes = false }: { authorizationId: string; writes?: boolean }) {
  const [view, setView] = useState<View>({ state: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const supabase = getSupabaseBrowserClient();
      if (!authorizationId || !supabase) {
        if (alive) setView({ state: "error", message: "This Connect link is missing something. Start again from your AI app." });
        return;
      }
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        if (alive) setView({ state: "signed-out" });
        return;
      }
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (!alive) return;
      if (consentErrorMeansSignedOut(error)) {
        // The browser's sign-in has ended (e.g. signed out elsewhere). The
        // link itself is fine: ask for Sign In and come right back here.
        setView({ state: "signed-out" });
        return;
      }
      if (error || !data) {
        setView({ state: "error", message: "This Connect link has expired. Start again from your AI app." });
        return;
      }
      if ("redirect_url" in data && data.redirect_url && !("authorization_id" in data)) {
        window.location.assign(data.redirect_url);
        return;
      }
      const details = data as { client?: { name?: string }; user?: { email?: string } };
      setView({ state: "ask", clientName: details.client?.name || "An AI app", email: details.user?.email || sessionData.session.user.email || "" });
    })();
    return () => {
      alive = false;
    };
  }, [authorizationId]);

  const decide = async (allow: boolean) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || busy) return;
    setBusy(true);
    const { data, error } = allow
      ? await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
    if (error || !data?.redirect_url) {
      setBusy(false);
      setView({ state: "error", message: "That didn't go through. Start again from your AI app." });
      return;
    }
    setView({ state: "done", message: allow ? "Connected. Going back to your AI app…" : "Not connected. Going back to your AI app…" });
    window.location.assign(data.redirect_url);
  };

  if (view.state === "loading") return <div className={boxClass}>Loading…</div>;
  if (view.state === "signed-out") {
    return (
      <div className={boxClass}>
        <h1 className="text-xl font-semibold">Connect G.O.A.T.+</h1>
        <p className="mt-3 text-sm">Sign in to NoteGoat first. You will come right back here.</p>
        <div className="mt-5 flex justify-end">
          <a className="btn btn-primary" href={`/auth/login?next=${encodeURIComponent(consentPathFor(authorizationId))}`}>
            Sign In
          </a>
        </div>
      </div>
    );
  }
  if (view.state === "error" || view.state === "done") {
    return (
      <div className={boxClass} role={view.state === "error" ? "alert" : undefined}>
        <h1 className="text-xl font-semibold">Connect G.O.A.T.+</h1>
        <p className="mt-3 text-sm">{view.message}</p>
      </div>
    );
  }
  return (
    <div className={boxClass}>
      <h1 className="text-xl font-semibold">Connect G.O.A.T.+</h1>
      <p className="mt-3 text-sm">
        <strong>{view.clientName}</strong> wants to use NoteGoat as G.O.A.T.{view.email ? ` for ${view.email}` : ""}.
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
        <li>G.O.A.T. sees only what you can already see in NoteGoat.</li>
        {writes ? (
          <li>It can add a new patient or book an appointment, but only after it shows you exactly what it will save and you say yes. It can&apos;t edit or delete anything, and nothing is sent.</li>
        ) : (
          <li>Right now it can&apos;t change anything: no new patients, no edits, no deletes, nothing sent.</li>
        )}
        <li>What G.O.A.T. reads is shared with {view.clientName}.</li>
      </ul>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => decide(false)}
          style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.35)", color: "#ffffff" }}
        >
          Deny
        </button>
        <Button type="button" variant="primary" disabled={busy} onClick={() => decide(true)}>
          {busy ? "Connecting…" : "Allow"}
        </Button>
      </div>
    </div>
  );
}
