/**
 * Demo passcode check (server only).
 *
 * The demo office opens only when the visitor types the passcode that Mike
 * hands out. The passcode lives in the server environment variable
 * DEMO_PASSCODE. It is never sent to the browser and never written to git.
 *
 * If DEMO_PASSCODE is not set, the demo stays closed (fail closed).
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const DEMO_PASSCODE_ENV = "DEMO_PASSCODE";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time compare of two strings (hashes first so lengths do not leak). */
export function passcodeMatches(given: unknown, expected: string | undefined): boolean {
  const want = (expected ?? "").trim();
  if (!want) return false;
  if (typeof given !== "string") return false;
  const got = given.trim();
  if (!got) return false;
  return timingSafeEqual(digest(got), digest(want));
}

export function demoPasscodeConfigured(expected: string | undefined): boolean {
  return Boolean((expected ?? "").trim());
}

// ── Guessing limit ────────────────────────────────────────────────────
// Per server instance, per caller address. Serverless instances are not
// shared, so this slows guessing down rather than stopping it cold.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_WRONG = 5;
const wrongTries = new Map<string, { count: number; firstAt: number }>();

export function tooManyWrongTries(key: string, now = Date.now()): boolean {
  const entry = wrongTries.get(key);
  if (!entry) return false;
  if (now - entry.firstAt > WINDOW_MS) {
    wrongTries.delete(key);
    return false;
  }
  return entry.count >= MAX_WRONG;
}

export function recordWrongTry(key: string, now = Date.now()): void {
  const entry = wrongTries.get(key);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    wrongTries.set(key, { count: 1, firstAt: now });
    return;
  }
  entry.count += 1;
}

export function clearWrongTries(key: string): void {
  wrongTries.delete(key);
}
