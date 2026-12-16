/**
 * Price Schedules: dated price lists by date of service.
 *
 * Mike (12/10/2026): prices change in 2027. A November 2026 visit worked on
 * in January 2027 must get 2026 prices; 2027 visits get 2027 prices. Saved
 * charges never change. Lists are labeled by year range ("2024–2026",
 * "2027–Present").
 *
 * Run: npx tsx scripts/tests/price-schedules.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  copyPricesForNewList,
  crossesPriceCutover,
  normalizePriceSchedules,
  packagePriceFor,
  basePriceOf,
  basePriceSnapshot,
  currentPriceOf,
  priceFor,
  priceForCharge,
  priceForCopiedCharge,
  priceForMacroOptionCharge,
  priceListLabelFor,
  priceListLabels,
  scheduleFor,
  type PriceScheduleConfig,
} from "../../src/lib/price-schedules";
import { shortPriceListLabel } from "../../src/components/price-list-chip";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// Made-up office: two treatments, one package.
const library = {
  treatments: [
    { id: "tx-cmt", name: "Chiropractic Adjustment", procedureCode: "98940", modifier: "", unitPrice: 65, defaultUnits: 1, active: true },
    { id: "tx-massage", name: "Therapeutic Massage", procedureCode: "97124", modifier: "", unitPrice: 45, defaultUnits: 1, active: true },
  ],
  packages: [{ id: "pkg-gold", name: "Gold", totalVisits: 10, discountedPrice: 500, items: [], active: true }],
};
const none: PriceScheduleConfig = { schedules: [] };
const y2027: PriceScheduleConfig = normalizePriceSchedules({
  baseFromYear: 2024,
  schedules: [
    { id: "ps-2027", effectiveFrom: "01/01/2027", prices: { "tx-cmt": 75, "tx-massage": 50 }, packagePrices: { "pkg-gold": 550 } },
  ],
});
const jan2027 = new Date(2027, 0, 15);

// ── Cutover date ─────────────────────────────────────────────────────
assert.equal(priceFor("tx-cmt", "12/31/2026", library, y2027), 65, "the day before: current prices");
assert.equal(priceFor("tx-cmt", "01/01/2027", library, y2027), 75, "ON the Effective Date: new prices");
assert.equal(priceFor("tx-cmt", "2027-01-02", library, y2027), 75, "ISO dates work too");
// November 2026 visit worked on in January 2027 → 2026 prices.
assert.equal(priceFor("tx-cmt", "11/14/2026", library, y2027, jan2027), 65, "Nov 2026 visit charted in Jan 2027 keeps 2026 prices");
assert.equal(priceFor("tx-cmt", "", library, y2027, jan2027), 75, "a visit with no date counts as today");
assert.equal(priceFor("tx-missing", "01/05/2027", library, y2027), null, "unknown treatment");

// No lists = exactly the Treatment Macros price, whatever the date.
assert.equal(priceFor("tx-cmt", "01/01/2030", library, none), 65);
assert.equal(scheduleFor("01/01/2030", none), null);

// ── Labels (year ranges) ─────────────────────────────────────────────
assert.deepEqual(priceListLabels(none).map((l) => l.label), ["Current Prices"]);
assert.deepEqual(priceListLabels(y2027).map((l) => l.label), ["2024–2026", "2027–Present"]);
assert.equal(priceListLabels(y2027)[0].through, "12/31/2026");
const noYear = normalizePriceSchedules({ schedules: [{ id: "a", effectiveFrom: "01/01/2027", prices: {} }] });
assert.deepEqual(priceListLabels(noYear).map((l) => l.label), ["Through 2026", "2027–Present"], "first year unknown");
const multi = normalizePriceSchedules({
  baseFromYear: 2023,
  schedules: [
    { id: "b", effectiveFrom: "01/01/2028", prices: { "tx-cmt": 80 } },
    { id: "a", effectiveFrom: "01/01/2027", prices: { "tx-cmt": 75 } },
  ],
});
assert.deepEqual(priceListLabels(multi).map((l) => l.label), ["2023–2026", "2027", "2028–Present"], "multiple years, sorted");
assert.equal(priceFor("tx-cmt", "06/01/2027", library, multi), 75);
assert.equal(priceFor("tx-cmt", "06/01/2028", library, multi), 80);
assert.equal(priceFor("tx-massage", "06/01/2028", library, multi), 45, "not set on the list → Treatment Macros price");
const midYear = normalizePriceSchedules({ baseFromYear: 2024, schedules: [{ id: "a", effectiveFrom: "07/01/2027", prices: {} }] });
assert.deepEqual(priceListLabels(midYear).map((l) => l.label), ["2024–2027", "2027–Present"]);
assert.equal(priceListLabelFor("11/14/2026", y2027), "2024–2026");
assert.equal(priceListLabelFor("01/01/2027", y2027), "2027–Present");

// Normalize: bad rows dropped, one list per start date, junk prices cleaned.
const messy = normalizePriceSchedules({
  schedules: [
    { id: "x", effectiveFrom: "not a date", prices: {} },
    { id: "a", effectiveFrom: "1/1/27", prices: { "tx-cmt": "70", bad: "abc", neg: -5 } },
    { id: "dup", effectiveFrom: "01/01/2027", prices: {} },
  ],
});
assert.equal(messy.schedules.length, 1);
assert.equal(messy.schedules[0].effectiveFrom, "01/01/2027");
assert.deepEqual(messy.schedules[0].prices, { "tx-cmt": 70, neg: 0 });
assert.deepEqual(normalizePriceSchedules(null), { schedules: [] });

// ── Path 1: manual charge (Open Charges picker) ──────────────────────
const workspace = read("src/components/encounter-workspace.tsx");
assert.ok(
  workspace.includes("unitPrice: priceFor(treatment.id, selectedEncounter.encounterDate, billingMacros, priceSchedules) ?? treatment.unitPrice"),
  "manual add prices by the visit's date of service",
);
assert.ok(workspace.includes("${priceFor(entry.id, selectedEncounter.encounterDate, billingMacros, priceSchedules) ?? entry.unitPrice}"), "picker shows the visit-date price");
assert.ok(workspace.includes('testId="visit-price-list"'), "the visit shows which price list it uses");

// ── Path 2: macro option charge ──────────────────────────────────────
assert.equal(priceForMacroOptionCharge("97124", "12/15/2026", 44, library, y2027), 44, "before the cutover: the macro option's own price, as before");
assert.equal(priceForMacroOptionCharge("97124", "01/01/2027", 44, library, y2027), 50, "on/after: the 2027 list price");
assert.equal(priceForMacroOptionCharge("99999", "01/01/2027", 44, library, y2027), 44, "no matching treatment: macro option price");
assert.equal(priceForMacroOptionCharge("97124", "01/01/2027", 44, library, none), 44, "no lists: unchanged");
const notesHook = read("src/hooks/use-encounter-notes.ts");
assert.ok(notesHook.includes("priceForMacroOptionCharge(code, current.encounterDate, linkPrice, priceLibrary, priceSchedules)"), "reconcile prices new macro charges by the visit date");
assert.ok(notesHook.includes("// Adopt if not already linked. Preserve user-edited name/price/units."), "adopted (saved) charges keep their price");

// ── Path 3: SALT / Auto-Salt / Copy Charges (copied lines) ───────────
const nov = { treatmentMacroId: "tx-cmt", procedureCode: "98940", unitPrice: 60 }; // hand-edited $60 on a 2026 visit
assert.equal(priceForCopiedCharge(nov, "11/14/2026", "12/02/2026", library, y2027), 60, "same list: copy keeps the price (hand edits kept)");
assert.equal(priceForCopiedCharge(nov, "12/30/2026", "01/01/2027", library, y2027), 75, "into 2027: re-priced for the NEW visit's date");
assert.equal(priceForCopiedCharge({ ...nov, unitPrice: 75 }, "01/02/2027", "12/30/2026", library, y2027), 65, "back into 2026: 2026 price");
assert.equal(priceForCopiedCharge(nov, "11/14/2026", "01/05/2027", library, none), 60, "no lists: copy keeps the price, as before");
assert.equal(
  priceForCopiedCharge({ procedureCode: "97124", unitPrice: 45 }, "12/30/2026", "01/04/2027", library, y2027),
  50,
  "a copied line without a treatment id is matched by CPT code",
);
assert.equal(
  priceForCopiedCharge({ procedureCode: "ZZZ01", unitPrice: 12 }, "12/30/2026", "01/04/2027", library, y2027),
  12,
  "unknown code: copied price kept",
);
assert.ok(workspace.includes("unitPrice: copiedChargePrice(charge, sourceEncounter.encounterDate, encounterDateUs)"), "SALT into a new visit re-prices by the new visit's date");

// ── Path 4: bulk add (Auto-Salt + Copy Charges From Prior) ───────────
const bulkSites = workspace.split("unitPrice: copiedChargePrice(charge, saltSourceEncounter.encounterDate, selectedEncounter.encounterDate)").length - 1;
assert.equal(bulkSites, 2, "both addChargesBulk paths re-price by the visit's date");
assert.equal(workspace.includes("unitPrice: charge.unitPrice,\n        units: charge.units,"), false, "no copy path passes the old price straight through");

// ── Path 5: package purchase by purchase date ────────────────────────
const gold = library.packages[0];
assert.equal(packagePriceFor(gold, "12/31/2026", y2027), 500);
assert.equal(packagePriceFor(gold, "01/01/2027", y2027), 550);
assert.equal(packagePriceFor(gold, "01/01/2027", none), 500);
const packagesHook = read("src/hooks/use-patient-packages.ts");
assert.ok(packagesHook.includes("discountedPrice: packagePriceFor(input.template, purchaseDate, loadPriceSchedules())"), "purchase snapshot uses the purchase date's list");
// A package bought before the cutover stays frozen: visits applied later never re-price it.
assert.ok(read("src/lib/patient-packages.ts").includes("Frozen snapshot of the template at the moment of purchase."));

// ── Copy Current Prices ──────────────────────────────────────────────
const copied = copyPricesForNewList(library, y2027);
assert.deepEqual(copied.prices, { "tx-cmt": 75, "tx-massage": 50 }, "copies the latest list");
assert.deepEqual(copied.packagePrices, { "pkg-gold": 550 });
assert.deepEqual(copyPricesForNewList(library, none).prices, { "tx-cmt": 65, "tx-massage": 45 });

// ── Moving a visit across a cutover ──────────────────────────────────
assert.equal(crossesPriceCutover("12/30/2026", "01/02/2027", y2027), true);
assert.equal(crossesPriceCutover("12/01/2026", "12/30/2026", y2027), false);
assert.equal(crossesPriceCutover("12/30/2026", "01/02/2027", none), false);
const caseFile = read("src/components/patient-case-file.tsx");
assert.ok(caseFile.includes('title: "Reprice This Visit\'s Charges?", confirmLabel: "Yes, Reprice", cancelLabel: "No, Keep Prices", defaultCancel: true'), "prompt defaults to No");
assert.ok(caseFile.includes("if (repriceTo) {"), "charges only change on Yes");
assert.ok(read("src/components/app-dialog.tsx").includes("req.defaultCancel ? cancelRef.current"), "dialog can focus No first");

// Charge-level lookup by CPT when the id is gone.
assert.equal(priceForCharge({ procedureCode: "98940" }, "02/01/2027", 1, library, y2027), 75);
assert.equal(priceForCharge({ procedureCode: "nope" }, "02/01/2027", 1, library, y2027), 1);

// ── Storage: its own key, registered, never inside billing-macros ────
assert.ok(read("src/lib/cloud-key-registry.ts").includes('"casemate.price-schedules.v1": "workspace"'));
assert.ok(read("src/lib/cloud-state.ts").includes('"casemate.price-schedules.v1",'), "pulled from the cloud on boot");
assert.equal(read("src/lib/billing-macros.ts").includes("price-schedules"), false, "billing-macros.v1 is untouched");

// ── Settings UI labels (Title Case) ──────────────────────────────────
const section = read("src/components/price-schedules-section.tsx");
for (const label of ["Price Schedules", "Add Price Schedule", "Effective Date", "Copy Latest Prices", "Read Only", "Edit Prices", "View Prices", "In Use Now", "Upcoming"]) {
  assert.ok(section.includes(label), `label: ${label}`);
}
assert.ok(section.includes("treatment-table-grid"), "reuses the Treatment Macros table grid");
assert.ok(read("src/components/billing-macro-settings-panel.tsx").includes('from "@/components/treatment-table-grid"'));

console.log("price-schedules: all tests pass");

// ── v2: prices live in Price Schedules; base list editable ───────────
// Existing offices have no basePrices saved: the base list is exactly the
// Treatment Macro prices, so nothing changes on release.
assert.equal(priceFor("tx-cmt", "06/01/2026", library, y2027), 65);
assert.equal(priceFor("tx-cmt", "06/01/2026", library, none), 65);
assert.equal(packagePriceFor(gold, "06/01/2026", y2027), 500);

// After the base list is edited in Price Schedules, base dates use it.
const baseEdited: PriceScheduleConfig = { ...y2027, basePrices: { "tx-cmt": 70 }, basePackagePrices: { "pkg-gold": 480 } };
assert.equal(priceFor("tx-cmt", "06/01/2026", library, baseEdited), 70);
assert.equal(priceFor("tx-massage", "06/01/2026", library, baseEdited), 45, "a treatment missing from basePrices keeps its old price");
assert.equal(priceFor("tx-cmt", "01/05/2027", library, baseEdited), 75, "dated lists are unaffected");
assert.equal(packagePriceFor(gold, "06/01/2026", baseEdited), 480);
assert.equal(packagePriceFor(gold, "01/05/2027", baseEdited), 550);

// Saved base prices win over a later change to the old Treatment Macro price.
const macroChanged = { ...library, treatments: library.treatments.map((t) => (t.id === "tx-cmt" ? { ...t, unitPrice: 1 } : t)) };
assert.equal(priceFor("tx-cmt", "06/01/2026", macroChanged, baseEdited), 70);
assert.equal(basePriceOf(macroChanged.treatments[0], y2027), macroChanged.treatments[0].unitPrice);

// The snapshot saved on the first base edit keeps every current price.
const snap = basePriceSnapshot(library, y2027);
assert.deepEqual(snap.basePrices, { "tx-cmt": 65, "tx-massage": 45 });
assert.deepEqual(snap.basePackagePrices, { "pkg-gold": 500 });

// normalize keeps base prices and drops junk.
const norm = normalizePriceSchedules({ schedules: [], basePrices: { "tx-cmt": "70", bad: "x" }, basePackagePrices: { "pkg-gold": 480 } });
assert.deepEqual(norm.basePrices, { "tx-cmt": 70 });
assert.deepEqual(norm.basePackagePrices, { "pkg-gold": 480 });
assert.equal("basePrices" in normalizePriceSchedules({ schedules: [] }), false, "no basePrices key = old data, unchanged");

// Copy Latest Prices copies the newest list even when the new date is earlier.
const twoLists: PriceScheduleConfig = {
  schedules: [
    { ...y2027.schedules[0], id: "a", effectiveFrom: "01/01/2027" },
    { ...y2027.schedules[0], id: "b", effectiveFrom: "01/01/2028", prices: { "tx-cmt": 80, "tx-massage": 55 } },
  ],
};
assert.deepEqual(copyPricesForNewList(library, twoLists).prices, { "tx-cmt": 80, "tx-massage": 55 });

// Settings shows the price of the list in use today.
assert.equal(currentPriceOf(library.treatments[0], none, new Date(2026, 5, 1)), 65);

// Treatment Macros no longer edits prices.
const tmPanel = read("src/components/billing-macro-settings-panel.tsx");
assert.equal(tmPanel.includes('aria-label="Price ($)"'), false, "Treatment Macros has no price boxes");
assert.equal(tmPanel.includes("unitPrice"), false, "Treatment Macros does not touch prices");
const psSection = read("src/components/price-schedules-section.tsx");
assert.ok(psSection.includes("setSchedulePrice(editId, \"treatment\", t.id, n)"), "base list prices are editable in Price Schedules");
assert.ok(psSection.includes("Copy Latest Prices"));

// The visit chip is short and quiet: "24/26 PS", "27+ PS", full name on hover.
assert.equal(shortPriceListLabel("2024–2026"), "24/26 PS");
assert.equal(shortPriceListLabel("2027–Present"), "27+ PS");
assert.equal(shortPriceListLabel("2027"), "27 PS");
assert.equal(shortPriceListLabel("Through 2026"), "≤26 PS");
const chipSrc = read("src/components/price-list-chip.tsx");
assert.ok(chipSrc.includes("title={full}"), "full name on hover");
assert.ok(read("src/components/encounter-workspace.tsx").includes("compact\n                          suffix=\"Prices\""), "visit chip uses the compact chip");

console.log("price-schedules v2 checks passed");
