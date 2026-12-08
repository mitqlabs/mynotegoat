/**
 * Demo passcode: the demo opens only with the right passcode, stays closed
 * when DEMO_PASSCODE is not set, and no page signs in on its own.
 * Run: npx tsx scripts/tests/demo-passcode.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  clearWrongTries,
  demoPasscodeConfigured,
  passcodeMatches,
  recordWrongTry,
  tooManyWrongTries,
} from "../../src/lib/demo-passcode";

assert.equal(passcodeMatches("goat-1234", "goat-1234"), true);
assert.equal(passcodeMatches("  goat-1234 ", "goat-1234"), true);
assert.equal(passcodeMatches("goat-1235", "goat-1234"), false);
assert.equal(passcodeMatches("", "goat-1234"), false);
assert.equal(passcodeMatches(undefined, "goat-1234"), false);
assert.equal(passcodeMatches({ a: 1 }, "goat-1234"), false);
// Fail closed when the server has no passcode.
assert.equal(passcodeMatches("", ""), false);
assert.equal(passcodeMatches("anything", undefined), false);
assert.equal(demoPasscodeConfigured(undefined), false);
assert.equal(demoPasscodeConfigured("   "), false);
assert.equal(demoPasscodeConfigured("x"), true);

const t0 = 1_000_000;
for (let i = 0; i < 4; i += 1) recordWrongTry("1.2.3.4", t0 + i);
assert.equal(tooManyWrongTries("1.2.3.4", t0 + 10), false);
recordWrongTry("1.2.3.4", t0 + 5);
assert.equal(tooManyWrongTries("1.2.3.4", t0 + 10), true);
assert.equal(tooManyWrongTries("5.6.7.8", t0 + 10), false);
assert.equal(tooManyWrongTries("1.2.3.4", t0 + 16 * 60 * 1000), false);
clearWrongTries("1.2.3.4");

const route = readFileSync("src/app/api/demo/login/route.ts", "utf8");
assert.match(route, /process\.env\.DEMO_PASSCODE/);
assert.ok(route.indexOf("passcodeMatches(body.passcode") < route.indexOf("signInWithPassword"), "passcode checked before sign-in");

for (const file of ["src/app/demo/page.tsx", "src/app/auth/login/login-client.tsx"]) {
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /startDemoSession/, `${file} must not sign in to the demo on its own`);
  assert.match(text, /DemoPasscode(Box|Dialog)/, `${file} shows the passcode box`);
}
const box = readFileSync("src/components/demo-passcode-box.tsx", "utf8");
assert.doesNotMatch(box, /DEMO_PASSCODE|DEMO_USER_PASSWORD|DEMO_USER_EMAIL/);
assert.doesNotMatch(box, /useEffect\([^)]*startDemoSession/, "the box must not sign in on load");
assert.equal((box.match(/startDemoSession\(/g) ?? []).length, 1, "sign-in only from the form submit");

console.log("demo-passcode tests passed");
