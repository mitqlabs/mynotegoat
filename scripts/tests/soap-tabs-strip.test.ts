/**
 * SOAP section tabs (Subjective / Objective / Assessment / Plan) sit on a
 * solid strip with a gap below, so the scrolled note never shows through or
 * runs up under the pills. Run: npx tsx scripts/tests/soap-tabs-strip.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync("src/components/encounter-workspace.tsx", "utf8");
const i = src.indexOf("data-soap-tabs");
assert.ok(i > 0, "tab strip marker present");
const tag = src.slice(src.lastIndexOf("<div", i), i);
for (const cls of ["bg-[var(--bg-panel)]", "z-10", "relative", "mb-2", "pb-2", "border-b", "-mx-3", "px-3"]) {
  assert.ok(tag.includes(cls), `tab strip has ${cls}`);
}
assert.equal((src.match(/data-soap-tabs/g) ?? []).length, 1, "one shared tab row");
console.log("ok - SOAP tabs sit on a solid strip with space below");
