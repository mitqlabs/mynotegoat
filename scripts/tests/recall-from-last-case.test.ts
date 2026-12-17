/**
 * Recall From Last Case: picks the most recent other case, reads the latest
 * Medical Hx, Family Hx, Medications and Surgeries (never Vitals), and fills
 * them into the current Objective only when asked.
 *
 * Run:  npx tsx scripts/tests/recall-from-last-case.test.ts
 */
import assert from "node:assert/strict";
import {
  applyRecallToObjective,
  latestRecallItems,
  mostRecentOtherCase,
  otherCasesOfPatient,
  recallFieldForPrompt,
  type RecallNoteInput,
} from "../../src/lib/recall-from-last-case";

const cases = [
  { id: "c-new", fullName: "Cho, Hannah", dob: "01/02/1997", dateOfLoss: "12/01/2026" },
  { id: "c-old", fullName: "Cho, Hannah", dob: "01/02/1997", dateOfLoss: "03/10/2024" },
  { id: "c-mid", fullName: "Cho, Hannah", dob: "01/02/1997", dateOfLoss: "06/15/2025" },
  { id: "other-person", fullName: "Alvarez, Maya", dob: "05/05/1990", dateOfLoss: "11/01/2026" },
  { id: "solo", fullName: "Bennett, Owen", dob: "02/02/1985", dateOfLoss: "01/01/2026" },
];

assert.deepEqual(otherCasesOfPatient("c-new", cases).map((c) => c.id).sort(), ["c-mid", "c-old"]);
assert.equal(mostRecentOtherCase("c-new", cases)?.id, "c-mid", "uses the most recent other case");
assert.equal(mostRecentOtherCase("solo", cases), null, "no other case, no source");
assert.deepEqual(
  otherCasesOfPatient("solo", [...cases, { id: "linked", fullName: "B., Owen", dob: "", relatedCases: [{ patientId: "solo" }] }]).map((c) => c.id),
  ["linked"],
  "Related Cases links count too",
);

assert.equal(recallFieldForPrompt("have_you_had_any_past_surgeries"), "surgeries");
assert.equal(recallFieldForPrompt("are_you_taking_any_prescription_medications"), "medications");
assert.equal(recallFieldForPrompt("medications_prescribed"), null, "MVC HX 'medications prescribed' is not the meds list");
assert.equal(recallFieldForPrompt("do_you_have_a_family_history_of_any_illnesses"), "familyHx");
assert.equal(recallFieldForPrompt("do_you_have_any_diagnosed_illnesses_diabetes_hypertension_kidney_liver_cancer_etc"), "medicalHx");
assert.equal(recallFieldForPrompt("blood_pressure"), null);
assert.equal(recallFieldForPrompt("weight"), null);
assert.equal(recallFieldForPrompt("do_you_have_any_medical_devices_implants"), null, "medical devices are not medications");

const body =
  "<blockquote><u>Medical History</u><blockquote>Surgery: [[have_you_had_any_past_surgeries]] | Medications: [[are_you_taking_any_prescription_medications]]<br>Illnesses: [[do_you_have_any_diagnosed_illnesses]]</blockquote><blockquote>Family History: [[do_you_have_a_family_history_of_any_illnesses]]</blockquote></blockquote>";
const pill = (run: string, id: string, text: string) =>
  `<span class="macro-prompt" contenteditable="false" data-macro-run-id="${run}" data-prompt-id="${id}">${text}</span>`;
function hx(run: string, a: Record<string, string>) {
  return body.replace(/\[\[([a-z0-9_]+)\]\]/g, (_m, id: string) => pill(run, id, a[id] ?? "&nbsp;"));
}

const oldNote = (id: string, date: string, run: string, a: Record<string, string>, patientId = "c-mid"): RecallNoteInput => ({
  id,
  patientId,
  encounterDate: date,
  updatedAt: `${date}`,
  soap: { objective: hx(run, a) + pill("vit", "weight", "165") },
  macroRuns: [
    { id: run, section: "objective", macroId: "macro-mfhx", macroName: "Medical & Family HX", body, answers: a },
    { id: "vit", section: "objective", macroId: "macro-vitals", macroName: "Vitals", body: "Weight [[weight]]", answers: { weight: "165" } },
  ],
});

const notes: RecallNoteInput[] = [
  oldNote("n1", "07/01/2025", "r1", {
    have_you_had_any_past_surgeries: "Appendectomy 2010",
    are_you_taking_any_prescription_medications: "Lisinopril",
    do_you_have_any_diagnosed_illnesses: "Hypertension",
    do_you_have_a_family_history_of_any_illnesses: "Mother: diabetes",
  }),
  oldNote("n2", "09/01/2025", "r2", {
    are_you_taking_any_prescription_medications: "Lisinopril, Metformin",
  }),
  oldNote("n3", "08/01/2025", "r3", { do_you_have_any_diagnosed_illnesses: "Older case value" }, "c-old"),
];

const items = latestRecallItems(notes, "c-mid");
assert.deepEqual(items.map((i) => [i.label, i.value]), [
  ["Medical Hx", "Hypertension"],
  ["Family Hx", "Mother: diabetes"],
  ["Medications", "Lisinopril, Metformin"],
  ["Surgeries", "Appendectomy 2010"],
]);
assert.ok(!items.some((i) => i.value === "165"), "Vitals never pulled");
assert.ok(!items.some((i) => i.value === "Older case value"), "only the chosen case");

// Current note without the history macro: the macro is added with only checked answers.
const current: RecallNoteInput = {
  id: "cur",
  patientId: "c-new",
  encounterDate: "12/10/2026",
  updatedAt: "",
  soap: { objective: "<p>Chief Complaints: neck pain</p>" },
  macroRuns: [],
};
const picked = items.filter((i) => i.field !== "familyHx");
const res = applyRecallToObjective(current, notes, picked, {}, () => "new-run");
assert.ok(res.objective.startsWith("<p>Chief Complaints: neck pain</p>"), "keeps what was already written");
assert.ok(res.objective.includes("Lisinopril, Metformin") && res.objective.includes("Appendectomy 2010"));
assert.ok(!res.objective.includes("Mother: diabetes"), "unchecked item not filled");
assert.equal(res.newRuns.length, 1);
assert.equal(res.newRuns[0].id, "new-run");
assert.deepEqual(res.applied.sort(), ["medicalHx", "medications", "surgeries"]);

// Current note that already has the history macro: its pills are filled, nothing is duplicated.
const curWith = oldNote("cur2", "12/10/2026", "rc", {}, "c-new");
const res2 = applyRecallToObjective(curWith, notes, items, {}, () => "unused");
assert.equal(res2.newRuns.length, 0);
assert.equal(res2.updatedRuns.length, 1);
assert.ok(res2.objective.includes(pill("rc", "do_you_have_a_family_history_of_any_illnesses", "Mother: diabetes")));
assert.ok(res2.objective.includes(pill("rc", "are_you_taking_any_prescription_medications", "Lisinopril, Metformin")));
assert.equal(notes[0].soap.objective, hx("r1", notes[0].macroRuns![0].answers as Record<string, string>) + pill("vit", "weight", "165"), "old case untouched");

console.log("recall-from-last-case: all passed");
