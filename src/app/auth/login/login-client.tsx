"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { IDLE_NOTICE_KEY, IDLE_SIGNED_OUT_KEY, markBrowserSessionActive } from "@/lib/idle-logout";
import { isConsentPath } from "@/lib/mcp/consent-path";
import { resolveAuthAccessState } from "@/lib/auth-access";
import { markSignInPending } from "@/lib/activity-log";
import { DemoPasscodeDialog } from "@/components/demo-passcode-box";
import { AuthPageButton } from "@/components/auth/auth-page-button";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import {
  clearLocalSupabaseAuthTokens,
  friendlySignInError,
  shouldSkipLoginRestore,
  signInWithPasswordRetry,
} from "@/lib/auth-session-recovery";

type LoginClientProps = {
  verifyNotice: boolean;
  disabledNotice?: boolean;
  /** Already validated by safeNextPath, safeConsentPath, or safeAppReturnPath. */
  next?: string;
};

export default function LoginClient({ verifyNotice, disabledNotice, next }: LoginClientProps) {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [showDemoPasscode, setShowDemoPasscode] = useState(false);
  // Signed out for inactivity: the flag is kept in this browser, so every
  // tab shows it even if another redirect drops the ?idle=1 from the address.
  const idleNotice = useSyncExternalStore(
    () => () => {},
    readIdleNotice,
    () => false,
  );

  const supabaseMissing = useMemo(() => !getSupabaseBrowserClient(), []);
  const submittingRef = useRef(false);
  const showDemoPasscodeRef = useRef(false);
  const disabledNoticeRef = useRef(Boolean(disabledNotice));
  const verifyNoticeRef = useRef(Boolean(verifyNotice));
  const nextRef = useRef(next);
  const checkingSessionRef = useRef(false);
  const redirectingRef = useRef(false);
  // Saved Supabase sign-in as it was when this Sign In page opened, so a
  // leftover stale session after auto sign-out is told apart from another
  // window signing in afterwards.
  const authTokenAtMountRef = useRef<string | null>(null);

  useEffect(() => {
    showDemoPasscodeRef.current = showDemoPasscode;
    disabledNoticeRef.current = Boolean(disabledNotice);
    verifyNoticeRef.current = Boolean(verifyNotice);
    nextRef.current = next;
  });

  // Multi-window sign-in restore: if another window signs in (or this window is
  // refreshed after signing in elsewhere), immediately return to this tab's page.
  useEffect(() => {
    if (disabledNoticeRef.current || verifyNoticeRef.current) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    let alive = true;
    authTokenAtMountRef.current = readStoredAuthToken();
    const restoreIfSignedIn = async () => {
      if (
        !alive ||
        disabledNoticeRef.current ||
        verifyNoticeRef.current ||
        redirectingRef.current ||
        checkingSessionRef.current ||
        submittingRef.current ||
        showDemoPasscodeRef.current ||
        shouldSkipLoginRestore({
          submitting: submittingRef.current,
          idleSignedOut: readIdleSignedOut(),
          authTokenAtMount: authTokenAtMountRef.current,
          authTokenNow: readStoredAuthToken(),
        })
      ) {
        return;
      }
      checkingSessionRef.current = true;
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!alive || !session?.user || submittingRef.current || showDemoPasscodeRef.current) return;

        const access = await resolveAuthAccessState();
        if (!alive || access.state !== "access-granted" || submittingRef.current || showDemoPasscodeRef.current) return;

        try {
          window.localStorage.removeItem(IDLE_NOTICE_KEY);
          window.localStorage.removeItem(IDLE_SIGNED_OUT_KEY);
        } catch {
          // ignore
        }
        markBrowserSessionActive();
        redirectingRef.current = true;
        const targetNext = nextRef.current;
        const destination = access.isAdmin ? (isConsentPath(targetNext) ? targetNext! : "/admin") : (targetNext ?? "/");
        window.location.replace(destination);
      } catch {
        // Ignore transient check errors; user can still sign in manually.
      } finally {
        checkingSessionRef.current = false;
      }
    };

    void restoreIfSignedIn();

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if ((event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION") && session?.user) {
        void restoreIfSignedIn();
      }
    });

    const onStorage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key.includes("auth-token") ||
        event.key === IDLE_NOTICE_KEY ||
        event.key === IDLE_SIGNED_OUT_KEY
      ) {
        void restoreIfSignedIn();
      }
    };
    const onFocus = () => {
      void restoreIfSignedIn();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void restoreIfSignedIn();
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      alive = false;
      authSub.subscription.unsubscribe();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;
    setError("");
    setMessage("");

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    // Keep the button disabled while we navigate away after a successful sign-in.
    let leaving = false;

    try {
      // Right after an inactivity auto sign-out, drop any stale saved sign-in
      // first, so no background token refresh can hold the auth lock.
      if (readIdleSignedOut()) {
        clearLocalSupabaseAuthTokens();
        authTokenAtMountRef.current = null;
      }

      // Retries once by itself if the first try hit a timeout / dropped
      // connection (e.g. the computer just woke from sleep).
      const { error: signInError } = await signInWithPasswordRetry(supabase, {
        email: email.trim(),
        password,
      });

      if (signInError) {
        setError(friendlySignInError(signInError));
        return;
      }

      markSignInPending();
      markBrowserSessionActive();

      let access = await resolveAuthAccessState();
      if (access.state === "error" && /timed out|failed to fetch|load failed|network/i.test(access.errorMessage ?? "")) {
        // Signed in fine; only the account check hiccuped. Try it once more.
        access = await resolveAuthAccessState();
      }
      if (access.state === "access-granted") {
        try {
          window.localStorage.removeItem(IDLE_NOTICE_KEY);
          window.localStorage.removeItem(IDLE_SIGNED_OUT_KEY);
        } catch {
          // ignore
        }
      }

      if (access.state === "access-granted" && access.isAdmin) {
        // Connecting an AI app goes back to its consent page; otherwise the admin portal.
        leaving = true;
        router.replace(isConsentPath(next) ? next! : "/admin");
        return;
      }

      if (access.state === "access-granted") {
        leaving = true;
        router.replace(next ?? "/");
        return;
      }

      if (access.state === "pending-approval") {
        leaving = true;
        router.replace("/auth/pending");
        return;
      }

      if (access.state === "email-unverified") {
        setMessage("Your email is not verified yet. Check your inbox and click the verification link first.");
        return;
      }

      setError(
        access.errorMessage
          ? friendlySignInError({ message: access.errorMessage })
          : "We could not complete login. Please try again.",
      );
    } catch (err) {
      setError(friendlySignInError(err));
    } finally {
      if (!leaving) {
        submittingRef.current = false;
        setLoading(false);
      }
    }
  };

  const resendVerification = async () => {
    setError("");
    setMessage("");

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }

    if (!email.trim()) {
      setError("Enter your email first so we know where to send the verification link.");
      return;
    }

    const redirectTo = `${window.location.origin}/auth/login`;
    const { error: resendError } = await supabase.auth.resend({
      type: "signup",
      email: email.trim(),
      options: { emailRedirectTo: redirectTo },
    });

    if (resendError) {
      setError(resendError.message);
      return;
    }

    setMessage("Verification email sent. Open your inbox, verify, then log in.");
  };

  const forgotPassword = async () => {
    setError("");
    setMessage("");

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase is not configured.");
      return;
    }

    if (!email.trim()) {
      setError("Enter your email first so we know where to send the reset link.");
      return;
    }

    setLoading(true);
    const redirectTo = `${window.location.origin}/auth/login`;
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(
      email.trim(),
      { redirectTo },
    );
    setLoading(false);

    if (resetError) {
      setError(resetError.message);
      return;
    }

    setMessage("Password reset email sent. Check your inbox for the reset link.");
  };

  return (
    <div className="space-y-5">
      <div>
        <img
          src="/goat-avatar/tablet-256.png"
          alt="My Note Goat"
          className="mx-auto mb-3 h-28 w-28 rounded-full object-cover"
        />
        <p className="text-center text-xl font-semibold text-[var(--text-main)]">My Note Goat</p>
        <h1 className="mt-2 text-3xl font-semibold text-[var(--text-main)]">Sign In</h1>
        <p className="mt-2 text-[15px] text-[var(--text-muted)]">
          Secure login for your private office workspace.
        </p>
      </div>

      {verifyNotice ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Verify your email first, then sign in.
        </div>
      ) : null}

      {idleNotice ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm font-semibold text-amber-900">
          Signed Out After Inactivity
        </div>
      ) : null}

      {disabledNotice ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Your access has been turned off by the account owner. Contact them to be reactivated.
        </div>
      ) : null}

      {supabaseMissing ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Supabase environment variables are missing in this deployment.
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {message ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      ) : null}

      <form className="space-y-4" onSubmit={onSubmit}>
        <label className="block space-y-2">
          <span className="text-sm font-semibold text-[var(--text-main)]">Email</span>
          <input
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            type="email"
            required
            className="w-full rounded-[14px] border border-[var(--line-strong)] bg-white px-4 py-3 text-[17px] outline-none focus:border-[var(--brand-primary)]"
            placeholder="you@clinic.com"
          />
        </label>

        <label className="block space-y-2">
          <span className="text-sm font-semibold text-[var(--text-main)]">Password</span>
          <div className="relative">
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type={showPassword ? "text" : "password"}
              required
              className="w-full rounded-[14px] border border-[var(--line-strong)] bg-white px-4 py-3 pr-12 text-[17px] outline-none focus:border-[var(--brand-primary)]"
              placeholder="Your password"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute inset-y-0 right-0 flex items-center px-4 text-[var(--text-muted)] hover:text-[var(--text-main)]"
            >
              {showPassword ? (
                // eye-off
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
              ) : (
                // eye
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
        </label>

        <AuthPageButton
          type="submit"
          variant="primary"
          disabled={loading || supabaseMissing}
        >
          {loading ? "Signing in..." : "Sign In"}
        </AuthPageButton>
        <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <AuthPageButton href="/what-is-notegoat">What Is NoteGoat?</AuthPageButton>
          <AuthPageButton
            disabled={loading || supabaseMissing}
            onClick={() => {
              setError("");
              setMessage("");
              setShowDemoPasscode(true);
            }}
          >
            Try the Demo
          </AuthPageButton>
        </div>
      </form>

      <div className="space-y-2 text-sm">
        <p className="text-[var(--text-muted)]">
          No account yet?{" "}
          <Link className="font-semibold text-[var(--brand-primary)]" href="/auth/signup">
            Create one
          </Link>
        </p>
        <p className="text-[var(--text-muted)]">
          <button
            type="button"
            onClick={() => setShowRecovery(!showRecovery)}
            className="font-semibold text-[var(--brand-primary)] hover:underline"
          >
            Password Recovery
          </button>
        </p>
      </div>

      {showRecovery && (
        <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-4 space-y-3">
          <p className="text-xs text-[var(--text-muted)]">
            Enter your email above, then choose an option below.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={forgotPassword}
              disabled={loading || supabaseMissing}
              className="rounded-[14px] border border-[var(--line-strong)] bg-white px-4 py-2.5 text-sm font-semibold text-[var(--text-main)] disabled:opacity-50"
            >
              Forgot Password
            </button>
            <button
              type="button"
              onClick={resendVerification}
              disabled={loading || supabaseMissing}
              className="rounded-[14px] border border-[var(--line-strong)] bg-white px-4 py-2.5 text-sm font-semibold text-[var(--text-main)] disabled:opacity-50"
            >
              Resend Verification
            </button>
          </div>
        </div>
      )}
      {showDemoPasscode ? <DemoPasscodeDialog onCancel={() => setShowDemoPasscode(false)} /> : null}
    </div>
  );
}

function readIdleNotice(): boolean {
  const fromUrl = new URLSearchParams(window.location.search).get("idle") === "1";
  try {
    if (fromUrl) window.localStorage.setItem(IDLE_NOTICE_KEY, "1");
    return fromUrl || window.localStorage.getItem(IDLE_NOTICE_KEY) === "1";
  } catch {
    return fromUrl;
  }
}

/** The saved Supabase sign-in (raw), or null. */
function readStoredAuthToken(): string | null {
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && /^sb-.+-auth-token$/.test(k)) return window.localStorage.getItem(k);
    }
  } catch {
    // ignore
  }
  return null;
}

/** True while this browser was signed out for inactivity and hasn't signed back in. */
function readIdleSignedOut(): boolean {
  try {
    return window.localStorage.getItem(IDLE_SIGNED_OUT_KEY) !== null;
  } catch {
    return false;
  }
}
