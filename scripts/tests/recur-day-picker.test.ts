/**
 * Recurs Every weekday chips follow the theme instead of pale light-theme fills.
 * Run: npx tsx scripts/tests/recur-day-picker.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const modal = readFileSync("src/components/new-appointment-modal.tsx", "utf8");
const page = readFileSync("src/app/(portal)/appointments/page.tsx", "utf8");
const picker = readFileSync("src/components/recur-day-picker.tsx", "utf8");
const css = readFileSync("src/app/globals.css", "utf8");

for (const src of [modal, page, picker, css]) {
  assert.doesNotMatch(src, /#dce4ea|#eef2f5/);
}

assert.match(modal, /Only office-open days are selectable\./);
assert.match(page, /Only office-open days are selectable\./);
assert.match(modal, /<RecurDayPicker/);
assert.match(page, /<RecurDayPicker/);
assert.equal((modal.match(/<RecurDayPicker/g) ?? []).length, 2);

assert.match(picker, /disabled=\{!open\}/);
assert.match(picker, /if \(!open\) return/);
assert.match(picker, /aria-pressed=\{selected\}/);
assert.match(picker, /short: "Th"/);

assert.match(css, /\.recur-day\[aria-pressed="true"\]/);
assert.match(css, /\.recur-day:disabled/);
assert.match(css, /background: var\(--bg-canvas\)/);
assert.match(css, /background: var\(--brand-primary\)/);

console.log("recur-day-picker ok");
