/**
 * GOA-175: (1) PI Discharge PDF Discussion drops "Patient was referred to -."
 * when there is no specialist / pain management referral; (2) ankle ROM accepts
 * Plantar Flexion / Dorsiflexion (and macro_choices labels) and lands them on
 * the same fields as Flexion / Extension.
 * Fictional fixtures only; zero network, zero database.
 * Run: npx tsx scripts/tests/mcp-pm-line-ankle-rom.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderNarrativeReportBody } from "../../src/lib/report-generator";
import { applyObjectiveRomUpdates } from "../../src/lib/encounter-copy-forward";
import { buildRomChipLookup } from "../../src/lib/objective-rom-html";

const FIXTURES = join(__dirname, "fixtures");
const plain = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const q = (v: string) => JSON.stringify(v);

// ---- 1. PI Discharge Discussion referral sentence -------------------------
const TEMPLATE =
  "<p><b>Discussion</b></p><p>MRI report returned positive findings. Patient was referred to {{SPECIALIST_NAME}}.</p><p>The patient has reached maximum medical improvement.</p>";

for (const blank of ["-", "", "   ", "—", "–", "N/A", "n/a", "none", "None"]) {
  const out = plain(renderNarrativeReportBody(TEMPLATE, { SPECIALIST_NAME: blank }));
  assert.ok(out.includes("MRI report returned positive findings."), "blank=" + q(blank) + ": " + out);
  assert.ok(!/referred to/i.test(out), "blank=" + q(blank) + " should omit referral sentence: " + out);
  assert.ok(out.includes("The patient has reached maximum medical improvement."), out);
}
{
  const out = plain(renderNarrativeReportBody(TEMPLATE, {}));
  assert.ok(out.includes("MRI report returned positive findings."), out);
  assert.ok(!/referred to/i.test(out), out);
}
for (const doc of ["Dr. Armen Haroutunian", "Dr. Jane Mockerton"]) {
  const out = plain(renderNarrativeReportBody(TEMPLATE, { SPECIALIST_NAME: doc }));
  assert.ok(out.includes("MRI report returned positive findings. Patient was referred to " + doc + "."), out);
}
{
  const t = "<p>MRI report returned positive findings. Patient was referred to <span>{{SPECIALIST_NAME}}</span>.</p>";
  const blank = plain(renderNarrativeReportBody(t, { SPECIALIST_NAME: "-" }));
  assert.equal(blank, "MRI report returned positive findings.");
  const real = plain(renderNarrativeReportBody(t, { SPECIALIST_NAME: "Dr. Armen Haroutunian" }));
  assert.equal(real, "MRI report returned positive findings. Patient was referred to Dr. Armen Haroutunian.");
}
// Spacing: doubled spaces / leading spaces left by the removed sentence collapse.
{
  const a = renderNarrativeReportBody("<p>MRI report returned positive findings.&nbsp; Patient was referred to {{SPECIALIST_NAME}}. The patient improved.</p>", { SPECIALIST_NAME: "-" });
  assert.equal(plain(a), "MRI report returned positive findings. The patient improved.");
  assert.doesNotMatch(a, /&nbsp;\s|\s{2}/);
  const b = renderNarrativeReportBody("<p>Patient was referred to {{SPECIALIST_NAME}}. MRI report returned positive findings.</p>", { SPECIALIST_NAME: "-" });
  assert.equal(plain(b), "MRI report returned positive findings.");
  const c = renderNarrativeReportBody("<p>MRI report returned positive findings. Patient was referred to <b>{{SPECIALIST_NAME}}</b>. Done.</p>", { SPECIALIST_NAME: "-" });
  assert.equal(plain(c), "MRI report returned positive findings. Done.");
}
console.log("ok 1: PI Discharge blank PM referral sentence omitted; real doctor kept");

// ---- 2. Ankle ROM aliases ---------------------------------------------------
const MACRO_OBJECTIVE = readFileSync(join(FIXTURES, "reexam-objective-macro-chips.html"), "utf8");
const OFFICE_MACROS = JSON.parse(readFileSync(join(FIXTURES, "office-macro-library-all.json"), "utf8")) as Array<{ section?: string; body?: string }>;
const lookup = buildRomChipLookup(OFFICE_MACROS);

const flexRef = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Left Ankle", movement: "Flexion", degrees: 45 }], lookup);
const extRef = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Left Ankle", movement: "Extension", degrees: 18 }], lookup);
assert.notEqual(flexRef.html, MACRO_OBJECTIVE, "Flexion update should change the ankle note");
assert.notEqual(extRef.html, MACRO_OBJECTIVE, "Extension update should change the ankle note");
assert.notEqual(flexRef.html, extRef.html);

for (const mv of ["Plantar Flexion", "plantar_flexion", "plantarflexion", "Plantarflexion", "Ankle Plantar Flexion (50 Norm)"]) {
  const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Left Ankle", movement: mv, degrees: 45 }], lookup);
  assert.equal(r.html, flexRef.html, mv + " should render exactly like Flexion");
}
for (const mv of ["Dorsiflexion", "dorsiflexion", "dorsi_flexion", "Dorsi Flexion", "Ankle Dorsiflexion (20 Norm)"]) {
  const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Left Ankle", movement: mv, degrees: 18 }], lookup);
  assert.equal(r.html, extRef.html, mv + " should render exactly like Extension");
}
const p = plain(flexRef.html);
console.log("ok 2: ankle Plantar Flexion -> Flexion /50, Dorsiflexion -> Extension /20, identical rendering");
