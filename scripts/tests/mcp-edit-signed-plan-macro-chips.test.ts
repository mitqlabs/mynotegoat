/**
 * Plan macro chips in goat_edit_signed_encounters (Ashot Andreasyan Block 1 Mondays).
 *
 * Run:  npx tsx scripts/tests/mcp-edit-signed-plan-macro-chips.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeMacroLibrary } from "../../src/lib/macro-templates";
import {
  applyPlanChipAwareReplacements,
  rebuildPlanOverrideWithChips,
} from "../../src/lib/mcp/plan-macro-chip-edit";
import { planEditSignedEncounters } from "../../src/lib/mcp/tools/edit-signed-encounter-tools";
import type { EncounterFullRow } from "../../src/lib/mcp/encounter-writer";

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log("ok -", name);
};

const library = normalizeMacroLibrary(
  JSON.parse(fs.readFileSync("scripts/tests/fixtures/office-macro-library-all.json", "utf8")),
);

const chip = (runId: string, promptId: string, text: string) =>
  `<span class="macro-prompt" contenteditable="false" data-macro-run-id="${runId}" data-prompt-id="${promptId}">${text}</span>`;
const spine = (label: string, text: string, runId: string) =>
  `<p><strong><u>${label}:</u></strong>&nbsp;${chip(runId, "treatments_performed", text)}</p>`;
const sided = (side: string, label: string, text: string, runId: string) =>
  `<p><strong><u>${chip(runId, "left_right", side)} ${label}:</u></strong>&nbsp;${chip(runId, "treatments_performed", text)}</p>`;
const exercises = (text: string, runId: string) =>
  `<p><u style="font-weight: bold;">Exercises:</u> ${chip(runId, "exercises_performed", text)}</p>`;

const CERV = "LLLT, ADJ (1-2), Manual Traction w/CMT, and EMS";
const PLAN =
  spine("Cervical", CERV, "r2") +
  spine("Thoracic", "LLLT, Manual Traction, and EMS", "r3") +
  spine("Lumbar", CERV, "r4") +
  sided("Left", "Shoulder", "LLLT and EMS", "r5") +
  exercises("Elastic Bands and Foam Roller", "r6");

const chipsIn = (html: string) =>
  [...html.matchAll(/<span class="macro-prompt"[^>]*data-prompt-id="([^"]+)"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => ({
    prompt: m[1],
    text: m[2],
    tag: m[0],
  }));

function assertNativeSpine(html: string, label: string, items: string, runId: string) {
  assert.ok(html.includes(spine(label, items, runId)), `${label} line should be native: ${html}`);
}

check("replacements: whole-line find on Cervical updates the treatments chip, heading intact, no duplicate pill", () => {
  const res = applyPlanChipAwareReplacements(
    PLAN,
    [{ find: `Cervical: ${CERV}`, replace: "Cervical: LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage" }],
    library,
  );
  assert.equal(res.totalMatches, 1);
  assertNativeSpine(res.html, "Cervical", "LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage", "r2");
  assert.ok(!res.html.includes("<u>Cervical: LLLT"), "treatments must not be stuffed into the heading");
  assert.equal(chipsIn(res.html).filter((c) => c.prompt === "treatments_performed").length, 4);
  assert.equal(res.html, PLAN.replace(`data-prompt-id="treatments_performed">${CERV}</span></p><p><strong><u>Thoracic`, `data-prompt-id="treatments_performed">LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage</span></p><p><strong><u>Thoracic`));
});

check("replacements: whole-line find on Left Shoulder keeps left_right chip = Left and Shoulder heading", () => {
  const res = applyPlanChipAwareReplacements(
    PLAN,
    [{ find: "Left Shoulder: LLLT and EMS", replace: "Left Shoulder: LLLT, EMS, and Therapeutic Massage" }],
    library,
  );
  assert.equal(res.totalMatches, 1);
  assert.ok(res.html.includes(sided("Left", "Shoulder", "LLLT, EMS, and Therapeutic Massage", "r5")), res.html);
  const side = chipsIn(res.html).find((c) => c.prompt === "left_right");
  assert.equal(side?.text, "Left");
  assert.ok(res.html.includes("</span> Shoulder:</u></strong>"));
});

check("replacements: removing a treatment via whole-line find (Thoracic, Lumbar)", () => {
  const t = applyPlanChipAwareReplacements(PLAN, [{ find: "Thoracic: LLLT, Manual Traction, and EMS", replace: "Thoracic: LLLT and EMS" }], library);
  assertNativeSpine(t.html, "Thoracic", "LLLT and EMS", "r3");
  const l = applyPlanChipAwareReplacements(PLAN, [{ find: `Lumbar: ${CERV}`, replace: "Lumbar: LLLT, ADJ (1-2), and EMS" }], library);
  assertNativeSpine(l.html, "Lumbar", "LLLT, ADJ (1-2), and EMS", "r4");
});

check("replacements: replacing a treatment via whole-line find", () => {
  const res = applyPlanChipAwareReplacements(PLAN, [{ find: "Thoracic: LLLT, Manual Traction, and EMS", replace: "Thoracic: LLLT, Therapeutic Massage, and EMS" }], library);
  assertNativeSpine(res.html, "Thoracic", "LLLT, Therapeutic Massage, and EMS", "r3");
});

check("replacements: chip-only find keeps previous in-chip behavior (and replace_all across regions)", () => {
  const res = applyPlanChipAwareReplacements(PLAN, [{ find: CERV, replace: "LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage" }], library);
  assert.equal(res.totalMatches, 2);
  assertNativeSpine(res.html, "Cervical", "LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage", "r2");
  assertNativeSpine(res.html, "Lumbar", "LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage", "r4");
});

check("replacements: Exercises whole-line find updates exercises_performed chip", () => {
  const res = applyPlanChipAwareReplacements(PLAN, [{ find: "Exercises: Elastic Bands and Foam Roller", replace: "Exercises: Elastic Bands, Foam Roller, and T-Bar" }], library);
  assert.ok(res.html.includes(exercises("Elastic Bands, Foam Roller, and T-Bar", "r6")), res.html);
});

check("replacements: changing Left to Right updates only the left_right chip", () => {
  const res = applyPlanChipAwareReplacements(PLAN, [{ find: "Left Shoulder: LLLT and EMS", replace: "Right Shoulder: LLLT and EMS" }], library);
  assert.ok(res.html.includes(sided("Right", "Shoulder", "LLLT and EMS", "r5")), res.html);
});

check("replacements: several region rules in one call", () => {
  const res = applyPlanChipAwareReplacements(
    PLAN,
    [
      { find: `Cervical: ${CERV}`, replace: "Cervical: LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage" },
      { find: "Left Shoulder: LLLT and EMS", replace: "Left Shoulder: LLLT, EMS, and Therapeutic Massage" },
    ],
    library,
  );
  assert.deepEqual(res.perRuleMatches, [1, 1]);
  assertNativeSpine(res.html, "Cervical", "LLLT, ADJ (1-2), Manual Traction w/CMT, EMS, and Therapeutic Massage", "r2");
  assert.ok(res.html.includes(sided("Left", "Shoulder", "LLLT, EMS, and Therapeutic Massage", "r5")));
});

check("replacements: regions separated by <br> inside one paragraph stay separate", () => {
  const br = `<p><strong><u>Cervical:</u></strong>&nbsp;${chip("r2", "treatments_performed", "LLLT and EMS")}<br><strong><u>Thoracic:</u></strong>&nbsp;${chip("r3", "treatments_performed", "LLLT and EMS")}</p>`;
  const res = applyPlanChipAwareReplacements(br, [{ find: "Thoracic: LLLT and EMS", replace: "Thoracic: LLLT, EMS, and Therapeutic Massage" }], library);
  assert.equal(
    res.html,
    `<p><strong><u>Cervical:</u></strong>&nbsp;${chip("r2", "treatments_performed", "LLLT and EMS")}<br><strong><u>Thoracic:</u></strong>&nbsp;${chip("r3", "treatments_performed", "LLLT, EMS, and Therapeutic Massage")}</p>`,
  );
});

check("replacements: legacy plan HTML without prompt chips is unchanged from old behavior", () => {
  const legacy = '<p><span data-macro-run-id="mr-1"><strong>Shoulders:</strong>&nbsp;Chiropractic Manipulation performed.</span></p>';
  const res = applyPlanChipAwareReplacements(legacy, [{ find: "Shoulders:", replace: "Left Shoulder:" }], library);
  assert.equal(res.html, '<p><span data-macro-run-id="mr-1"><strong>Left Shoulder:</strong>&nbsp;Chiropractic Manipulation performed.</span></p>');
});

const PLAIN_OVERRIDE =
  `<p><strong><u>Cervical:</u></strong> ${CERV}</p>` +
  "<p><strong><u>Thoracic:</u></strong> LLLT, Manual Traction, and EMS</p>" +
  `<p><strong><u>Lumbar:</u></strong> ${CERV}</p>` +
  "<p><strong><u>Left Shoulder:</u></strong> LLLT and EMS</p>" +
  "<p><strong><u>Exercises:</u></strong> Elastic Bands and Foam Roller</p>";

check("section_overrides.plan: plain HTML is rebuilt with native live chips, reusing existing run ids", () => {
  const out = rebuildPlanOverrideWithChips(PLAIN_OVERRIDE, PLAN, library, []);
  assert.equal(out, PLAN);
});

check("section_overrides.plan: plain text lines are rebuilt with native chips", () => {
  const out = rebuildPlanOverrideWithChips(
    `Cervical: ${CERV}\nThoracic: LLLT, Manual Traction, and EMS\nLumbar: ${CERV}\nLeft Shoulder: LLLT and EMS\nExercises: Elastic Bands and Foam Roller`,
    PLAN,
    library,
    [],
  );
  assert.equal(out, PLAN);
});

check("section_overrides.plan: native chip HTML passes through unchanged (round-trip parity)", () => {
  assert.equal(rebuildPlanOverrideWithChips(PLAN, PLAN, library, []), PLAN);
});

check("section_overrides.plan: stripped plan reuses run ids from macro_runs", () => {
  const stripped = PLAN.replace(/<span class="macro-prompt"[^>]*>([\s\S]*?)<\/span>/g, "$1");
  const runs = [
    { id: "r2", section: "plan", macroName: "Cervical", generatedText: "" },
    { id: "r3", section: "plan", macroName: "Thoracic", generatedText: "" },
    { id: "r4", section: "plan", macroName: "Lumbar", generatedText: "" },
    { id: "r5", section: "plan", macroName: "Shoulder", generatedText: "<strong><u>Left Shoulder:</u></strong>" },
    { id: "r6", section: "plan", macroName: "Exercises", generatedText: "" },
  ];
  const out = rebuildPlanOverrideWithChips(stripped, stripped, library, runs);
  assert.equal(out, PLAN);
});

check("section_overrides.plan: non-region Plan content (blockquotes) is kept", () => {
  const bq = "<blockquote>An evaluation was performed today.</blockquote>";
  const out = rebuildPlanOverrideWithChips(`<p>Cervical: LLLT and EMS</p>${bq}`, PLAN, library, []);
  assert.equal(out, spine("Cervical", "LLLT and EMS", "r2") + bq);
});

function row(plan: string): EncounterFullRow {
  return {
    id: "enc-1",
    workspace_id: "ws",
    patient_id: "pt-1",
    patient_name: "Test",
    provider: "",
    appointment_type: "Office Visit",
    encounter_date: "07/06/2026",
    start_time: "09:00",
    soap: { subjective: "<p>S</p>", objective: "<p>O</p>", assessment: "<p>A</p>", plan },
    macro_runs: [],
    diagnoses: [],
    charges: [],
    signed: true,
    signed_at: "",
    created_at_record: "",
    updated_at_record: "",
    updated_at: "u1",
  } as unknown as EncounterFullRow;
}

check("planner: plan replacements and plan overrides produce native chip HTML", () => {
  const a = planEditSignedEncounters({
    encounters: [row(PLAN)],
    appointments: [],
    patientId: "pt-1",
    encounterIds: ["enc-1"],
    replacements: [{ section: "plan", find: "Left Shoulder: LLLT and EMS", replace: "Left Shoulder: LLLT, EMS, and Therapeutic Massage" }],
    resign: true,
    preserveCheckout: true,
    macroLibrary: library,
  });
  assert.equal(a.will_edit[0].changed_soap.plan, PLAN.replace(sided("Left", "Shoulder", "LLLT and EMS", "r5"), sided("Left", "Shoulder", "LLLT, EMS, and Therapeutic Massage", "r5")));

  const b = planEditSignedEncounters({
    encounters: [row(PLAN)],
    appointments: [],
    patientId: "pt-1",
    encounterIds: ["enc-1"],
    sectionOverrides: { plan: PLAIN_OVERRIDE.replace("Left Shoulder:</u></strong> LLLT and EMS", "Left Shoulder:</u></strong> LLLT, EMS, and Therapeutic Massage") },
    resign: true,
    preserveCheckout: true,
    macroLibrary: library,
  });
  assert.equal(b.will_edit[0].changed_soap.plan, PLAN.replace("LLLT and EMS</span></p><p><u", "LLLT, EMS, and Therapeutic Massage</span></p><p><u"));
});

check("planner: non-Plan overrides are stored verbatim", () => {
  const b = planEditSignedEncounters({
    encounters: [row(PLAN)],
    appointments: [],
    patientId: "pt-1",
    encounterIds: ["enc-1"],
    sectionOverrides: { subjective: "<p>Cervical: LLLT and EMS</p>" },
    resign: true,
    preserveCheckout: true,
    macroLibrary: library,
  });
  assert.equal(b.will_edit[0].changed_soap.subjective, "<p>Cervical: LLLT and EMS</p>");
  assert.equal(b.will_edit[0].changed_soap.plan, undefined);
});

console.log(`\n${passed} plan macro chip tests passed`);
