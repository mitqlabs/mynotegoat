/**
 * Office cell on Patient List and Case List: slim outlined control, not a shaded pill.
 * Style-only source checks. Save behavior stays in office-assign.test.ts.
 * Run: npx tsx scripts/tests/office-cell-menu.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../src/components/office-cell-menu.tsx", import.meta.url), "utf8");

assert.equal(src.includes("rounded-full"), false, "office cell must not be a rounded pill");
assert.equal(src.includes("bg-[var(--bg-soft)]"), false, "office cell must not use the shaded soft fill");
assert.equal(src.includes("bg-white"), false, "office cell and its menu must not use a fixed white fill");
assert.equal(src.includes("▾"), false, "office cell must not use a heavy black triangle");
assert.ok(src.includes("border-[var(--line-soft)]"), "office cell uses the theme border");
assert.ok(src.includes("bg-transparent"), "office cell background stays transparent");
assert.ok(src.includes("text-sm font-normal"), "office cell uses normal text size and weight");
assert.ok(
  src.includes('assigned ? "text-[var(--text-main)]" : "text-[var(--text-muted)]"'),
  "No office set uses muted gray",
);
assert.ok(src.includes("bg-[var(--bg-panel)]"), "the open menu uses the theme panel, including in dark mode");
assert.ok(src.includes("strokeWidth=\"1.25\"") || src.includes("strokeWidth='1.25'"), "chevron is a thin stroke");
assert.ok(src.includes("officePatch(id)"), "picking an office still saves through officePatch");
assert.ok(src.includes("forceSyncNow()"), "picking an office still forces a sync");
console.log("office-cell-menu style checks passed");
