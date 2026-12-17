/**
 * Idle auto sign-out timer rules, "When Browser Closes" / "Never" options,
 * browser-close session cookie rules, and safe multi-window return-path rules.
 * Run: npx tsx scripts/tests/idle-logout.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BROWSER_SESSION_COOKIE_NAME,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  IDLE_TIMEOUT_MINUTE_OPTIONS,
  IDLE_TIMEOUT_OPTIONS,
  IDLE_WARNING_MS,
  browserSessionCookieString,
  buildLoginPath,
  clearBrowserSessionCookieString,
  evaluateBrowserCloseSession,
  formatCountdown,
  hasBrowserSessionCookie,
  idleState,
  idleTimeoutActivitySummary,
  idleTimeoutLabel,
  idleTimeoutMs,
  latestActivity,
  normalizeIdleTimeoutMinutes,
  safeAppReturnPath,
} from "../../src/lib/idle-logout";
import { getDefaultOfficeSettings, normalizeOfficeSettings } from "../../src/lib/office-settings";

// ---- settings ----
assert.deepEqual([...IDLE_TIMEOUT_MINUTE_OPTIONS], [15, 30, 45, 60]);
assert.deepEqual([...IDLE_TIMEOUT_OPTIONS], [15, 30, 45, 60, "browser_close", "never"]);
assert.equal(DEFAULT_IDLE_TIMEOUT_MINUTES, 15);
for (const opt of IDLE_TIMEOUT_OPTIONS) assert.equal(normalizeIdleTimeoutMinutes(opt), opt);
assert.equal(normalizeIdleTimeoutMinutes("30"), 30);
assert.equal(normalizeIdleTimeoutMinutes(" browser_close "), "browser_close");
assert.equal(normalizeIdleTimeoutMinutes(" never "), "never");
for (const bad of [undefined, null, 0, 1, 5, 7, 10, 120, -15, "abc", "always", NaN, {}]) {
  assert.equal(normalizeIdleTimeoutMinutes(bad), 15, `bad value ${String(bad)} → 15`);
}
assert.equal(idleTimeoutMs(15), 15 * 60_000);
assert.equal(idleTimeoutMs(undefined), 15 * 60_000);
assert.equal(idleTimeoutMs("browser_close"), null);
assert.equal(idleTimeoutMs("never"), null);

// Title Case labels & Activity Log summaries
assert.equal(idleTimeoutLabel(15), "15 Minutes");
assert.equal(idleTimeoutLabel(60), "60 Minutes");
assert.equal(idleTimeoutLabel("browser_close"), "When Browser Closes");
assert.equal(idleTimeoutLabel("never"), "Never");
assert.equal(idleTimeoutActivitySummary(30), "Auto sign-out after inactivity set to 30 minutes");
assert.equal(idleTimeoutActivitySummary("browser_close"), "Auto sign-out set to When Browser Closes");
assert.equal(idleTimeoutActivitySummary("never"), "Auto sign-out set to Never");

// Office settings carry the timeout (cloud-backed), default 15, bad values → 15.
assert.equal(getDefaultOfficeSettings().idleTimeoutMinutes, 15);
assert.equal(normalizeOfficeSettings({ officeName: "Demo" }).idleTimeoutMinutes, 15);
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: 30 }).idleTimeoutMinutes, 30);
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: "browser_close" as unknown as number }).idleTimeoutMinutes, "browser_close");
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: "never" as unknown as number }).idleTimeoutMinutes, "never");
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: 7 }).idleTimeoutMinutes, 15);

// ---- browser-close session cookie & armed state ----
{
  const httpCookie = browserSessionCookieString(false);
  const httpsCookie = browserSessionCookieString(true);
  assert.equal(httpCookie, `${BROWSER_SESSION_COOKIE_NAME}=1; Path=/; SameSite=Lax`);
  assert.equal(httpsCookie, `${BROWSER_SESSION_COOKIE_NAME}=1; Path=/; SameSite=Lax; Secure`);
  assert.doesNotMatch(httpCookie, /Expires=|Max-Age=/i, "session cookie must have no Expires or Max-Age");
  assert.doesNotMatch(httpsCookie, /Expires=|Max-Age=/i, "session cookie must have no Expires or Max-Age");
  assert.match(clearBrowserSessionCookieString(true), /Max-Age=0/);

  assert.equal(hasBrowserSessionCookie(""), false);
  assert.equal(hasBrowserSessionCookie("other=1"), false);
  assert.equal(hasBrowserSessionCookie(`${BROWSER_SESSION_COOKIE_NAME}=0`), false);
  assert.equal(hasBrowserSessionCookie(`${BROWSER_SESSION_COOKIE_NAME}=1`), true);
  assert.equal(hasBrowserSessionCookie(`foo=bar; ${BROWSER_SESSION_COOKIE_NAME}=1; baz=qux`), true);

  assert.equal(evaluateBrowserCloseSession({ hasCookie: true, isArmed: true }), "stay");
  assert.equal(evaluateBrowserCloseSession({ hasCookie: true, isArmed: false }), "stay");
  assert.equal(evaluateBrowserCloseSession({ hasCookie: false, isArmed: true }), "sign-out");
  assert.equal(evaluateBrowserCloseSession({ hasCookie: false, isArmed: false }), "arm");
}

// ---- safe return paths & login URL builder ----
{
  assert.equal(safeAppReturnPath("/patients/abc-123"), "/patients/abc-123");
  assert.equal(safeAppReturnPath("/patients/abc-123?tab=notes#top"), "/patients/abc-123?tab=notes#top");
  assert.equal(safeAppReturnPath("/case-flow?filter=mri"), "/case-flow?filter=mri");
  assert.equal(safeAppReturnPath("/goat?q=hello"), "/goat?q=hello");
  assert.equal(safeAppReturnPath("/"), "/");

  for (const bad of [
    undefined,
    null,
    "",
    "   ",
    "https://evil.com/patients",
    "http://evil.com",
    "//evil.com/patients",
    "/\\evil.com",
    "/patients\\evil",
    "javascript:alert(1)",
    "patients/abc",
    "/auth",
    "/auth/login",
    "/auth/login?next=/patients/1",
    "/auth/pending",
    "/api/patients",
    "/patients\nSet-Cookie:x=1",
  ]) {
    assert.equal(safeAppReturnPath(bad), null, `unsafe return path rejected: ${String(bad)}`);
  }

  assert.equal(buildLoginPath(), "/auth/login");
  assert.equal(buildLoginPath({ next: "/" }), "/auth/login");
  assert.equal(buildLoginPath({ idle: true }), "/auth/login?idle=1");
  assert.equal(
    buildLoginPath({ next: "/patients/p1?tab=files", idle: true }),
    "/auth/login?idle=1&next=%2Fpatients%2Fp1%3Ftab%3Dfiles",
  );
  assert.equal(
    buildLoginPath({ next: "/case-flow", idle: false }),
    "/auth/login?next=%2Fcase-flow",
  );
  assert.equal(buildLoginPath({ next: "//evil.com", idle: true }), "/auth/login?idle=1");
}

// ---- phases (15 minutes) ----
const MIN = 60_000;
const t15 = idleTimeoutMs(15)!;
const start = 1_000_000;
assert.equal(IDLE_WARNING_MS, MIN);
assert.deepEqual(idleState(start, start, t15), { phase: "active", remainingMs: t15 });
assert.equal(idleState(start + 13 * MIN, start, t15).phase, "active");
assert.equal(idleState(start + 14 * MIN - 1, start, t15).phase, "active");
assert.deepEqual(idleState(start + 14 * MIN, start, t15), { phase: "warning", remainingMs: MIN });
assert.deepEqual(idleState(start + 14 * MIN + 30_000, start, t15), { phase: "warning", remainingMs: 30_000 });
assert.deepEqual(idleState(start + 15 * MIN, start, t15), { phase: "expired", remainingMs: 0 });
assert.equal(idleState(start + 60 * MIN, start, t15).phase, "expired");
// Clock went backwards → treated as just active, never expired.
assert.equal(idleState(start - 5 * MIN, start, t15).phase, "active");

// ---- other timeouts ----
assert.equal(idleState(start + 44 * MIN, start, idleTimeoutMs(45)!).phase, "warning");
assert.equal(idleState(start + 45 * MIN, start, idleTimeoutMs(45)!).phase, "expired");
assert.equal(idleState(start + 29 * MIN, start, idleTimeoutMs(30)!).phase, "warning");
assert.equal(idleState(start + 30 * MIN, start, idleTimeoutMs(30)!).phase, "expired");
assert.equal(idleState(start + 58 * MIN, start, idleTimeoutMs(60)!).phase, "active");
assert.equal(idleState(start + 59 * MIN, start, idleTimeoutMs(60)!).phase, "warning");
// Short test timeout (20 s): warning covers at most half, so it doesn't start at once.
assert.equal(idleState(start + 5_000, start, 20_000).phase, "active");
assert.equal(idleState(start + 10_000, start, 20_000).phase, "warning");

// ---- cross-tab activity ----
assert.equal(latestActivity(100, 500), 500, "another tab was active more recently");
assert.equal(latestActivity(900, 500), 900);
assert.equal(latestActivity(900, null), 900);
assert.equal(latestActivity(900, undefined), 900);
assert.equal(latestActivity(900, NaN), 900);
// Tab A idle 14.5 min, tab B active 10 s ago → still active everywhere.
{
  const now = start + 14.5 * MIN;
  const last = latestActivity(start, now - 10_000);
  assert.equal(idleState(now, last, t15).phase, "active");
}

// ---- countdown text ----
assert.equal(formatCountdown(60_000), "1:00");
assert.equal(formatCountdown(59_001), "1:00");
assert.equal(formatCountdown(59_000), "0:59");
assert.equal(formatCountdown(9_200), "0:10");
assert.equal(formatCountdown(1), "0:01");
assert.equal(formatCountdown(0), "0:00");
assert.equal(formatCountdown(-5), "0:00");

// ---- wiring checks ----
{
  const loginPage = readFileSync("src/app/auth/login/page.tsx", "utf8");
  assert.ok(loginPage.includes("safeAppReturnPath(nextRaw)"), "login page accepts validated internal return paths");

  const loginClient = readFileSync("src/app/auth/login/login-client.tsx", "utf8");
  assert.ok(loginClient.includes("if (disabledNoticeRef.current || verifyNoticeRef.current) return;"), "never auto-redirects on disabled/verify notice");
  assert.match(loginClient, /onAuthStateChange/, "listens for cross-tab Supabase auth state changes");
  assert.ok(loginClient.includes('addEventListener("storage"'), "listens for cross-tab storage events");
  assert.ok(loginClient.includes("markBrowserSessionActive()"), "sets browser session cookie on sign-in");
}

console.log("idle-logout.test.ts: all passed");
