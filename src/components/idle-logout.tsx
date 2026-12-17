"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { STORAGE_KEY_OFFICE_SETTINGS, loadOfficeSettings } from "@/lib/office-settings";
import { onLocalChange } from "@/lib/local-sync";
import { signOutAndClearBrowser } from "@/lib/sign-out";
import {
  IDLE_LAST_ACTIVITY_KEY,
  IDLE_NOTICE_KEY,
  IDLE_SIGNED_OUT_KEY,
  IDLE_SIGN_IN_PATH,
  formatCountdown,
  idleState,
  idleTimeoutMs,
  latestActivity,
} from "@/lib/idle-logout";

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "touchmove", "wheel", "scroll", "input"] as const;
/** Don't rewrite the shared activity time more than once a second. */
const WRITE_THROTTLE_MS = 1_000;
const CHECK_EVERY_MS = 1_000;

function writeNotice() {
  try {
    window.localStorage.setItem(IDLE_NOTICE_KEY, "1");
  } catch {
    // ignore
  }
}

function readNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Storage blocked: this tab still tracks its own activity.
  }
}

/** Local testing only: ?idleTestSeconds=90 on localhost shortens the timeout for screenshots. */
function testTimeoutMs(): number | null {
  const host = window.location.hostname;
  if (host !== "localhost" && host !== "127.0.0.1") return null;
  let raw = new URLSearchParams(window.location.search).get("idleTestSeconds");
  try {
    if (raw) window.localStorage.setItem("notegoat.idle-logout.test-seconds", raw);
    else raw = window.localStorage.getItem("notegoat.idle-logout.test-seconds");
  } catch {
    // ignore
  }
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 10 ? n * 1000 : null;
}

/**
 * Signs a signed-in user out after the office's idle timeout. Mounted only
 * inside the signed-in portal, so public pages are never affected.
 */
export function IdleLogout() {
  const [timeoutMs, setTimeoutMs] = useState<number | null>(null);
  const [warningRemainingMs, setWarningRemainingMs] = useState<number | null>(null);
  const localActivityRef = useRef<number>(Date.now());
  const lastWriteRef = useRef<number>(0);
  const signingOutRef = useRef(false);
  const stayButtonRef = useRef<HTMLButtonElement>(null);

  // Office timeout (cloud-backed office settings), kept current across tabs and devices.
  useEffect(() => {
    const read = () => setTimeoutMs(testTimeoutMs() ?? idleTimeoutMs(loadOfficeSettings().idleTimeoutMinutes));
    read();
    const off = onLocalChange(STORAGE_KEY_OFFICE_SETTINGS, read);
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY_OFFICE_SETTINGS) read();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      off();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const markActivity = useCallback(() => {
    const now = Date.now();
    localActivityRef.current = now;
    if (now - lastWriteRef.current >= WRITE_THROTTLE_MS) {
      lastWriteRef.current = now;
      writeNumber(IDLE_LAST_ACTIVITY_KEY, now);
    }
  }, []);

  const followSignOut = useCallback(() => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    writeNotice();
    // Another tab already ended the session and wiped the browser copies.
    // Leave the shared signed-out marker in place for any other open tabs.
    window.location.replace(IDLE_SIGN_IN_PATH);
  }, []);

  const signOutForIdle = useCallback(async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    writeNotice();
    // Tell the other tabs first, before this tab's sign-out wipes storage.
    writeNumber(IDLE_SIGNED_OUT_KEY, Date.now());
    // Let pending edits (debounced SOAP saves, crash-safe drafts) commit, the
    // same way closing the tab does, then push anything still waiting to the cloud.
    try {
      window.dispatchEvent(new Event("beforeunload"));
    } catch {
      // ignore
    }
    try {
      const [{ forceSyncNow }, { flushSaveQueue }] = await Promise.all([
        import("@/lib/storage-sync-interceptor"),
        import("@/lib/save-queue"),
      ]);
      await Promise.race([
        Promise.allSettled([Promise.resolve(forceSyncNow()), flushSaveQueue()]),
        new Promise((resolve) => window.setTimeout(resolve, 5_000)),
      ]);
    } catch {
      // Offline or sync unavailable: sign out anyway.
    }
    await signOutAndClearBrowser(IDLE_SIGN_IN_PATH, "auth.auto_signed_out");
  }, []);

  // Activity listeners.
  const markActivityRef = useRef(markActivity);
  markActivityRef.current = markActivity;
  useEffect(() => {
    const now = Date.now();
    // Opening a page is activity; a shared, newer time from another tab wins.
    const shared = readNumber(IDLE_LAST_ACTIVITY_KEY);
    localActivityRef.current = latestActivity(now, shared);
    if (shared === null || now >= shared) writeNumber(IDLE_LAST_ACTIVITY_KEY, now);
    // A fresh sign-in clears any old signed-out marker.
    try {
      window.localStorage.removeItem(IDLE_SIGNED_OUT_KEY);
    } catch {
      // ignore
    }

    const onActivity = () => markActivityRef.current();
    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, onActivity, { passive: true, capture: true });
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === IDLE_SIGNED_OUT_KEY && e.newValue) followRef.current();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      for (const type of ACTIVITY_EVENTS) {
        window.removeEventListener(type, onActivity, { capture: true } as EventListenerOptions);
      }
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // The clock. Callbacks and the timeout live in refs so this effect runs once
  // and its listeners are never re-registered.
  const timeoutRef = useRef<number | null>(null);
  timeoutRef.current = timeoutMs;
  const followRef = useRef(followSignOut);
  followRef.current = followSignOut;
  const signOutRef = useRef(signOutForIdle);
  signOutRef.current = signOutForIdle;
  useEffect(() => {
    const check = () => {
      const limit = timeoutRef.current;
      if (limit === null || signingOutRef.current) return;
      if (readNumber(IDLE_SIGNED_OUT_KEY) !== null) {
        followRef.current();
        return;
      }
      const last = latestActivity(localActivityRef.current, readNumber(IDLE_LAST_ACTIVITY_KEY));
      const state = idleState(Date.now(), last, limit);
      if (state.phase === "expired") {
        void signOutRef.current();
        return;
      }
      setWarningRemainingMs(state.phase === "warning" ? state.remainingMs : null);
    };
    const id = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  // Re-check right away when the office changes the timeout.
  useEffect(() => {
    if (timeoutMs !== null) document.dispatchEvent(new Event("visibilitychange"));
  }, [timeoutMs]);

  const staySignedIn = () => {
    const now = Date.now();
    localActivityRef.current = now;
    lastWriteRef.current = now;
    writeNumber(IDLE_LAST_ACTIVITY_KEY, now);
    setWarningRemainingMs(null);
  };

  useEffect(() => {
    if (warningRemainingMs !== null) stayButtonRef.current?.focus();
  }, [warningRemainingMs !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (warningRemainingMs === null) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[120] flex justify-center px-4 sm:justify-end sm:pr-6">
      <div
        aria-labelledby="idle-logout-title"
        aria-live="polite"
        className="pointer-events-auto w-full max-w-xs rounded-2xl border border-[#2c4a63] bg-[#15283a] p-4 text-[#e7f3fb] shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
        data-brand="blue"
        data-tone="dark"
        role="alertdialog"
      >
        <h2 className="text-base font-semibold text-[#e7f3fb]" id="idle-logout-title">
          You&apos;ll Be Signed Out Soon
        </h2>
        <p className="mt-2 text-3xl font-semibold tabular-nums text-[#9ed4f5]" data-testid="idle-countdown">
          {formatCountdown(warningRemainingMs)}
        </p>
        <div className="mt-3 flex justify-end">
          <Button onClick={staySignedIn} ref={stayButtonRef} variant="primary">
            Stay Signed In
          </Button>
        </div>
      </div>
    </div>
  );
}
