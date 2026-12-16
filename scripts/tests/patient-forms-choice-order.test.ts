/**
 * Patient form: multi-choice answers picked out of order are listed in the
 * form's own option order when inserted into Objective (and in the review card).
 * Fictional data only.  Run:  npx tsx scripts/tests/patient-forms-choice-order.test.ts
 */
import assert from "node:assert/strict";
import type { MacroTemplate } from "../../src/lib/macro-templates";
import {
  answersToMacroFills,
  answerSummary,
  customAnswersHtml,
  customSection,
  normalizeFormTemplate,
  resolveForm,
  type FormTemplate,
} from "../../src/lib/patient-forms";

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const m = (id: string, buttonName: string, body: string, questions: MacroTemplate["questions"], section: MacroTemplate["section"] = "objective"): MacroTemplate => ({ id, section, buttonName, body, questions, active: true });
const MACROS: MacroTemplate[] = [
  m("mx-cc", "Chief Complaints", "Complaints: [[cc]].", [{ id: "cc", label: "What are your chief complaints?", options: ["neck", "mid back", "low back", "left knee"], multiSelect: true }]),
  m("mx-func", "Functional Limitation", "Limited with [[limits]].", [{ id: "limits", label: "Limitations?", options: ["bending", "lifting", "sitting", "walking"], multiSelect: true }]),
  { ...m("mx-sym", "Symptoms", "Symptoms: [[sym]].", [{ id: "sym", label: "Symptoms?", options: ["headache", "dizziness", "numbness"], multiSelect: true }]), section: "subjective" },
];

const FORM: FormTemplate = normalizeFormTemplate({
  id: "f-order",
  name: "Order test",
  intro: "",
  createdAt: "2026-12-14T00:00:00.000Z",
  sections: [
    { id: "cc", kind: "macro", macroName: "Chief Complaints", title: "Complaints", enabled: true, includeWhen: "always" },
    { id: "func", kind: "macro", macroName: "Functional Limitation", title: "Function", enabled: true, includeWhen: "always" },
    {
      ...customSection("own", "More questions"),
      customQuestions: [
        { id: "q-sym", label: "Any symptoms?", type: "multi", options: ["Headache", "Dizziness", "Numbness"], enabled: true, connect: { to: "macro", section: "subjective", macroName: "Symptoms", questionId: "sym" } },
        { id: "q-plain", label: "What makes it worse?", type: "multi", options: ["Sitting", "Standing", "Walking", "Lifting"], enabled: true },
      ],
    },
  ],
})!;

const { snapshot } = resolveForm(FORM, MACROS, { decompression: false });
const keyOf = (macroQ: string) => snapshot.sections.flatMap((s) => s.questions).find((q) => q.macroQuestionId === macroQ || q.key.endsWith("." + macroQ))!.key;
const ccKey = keyOf("cc");
const limKey = keyOf("limits");
const symKey = snapshot.sections.find((s) => s.custom)!.questions.find((q) => q.label === "Any symptoms?")!.key;
const plainKey = snapshot.sections.find((s) => s.custom)!.questions.find((q) => q.label === "What makes it worse?")!.key;
const plainVals = snapshot.sections.find((s) => s.custom)!.questions.find((q) => q.label === "What makes it worse?")!.options.map((o) => o.value);
const symVals = snapshot.sections.find((s) => s.custom)!.questions.find((q) => q.label === "Any symptoms?")!.options.map((o) => o.value);

test("Objective macro section: out-of-order clicks list in form order", () => {
  const fills = answersToMacroFills(snapshot, { [ccKey]: { picks: ["left knee", "neck", "low back"] } });
  assert.deepEqual(fills.find((f) => f.macroId === "mx-cc")!.answers.cc, ["neck", "low back", "left knee"]);
});

test("another Objective section, with an 'other' answer kept last", () => {
  const fills = answersToMacroFills(snapshot, { [limKey]: { picks: ["walking", "bending", "sitting"], other: "driving" } });
  assert.deepEqual(fills.find((f) => f.macroId === "mx-func")!.answers.limits, ["bending", "sitting", "walking", "driving"]);
});

test("connected custom multi → subjective macro, in option order", () => {
  const fills = answersToMacroFills(snapshot, { [symKey]: { picks: [symVals[2], symVals[0]] } });
  const f = fills.find((x) => x.macroId === "mx-sym")!;
  assert.deepEqual(f.answers.sym, ["headache", "numbness"]);
});

test("plain custom line in Objective lists picks in form order", () => {
  const html = customAnswersHtml(snapshot, { [plainKey]: { picks: [plainVals[3], plainVals[0], plainVals[2]] } });
  const i = [plainVals[0], plainVals[2], plainVals[3]].map((v) => html.indexOf(v));
  assert.ok(i.every((x) => x >= 0) && i[0] < i[1] && i[1] < i[2], html);
});

test("staff review card lists picks in form order", () => {
  const rows = answerSummary(snapshot, { [ccKey]: { picks: ["left knee", "neck"] } }).flatMap((g) => g.rows);
  assert.equal(rows[0].answer, "Neck; Left knee");
});

test("already in order stays in order; saved answers object not changed", () => {
  const answers = { [ccKey]: { picks: ["mid back", "neck"] } };
  const before = JSON.stringify(answers);
  answersToMacroFills(snapshot, answers);
  assert.equal(JSON.stringify(answers), before, "input answers untouched");
  const fills = answersToMacroFills(snapshot, { [ccKey]: { picks: ["neck", "mid back"] } });
  assert.deepEqual(fills.find((f) => f.macroId === "mx-cc")!.answers.cc, ["neck", "mid back"]);
});

console.log(`\n${passed} passed`);
