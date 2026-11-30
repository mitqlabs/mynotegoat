/**
 * A Device code is shown only when it was saved.
 * Run: npx tsx scripts/tests/shortcut-code.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planDeviceCode } from "../../src/lib/shortcut-code";

const saved = `ngr_${"ab".repeat(32)}`;
const other = `ngr_${"cd".repeat(32)}`;

assert.deepEqual(planDeviceCode({ saved, posted: other, hashMatches: false }), {
  show: saved,
  savePosted: false,
  needsCode: false,
});
assert.deepEqual(planDeviceCode({ saved: null, posted: saved, hashMatches: true }), {
  show: null,
  savePosted: true,
  needsCode: false,
});
assert.deepEqual(planDeviceCode({ saved: null, posted: saved, hashMatches: false }), {
  show: null,
  savePosted: false,
  needsCode: true,
});
assert.deepEqual(planDeviceCode({ saved: null, posted: "", hashMatches: false }), {
  show: null,
  savePosted: false,
  needsCode: true,
});
assert.deepEqual(planDeviceCode({ saved: "not-a-code", posted: "", hashMatches: false }).needsCode, true);

const section = readFileSync("src/components/create-shortcut-section.tsx", "utf8");
assert.match(section, /Get a new code/);
assert.match(section, /Older shortcuts on this Device must be re-added/);
assert.match(section, /payload\.deviceCode/);
assert.doesNotMatch(section, /response\.status === 409/);
assert.doesNotMatch(section, /setDeviceCode\(token\)/);
assert.doesNotMatch(section, /setDeviceCode\(posted\)/);

const route = readFileSync("src/app/api/reminders/shortcut/route.ts", "utf8");
assert.match(route, /genericShortcutLinks/);
assert.match(route, /openShortcutToken/);
assert.match(route, /saveShortcutToken/);
assert.match(route, /replaceCode/);
assert.doesNotMatch(route, /shortcutForTicket/);
assert.doesNotMatch(route, /needsToken: true/);

const fileRoute = readFileSync("src/app/api/reminders/shortcut/[file]/route.ts", "utf8");
assert.match(fileRoute, /readSignedNoteGoatShortcut/);
assert.doesNotMatch(fileRoute, /shortcutForTicket/);

console.log("shortcut-code: all checks passed");
