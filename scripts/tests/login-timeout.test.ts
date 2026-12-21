/**
 * Post auto sign-out "signal timed out" fix:
 * - signOutAndClearBrowser finishes fast even if the Activity Log write or
 *   supabase.auth.signOut() hangs / errors, and clears the saved Supabase sign-in.
 * - Sign In retries once after a transient timeout ("signal timed out") and
 *   never shows the raw browser error.
 * - The Sign In page's auto-restore never races an active submit and never
 *   bounces a stale session back in right after inactivity sign-out.
 * Made-up inputs only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/login-timeout.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let pass = 0;
function ok(name: string) {
  pass++;
  console.log("PASS", name);
}

// ---- minimal browser globals ----
class MemStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
const localStorage = new MemStorage();
const sessionStorage = new MemStorage();
const navigations: string[] = [];
const logoutScopes: string[] = [];
const g = globalThis as Record<string, unknown>;
g.window = {
  localStorage,
  sessionStorage,
  location: {
    protocol: "https:",
    set href(v: string) {
      navigations.push(v);
    },
    get href() {
      return "";
    },
  },
};
g.localStorage = localStorage;
g.document = { cookie: "" };

const TOKEN = "sb-exampleproject-auth-token";
const ACTIVE_WS = "casemate.active-workspace-id.v1";

async function main() {
  const recovery = await import("../../src/lib/auth-session-recovery");
  const {
    clearLocalSupabaseAuthTokens,
    friendlySignInError,
    isTransientAuthFailure,
    shouldSkipLoginRestore,
    signInWithPasswordRetry,
    SIGN_IN_TIMEOUT_MESSAGE,
  } = recovery;

  // ---------- clearing saved sign-in ----------
  {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(TOKEN, "{}");
    localStorage.setItem(`${TOKEN}-code-verifier`, "x");
    localStorage.setItem(`${TOKEN}-user`, "{}");
    localStorage.setItem("casemate.patients", "[]");
    localStorage.setItem("notegoat.idle-logout.signed-out.v1", "1");
    sessionStorage.setItem(TOKEN, "{}");
    const removed = clearLocalSupabaseAuthTokens();
    assert.equal(removed.length, 4);
    assert.equal(localStorage.getItem(TOKEN), null);
    assert.equal(localStorage.getItem(`${TOKEN}-code-verifier`), null);
    assert.equal(sessionStorage.getItem(TOKEN), null);
    assert.equal(localStorage.getItem("casemate.patients"), "[]", "other keys untouched");
    assert.equal(localStorage.getItem("notegoat.idle-logout.signed-out.v1"), "1", "idle marker kept for the notice");
    ok("clearLocalSupabaseAuthTokens removes only sb-*-auth-token* keys");
  }

  // ---------- signOutAndClearBrowser deadlines ----------
  let fakeSignOut: () => Promise<unknown> = async () => ({ error: null });
  let fakeLog: () => Promise<void> = async () => {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/logout")) {
      logoutScopes.push(url);
      const result = (await fakeSignOut()) as { error?: unknown } | undefined;
      if (result?.error) throw new TypeError("Failed to fetch");
      return new Response(null, { status: 204 });
    }
    if (!url.includes("/auth/v1/")) {
      await fakeLog();
      return new Response("[]", { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const signOutModule = await import("../../src/lib/sign-out");

  async function runSignOut(opts: {
    signOut: () => Promise<unknown>;
    log?: () => Promise<void>;
  }) {
    localStorage.clear();
    navigations.length = 0;
    fakeSignOut = opts.signOut;
    fakeLog = opts.log ?? (async () => {});
    localStorage.setItem(ACTIVE_WS, "ws-demo");
    logoutScopes.length = 0;
    // A saved (made-up) sign-in so supabase-js would try its logout call.
    localStorage.setItem(
      TOKEN,
      JSON.stringify({ access_token: "fake", refresh_token: "fake", expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: "bearer", user: { id: "u1" } }),
    );
    const start = Date.now();
    await signOutModule.signOutAndClearBrowser("/auth/login?idle=1", "auth.auto_signed_out");
    return { ms: Date.now() - start, tokenLeft: localStorage.getItem(TOKEN) !== null, navigations: [...navigations] };
  }

  {
    const r = await runSignOut({
      signOut: async () => {
        localStorage.removeItem(TOKEN);
        return { error: null };
      },
    });
    assert.ok(logoutScopes.some((u) => u.includes("scope=local")), "logout uses scope local: " + logoutScopes.join(","));
    assert.deepEqual(r.navigations, ["/auth/login?idle=1"]);
    assert.ok(r.ms < 1000, `normal sign-out fast (${r.ms}ms)`);
    ok("normal sign-out: scope local, goes to Sign In");
  }
  {
    const r = await runSignOut({ signOut: () => new Promise(() => {}) });
    assert.ok(r.ms < 3500, `hung signOut finished in ${r.ms}ms`);
    assert.equal(r.tokenLeft, false, "stale saved sign-in cleared after hung signOut");
    assert.deepEqual(r.navigations, ["/auth/login?idle=1"]);
    ok(`signOut() hangs -> finishes in ${r.ms}ms and clears stale saved sign-in`);
  }
  {
    const r = await runSignOut({
      signOut: async () => ({ error: { name: "AuthRetryableFetchError", message: "signal timed out" } }),
    });
    assert.equal(r.tokenLeft, false, "stale saved sign-in cleared when signOut reports timeout");
    assert.deepEqual(r.navigations, ["/auth/login?idle=1"]);
    ok("signOut() returns timeout error -> stale saved sign-in cleared");
  }
  {
    const r = await runSignOut({
      signOut: async () => {
        throw new DOMException("signal timed out", "TimeoutError");
      },
    });
    assert.equal(r.tokenLeft, false);
    assert.deepEqual(r.navigations, ["/auth/login?idle=1"]);
    ok("signOut() throws -> still clears and goes to Sign In");
  }
  {
    const r = await runSignOut({ signOut: () => new Promise(() => {}), log: () => new Promise(() => {}) });
    assert.ok(r.ms >= 1400 && r.ms < 5000, `hung log + hung signOut finished in ${r.ms}ms`);
    assert.equal(r.tokenLeft, false);
    assert.deepEqual(r.navigations, ["/auth/login?idle=1"]);
    ok(`Activity Log write hangs + signOut hangs -> finishes in ${r.ms}ms`);
  }

  // ---------- transient failure detection + friendly message ----------
  {
    assert.equal(isTransientAuthFailure({ name: "TimeoutError", message: "signal timed out" }), true);
    assert.equal(isTransientAuthFailure({ name: "AuthRetryableFetchError", message: "signal timed out" }), true);
    assert.equal(isTransientAuthFailure({ name: "AuthRetryableFetchError", message: "Failed to fetch" }), true);
    assert.equal(isTransientAuthFailure({ name: "AuthApiError", message: "Invalid login credentials" }), false);
    assert.equal(isTransientAuthFailure(null), false);
    assert.equal(friendlySignInError({ name: "AuthRetryableFetchError", message: "signal timed out" }), SIGN_IN_TIMEOUT_MESSAGE);
    assert.ok(!/signal timed out/i.test(friendlySignInError(new Error("signal timed out"))));
    assert.equal(friendlySignInError({ name: "AuthApiError", message: "Invalid login credentials" }), "Invalid login credentials");
    assert.equal(friendlySignInError({}), "We could not complete login. Please try again.");
    ok("timeout errors detected; raw 'signal timed out' replaced by a friendly message");
  }

  // ---------- sign-in retry ----------
  {
    let calls = 0;
    const client = {
      auth: {
        signInWithPassword: async () => {
          calls++;
          return calls === 1
            ? { error: { name: "AuthRetryableFetchError", message: "signal timed out" } }
            : { error: null };
        },
      },
    };
    const r = await signInWithPasswordRetry(client, { email: "demo@example.com", password: "x" });
    assert.equal(r.error, null);
    assert.equal(r.attempts, 2);
    ok("first attempt 'signal timed out' -> automatic retry succeeds");
  }
  {
    let calls = 0;
    const client = {
      auth: {
        signInWithPassword: async () => {
          calls++;
          if (calls === 1) throw new DOMException("signal timed out", "TimeoutError");
          return { error: null };
        },
      },
    };
    const r = await signInWithPasswordRetry(client, { email: "demo@example.com", password: "x" });
    assert.equal(r.error, null);
    assert.equal(r.attempts, 2);
    ok("thrown TimeoutError on first attempt -> retried, no throw");
  }
  {
    let calls = 0;
    const client = {
      auth: {
        signInWithPassword: async () => {
          calls++;
          return { error: { name: "AuthRetryableFetchError", message: "signal timed out" } };
        },
      },
    };
    const r = await signInWithPasswordRetry(client, { email: "demo@example.com", password: "x" });
    assert.equal(calls, 2, "retries exactly once");
    assert.equal(friendlySignInError(r.error), SIGN_IN_TIMEOUT_MESSAGE);
    ok("both attempts time out -> stops after one retry, friendly message");
  }
  {
    let calls = 0;
    const client = {
      auth: {
        signInWithPassword: async () => {
          calls++;
          return { error: { name: "AuthApiError", message: "Invalid login credentials" } };
        },
      },
    };
    const r = await signInWithPasswordRetry(client, { email: "demo@example.com", password: "wrong" });
    assert.equal(calls, 1, "wrong password is not retried");
    assert.equal(r.error?.message, "Invalid login credentials");
    ok("wrong password -> no retry, original message");
  }

  // ---------- restore skip rules ----------
  {
    assert.equal(
      shouldSkipLoginRestore({ submitting: true, idleSignedOut: false, authTokenAtMount: null, authTokenNow: "a" }),
      true,
      "never restore while the form is submitting",
    );
    assert.equal(
      shouldSkipLoginRestore({ submitting: false, idleSignedOut: true, authTokenAtMount: "stale", authTokenNow: "stale" }),
      true,
      "stale session after idle sign-out is not restored",
    );
    assert.equal(
      shouldSkipLoginRestore({ submitting: false, idleSignedOut: true, authTokenAtMount: null, authTokenNow: null }),
      true,
    );
    assert.equal(
      shouldSkipLoginRestore({ submitting: false, idleSignedOut: true, authTokenAtMount: null, authTokenNow: "new" }),
      false,
      "another window signing in after idle sign-out still restores",
    );
    assert.equal(
      shouldSkipLoginRestore({ submitting: false, idleSignedOut: false, authTokenAtMount: "a", authTokenNow: "a" }),
      false,
      "normal multi-window restore unchanged",
    );
    ok("restoreIfSignedIn skip rules: no race with submit, no stale restore after idle sign-out");
  }

  // ---------- wiring in the Sign In page ----------
  {
    const src = readFileSync("src/app/auth/login/login-client.tsx", "utf8");
    const submit = src.slice(src.indexOf("const onSubmit = async"), src.indexOf("const resendVerification"));
    assert.match(submit, /try \{/);
    assert.match(submit, /catch \(err\)/);
    assert.match(submit, /finally \{/);
    assert.match(submit, /submittingRef\.current = false;\s*setLoading\(false\);/);
    assert.match(submit, /signInWithPasswordRetry\(/);
    assert.match(submit, /friendlySignInError\(/);
    assert.doesNotMatch(submit, /setError\(signInError\.message\)/);
    const restore = src.slice(src.indexOf("const restoreIfSignedIn = async"), src.indexOf("checkingSessionRef.current = true;"));
    assert.match(restore, /submittingRef\.current/);
    assert.match(restore, /shouldSkipLoginRestore\(/);
    ok("Sign In page: submit resets loading in finally, uses retry + friendly errors, restore checks skip rules");
  }

  console.log(`\n${pass} passed`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
