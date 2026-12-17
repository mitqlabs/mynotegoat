/**
 * Idle auto sign-out timer rules: allowed timeouts, default 15 minutes,
 * warning one minute before, expiry, cross-tab "latest activity", countdown text.
 * Run: npx tsx scripts/tests/idle-logout.test.ts
 */
import assert from "node:assert/strict";
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  IDLE_TIMEOUT_OPTIONS,
  IDLE_WARNING_MS,
  formatCountdown,
  idleState,
  idleTimeoutMs,
  latestActivity,
  normalizeIdleTimeoutMinutes,
} from "../../src/lib/idle-logout";
import { getDefaultOfficeSettings, normalizeOfficeSettings } from "../../src/lib/office-settings";

// ---- settings ----
assert.deepEqual([...IDLE_TIMEOUT_OPTIONS], [15, 30, 45, 60]);
assert.equal(DEFAULT_IDLE_TIMEOUT_MINUTES, 15);
for (const m of IDLE_TIMEOUT_OPTIONS) assert.equal(normalizeIdleTimeoutMinutes(m), m);
assert.equal(normalizeIdleTimeoutMinutes("30"), 30);
for (const bad of [undefined, null, 0, 1, 5, 7, 10, 120, -15, "abc", NaN, {}]) {
  assert.equal(normalizeIdleTimeoutMinutes(bad), 15, `bad value ${String(bad)} → 15`);
}
assert.equal(idleTimeoutMs(15), 15 * 60_000);
assert.equal(idleTimeoutMs(undefined), 15 * 60_000);

// Office settings carry the timeout (cloud-backed), default 15, bad values → 15.
assert.equal(getDefaultOfficeSettings().idleTimeoutMinutes, 15);
assert.equal(normalizeOfficeSettings({ officeName: "Demo" }).idleTimeoutMinutes, 15);
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: 30 }).idleTimeoutMinutes, 30);
assert.equal(normalizeOfficeSettings({ idleTimeoutMinutes: 7 }).idleTimeoutMinutes, 15);

// ---- phases (15 minutes) ----
const MIN = 60_000;
const t15 = idleTimeoutMs(15);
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
assert.equal(idleState(start + 44 * MIN, start, idleTimeoutMs(45)).phase, "warning");
assert.equal(idleState(start + 45 * MIN, start, idleTimeoutMs(45)).phase, "expired");
assert.equal(idleState(start + 29 * MIN, start, idleTimeoutMs(30)).phase, "warning");
assert.equal(idleState(start + 30 * MIN, start, idleTimeoutMs(30)).phase, "expired");
assert.equal(idleState(start + 58 * MIN, start, idleTimeoutMs(60)).phase, "active");
assert.equal(idleState(start + 59 * MIN, start, idleTimeoutMs(60)).phase, "warning");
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

console.log("idle-logout.test.ts: all passed");
