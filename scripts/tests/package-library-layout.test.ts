/**
 * Package Library: grip-only drag, two-column cards, Copy Tier,
 * Add New Package, and treatment-line reorder.
 * Run: npx tsx scripts/tests/package-library-layout.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  moveItemInOrder,
  nextCopiedTierName,
  shiftItemInOrder,
} from "../../src/lib/billing-macros";

const src = readFileSync(
  new URL("../../src/components/package-builder-settings-panel.tsx", import.meta.url),
  "utf8",
);
const hook = readFileSync(
  new URL("../../src/hooks/use-billing-macros.ts", import.meta.url),
  "utf8",
);

const familyHandle = src.slice(src.indexOf('aria-label="Drag to reorder family"'));
assert.ok(familyHandle.startsWith("aria-label="), "family grip is present");
assert.match(familyHandle.slice(0, 800), /\bdraggable\b/, "family grip is the drag source");

const tierHandle = src.slice(src.indexOf('aria-label="Drag to reorder tier"'));
assert.ok(tierHandle.startsWith("aria-label="), "tier grip is present");
assert.match(tierHandle.slice(0, 900), /\bdraggable\b/, "tier grip is the drag source");

const lineHandle = src.slice(src.indexOf('aria-label="Drag to reorder treatment line"'));
assert.ok(lineHandle.startsWith("aria-label="), "treatment-line grip is present");
assert.match(lineHandle.slice(0, 900), /\bdraggable\b/, "treatment-line grip is the drag source");

const draggableLines = src
  .split("\n")
  .map((line, i) => ({ i: i + 1, line }))
  .filter(({ line }) => /\bdraggable\b/.test(line));
assert.equal(draggableLines.length, 3, "only the three grip handles are draggable");

assert.equal(src.includes("draggable={editingFamily"), false, "family header is not draggable");
assert.equal(/data-tier-card[\s\S]{0,250}\bdraggable\b/.test(src), false, "the tier card itself is not draggable");
assert.ok(src.includes("handleFamilyDrop"), "dropping a family on a family still reorders");
assert.ok(src.includes("handleTierDrop"), "dropping a tier on a tier still reorders within or across families");

assert.ok(src.includes("@container"), "tier grid is sized by the panel, not only the viewport");
assert.ok(src.includes("@4xl:grid-cols-2"), "wide panels show two tier columns");
assert.ok(src.includes("grid-cols-1"), "narrow and mobile stay one column");
assert.equal(src.includes("min-w-[640px]"), false, "treatment lines can shrink inside a half-width card");

assert.equal(src.includes("Drag the family header"), false, "no drag explainer");
assert.equal(src.includes("Group tiers (Gold / Silver / Bronze)"), false, "no library explainer paragraph");
assert.equal(src.includes("Add New Family"), false, "old Add New Family heading is gone");
assert.equal(src.includes("First Tier Name"), false, "new package form does not ask for a first tier");
assert.ok(src.includes("Add New Package"), "form is labeled Add New Package");
assert.ok(src.includes("Package Name"), "new package form asks only for the package name");
assert.ok(src.includes('name: "New Tier"'), "a new package starts with one blank New Tier");
assert.ok(src.includes("Copy Tier"), "each tier card has a Copy Tier button");
assert.ok(src.includes("duplicatePackage"), "copy uses the hook that inserts after the original");
assert.ok(src.includes("Move treatment up") && src.includes("Move treatment down"), "up/down arrows are a touch fallback");
assert.ok(src.includes("reorderPackageTreatments") && src.includes("shiftPackageTreatment"), "line order is saved through the library hook");
assert.ok(hook.includes("saveBillingMacroLibrary"), "library writes still go through the cloud-backed save");
assert.ok(hook.includes("nextCopiedTierName"), "copied tier names stay unique in the family");
assert.ok(hook.includes("packages.splice(index + 1, 0, copy)"), "the copy is inserted right after the original");
assert.match(hook, /items: source\.items\.map/, "the copy includes every treatment line");

// Copy naming
assert.equal(nextCopiedTierName(["Bronze"], "Bronze"), "Bronze Copy");
assert.equal(nextCopiedTierName(["Bronze", "Bronze Copy"], "Bronze"), "Bronze Copy 2");
assert.equal(nextCopiedTierName(["Gold Copy"], "Gold"), "Gold Copy 2");
assert.equal(nextCopiedTierName([], ""), "Tier Copy");

// Line order: EMS, Massage, CMT — drag CMT before Massage, or bump EMS down.
const lines = [
  { treatmentId: "ems", visits: 12 },
  { treatmentId: "massage", visits: 12 },
  { treatmentId: "cmt", visits: 12 },
];
const id = (item: { treatmentId: string }) => item.treatmentId;
assert.deepEqual(
  moveItemInOrder(lines, id, "cmt", "massage").map(id),
  ["ems", "cmt", "massage"],
);
assert.deepEqual(shiftItemInOrder(lines, id, "ems", 1).map(id), ["massage", "ems", "cmt"]);
assert.deepEqual(shiftItemInOrder(lines, id, "ems", -1).map(id), ["ems", "massage", "cmt"], "up on the first line is a no-op");
assert.deepEqual(shiftItemInOrder(lines, id, "cmt", 1).map(id), ["ems", "massage", "cmt"], "down on the last line is a no-op");
assert.equal(moveItemInOrder(lines, id, "ems", "missing"), lines);

console.log("package-library-layout ok");
