/**
 * Spinal Decompression: Cervical row, then Lumbar row, then other office options.
 * Mock data only.  Run:  npx tsx scripts/tests/decomp-segment-rows.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  groupDecompressionSegments,
  orderDecompressionSegments,
} from "../../src/lib/decompression-segments";
import {
  buildTreatmentPlanCatalog,
  displayTreatmentPlanCatalog,
} from "../../src/lib/treatment-plan-fill";
import { normalizeMacroLibrary } from "../../src/lib/macro-templates";
import type { TreatmentPlanSettings } from "../../src/lib/treatment-plan-settings";
import {
  applyMacroPromptUpdates,
  buildMacroChoicesForExam,
} from "../../src/lib/mcp/macro-choices";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log("ok - " + name); };

const cervical = ["Cervical (flat)", "C1-C2", "C2-C3", "C3-C4", "C4-C5", "C5-C6", "C6-C7", "C7-T1"];
const lumbar = ["Lumbar (flat)", "L1-L2", "L2-L3", "L3-L4", "L4-L5", "L5-S1"];
const original = ["Cervical (flat)", "Lumbar (flat)", ...cervical.slice(1), ...lumbar.slice(1)];

test("groups the standard options into Cervical and Lumbar", () => {
  const input = Object.freeze([...original]);
  assert.deepEqual(groupDecompressionSegments(input), { cervical, lumbar, other: [] });
  assert.deepEqual([...input], original);
});

test("puts each flat option first and keeps other office options afterward", () => {
  const input = ["T4-T5", "L5-S1", "C7-T1", "Lumbar (flat)", "Custom", "Cervical (flat)", "cervical legacy"];
  assert.deepEqual(groupDecompressionSegments(input), {
    cervical: ["Cervical (flat)", "C7-T1"],
    lumbar: ["Lumbar (flat)", "L5-S1"],
    other: ["T4-T5", "Custom", "cervical legacy"],
  });
  assert.deepEqual(orderDecompressionSegments(input), [
    "Cervical (flat)", "C7-T1", "Lumbar (flat)", "L5-S1", "T4-T5", "Custom", "cervical legacy",
  ]);
  assert.deepEqual(orderDecompressionSegments(["Custom B", "Custom A"]), ["Custom B", "Custom A"]);
  assert.deepEqual(orderDecompressionSegments([]), []);
});

const configured = [...original, "Thoracic (flat)"];
const library = normalizeMacroLibrary({
  folders: [{ id: "f", name: "Plan", section: "plan" }],
  templates: [
    {
      id: "decomp", section: "plan", folderId: "f", buttonName: "Spinal Decompression", active: true,
      body: "<p>[[targeted_segment]] [[which_program]]</p>",
      questions: [
        { id: "targeted_segment", label: "Targeted Segment:", options: configured, multiSelect: false, linksCharges: true },
        { id: "which_program", label: "Which Program?", options: ["Legacy 2", "Legacy 1"], multiSelect: false },
      ],
    },
    {
      id: "other", section: "plan", folderId: "f", buttonName: "Massage", active: true,
      body: "<p>[[targeted_segment]]</p>",
      questions: [{ id: "targeted_segment", label: "Targeted Segment:", options: original, multiSelect: false }],
    },
  ],
});

test("G.O.A.T.+ catalog displays the UI order without changing the validation catalog", () => {
  const settings = {
    regionMacroIds: ["decomp", "other"], planOverridesSalt: true, saltConfirmsReplace: true,
  } as TreatmentPlanSettings;
  const catalog = buildTreatmentPlanCatalog(library, settings);
  const shown = displayTreatmentPlanCatalog(catalog);
  assert.deepEqual(shown.regions[0].modalities, [...cervical, ...lumbar, "Thoracic (flat)"]);
  assert.deepEqual(shown.regions[0].other_questions[0].options, ["Legacy 2", "Legacy 1"]);
  assert.deepEqual(shown.regions[1].modalities, original);
  assert.deepEqual(catalog.regions[0].modalities, configured);
  assert.deepEqual(library.templates[0].questions[0].options, configured);
});

test("G.O.A.T.+ macro choices use the same order and save the original value", () => {
  const plan = '<p><span class="macro-prompt" data-macro-run-id="run-1" data-prompt-id="targeted_segment">C1-C2</span></p>';
  const runs = [{ id: "run-1", macroId: "decomp", section: "plan" as const }];
  const choices = buildMacroChoicesForExam([{ soap: { plan }, macroRuns: runs }], library, "office");
  assert.deepEqual(choices.regions[0].fields[0].options, [...cervical, ...lumbar, "Thoracic (flat)"]);
  const result = applyMacroPromptUpdates(
    { plan }, runs,
    [{ section: "plan", region: "Spinal Decompression", prompt_id: "targeted_segment", to: "lumbar (flat)" }],
    library,
  );
  assert.equal(result.changedCount, 1);
  assert.ok(result.soap.plan.includes(">Lumbar (flat)</span>"));
});

test("Treatment Plan panel renders three display rows with the existing chips", () => {
  const ui = readFileSync("src/components/treatment-plan-section.tsx", "utf8");
  assert.match(ui, /groupDecompressionSegments\(decompDef\.treatments\)/);
  assert.match(ui, /\[rows\.cervical, rows\.lumbar, rows\.other\]/);
  assert.match(ui, /treatments: cur\.includes\(t\) && cur\.length === 1 \? \[\] : \[t\]/);
});

console.log(String(passed) + " passed");
