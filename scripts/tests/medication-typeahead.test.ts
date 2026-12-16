/**
 * Medication Names type-ahead + office-taken vitals on the patient form (mock text only).
 *
 * Run:  npx tsx scripts/tests/medication-typeahead.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  activeToken,
  applyMedication,
  collectOfficeMedicationNames,
  medicationMacroIds,
  mergeNoteSources,
  isMedicationLabel,
  medicationNamesFromAnswer,
  namesAlreadyEntered,
  parseMedicationAsset,
  suggestMedications,
  tidyMedicationValue,
} from "../../src/lib/medication-suggest";
import {
  isOfficeVitalQuestion,
  resolveForm,
  validateSnapshot,
  withoutOfficeVitals,
  type FormTemplate,
} from "../../src/lib/patient-forms";
import type { MacroTemplate } from "../../src/lib/macro-templates";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error(`✗ ${name}`);
    throw err;
  }
}
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// ---- the bundled list -------------------------------------------------------
const asset = JSON.parse(read("public/medications/rxterms-names.json"));
const LIST = parseMedicationAsset(asset);

test("bundled list is the NIH RxTerms build, a sensible size", () => {
  assert.equal(asset.source, "NIH NLM RxTerms");
  assert.match(asset.release, /^\d{6}$/);
  assert.ok(LIST.length > 5000 && LIST.length < 20000, String(LIST.length));
  assert.equal(new Set(LIST.map((n) => n.toLowerCase())).size, LIST.length, "no duplicates");
  assert.ok(read("public/medications/rxterms-names.json").length < 300_000, "stays small");
  for (const n of ["Ibuprofen", "Cyclobenzaprine", "Meloxicam", "Lisinopril", "Tylenol", "Flexeril", "Gabapentin"]) assert.ok(LIST.includes(n), n);
});

test("parseMedicationAsset ignores junk", () => {
  assert.deepEqual(parseMedicationAsset(null), []);
  assert.deepEqual(parseMedicationAsset({ names: "x" }), []);
  assert.deepEqual(parseMedicationAsset({ names: ["A", 3, "", "B"] }), ["A", "B"]);
});

// ---- which questions get it -------------------------------------------------
test("medication questions are recognised by their label", () => {
  for (const l of ["Medications prescribed:", "Current Medications", "Medicamentos", "Meds", "Rx", "Prescriptions", "Taking any medications?"]) assert.ok(isMedicationLabel(l), l);
  for (const l of ["Medical & Family HX", "Pain Scale", "Date of MRI", "Chief Complaint", ""]) assert.ok(!isMedicationLabel(l), l);
});

// ---- ranking ----------------------------------------------------------------
test("prefix matches come first, common names before rare ones", () => {
  const out = suggestMedications("ibu", { list: LIST }).map((s) => s.name);
  assert.equal(out[0], "Ibuprofen");
  assert.ok(out.length <= 8);
  assert.ok(out.every((n) => n.toLowerCase().includes("ibu")));
});

test("brand names, word starts and 3-letter contains work", () => {
  assert.ok(suggestMedications("flex", { list: LIST }).some((s) => s.name === "Flexeril"));
  assert.ok(suggestMedications("hydrocodone", { list: LIST }).some((s) => /Acetaminophen/.test(s.name)));
  const small = ["Acetaminophen", "Hydrocodone / Acetaminophen", "Tylenol With Codeine"];
  assert.deepEqual(suggestMedications("acetam", { list: small }).map((s) => s.name), ["Acetaminophen", "Hydrocodone / Acetaminophen"], "word-start inside a combination");
  assert.deepEqual(suggestMedications("de", { list: small }), [], "2 letters only match the start of a word");
  assert.deepEqual(suggestMedications("deine", { list: small }).map((s) => s.name), ["Tylenol With Codeine"], "5 letters inside a word");
});

test("needs two letters; nothing for unknown text (free text still allowed)", () => {
  assert.deepEqual(suggestMedications("i", { list: LIST }), []);
  assert.deepEqual(suggestMedications("", { list: LIST }), []);
  assert.deepEqual(suggestMedications("qqzzxx", { list: LIST }), []);
});

test("this office's names rank first, once, and are tagged", () => {
  const out = suggestMedications("ibu", { office: ["Ibuprofen", "IbuTest Plus"], list: LIST });
  assert.deepEqual(out.slice(0, 2).map((s) => [s.name, s.source]), [["Ibuprofen", "office"], ["IbuTest Plus", "office"]]);
  assert.equal(out.filter((s) => s.name.toLowerCase() === "ibuprofen").length, 1);
});

test("names already in the box are not offered again", () => {
  const value = "Ibuprofen, ibu";
  const token = activeToken(value, value.length);
  assert.equal(token.text, "ibu");
  const out = suggestMedications(token.text, { list: LIST, exclude: namesAlreadyEntered(value, token) }).map((s) => s.name);
  assert.ok(!out.includes("Ibuprofen"));
  assert.ok(out.length > 0);
});

// ---- several medications in one box -----------------------------------------
test("the medication being typed is the piece between commas", () => {
  assert.deepEqual(activeToken("Ibuprofen, cyclo", 16), { start: 11, end: 16, text: "cyclo" });
  assert.equal(activeToken("Ibuprofen, cyclo, Aspirin", 14).text, "cyclo");
  assert.equal(activeToken("a;b\nmeta", 9).text, "meta");
  assert.equal(activeToken("", 0).text, "");
  // "Yes - " in front of the names is left alone
  const yes = "Yes - ibu";
  assert.equal(activeToken(yes, yes.length).text, "ibu");
  assert.equal(applyMedication(yes, activeToken(yes, yes.length), "Ibuprofen").value, "Yes - Ibuprofen, ");
  assert.equal(activeToken("No", 2).text, "");
});

test("picking replaces only that piece and keeps the rest", () => {
  const v = "Ibuprofen, cyc";
  const end = applyMedication(v, activeToken(v, v.length), "Cyclobenzaprine");
  assert.equal(end.value, "Ibuprofen, Cyclobenzaprine, ");
  assert.equal(end.caret, end.value.length);
  const mid = "Ibuprofen, cyc, Aspirin";
  const m = applyMedication(mid, activeToken(mid, 14), "Cyclobenzaprine");
  assert.equal(m.value, "Ibuprofen, Cyclobenzaprine, Aspirin");
  assert.equal(applyMedication("ibu", activeToken("ibu", 3), "Ibuprofen").value, "Ibuprofen, ");
});

test("a trailing comma from a pick is tidied on leaving the box; other text is untouched", () => {
  assert.equal(tidyMedicationValue("Ibuprofen, "), "Ibuprofen");
  assert.equal(tidyMedicationValue("Ibuprofen, Aspirin"), "Ibuprofen, Aspirin");
  assert.equal(tidyMedicationValue("Yes - Flexeril"), "Yes - Flexeril");
});

// ---- this office's own names (read from saved answers) ------------------------
test("names are read out of saved answers, ignoring none / yes / no", () => {
  assert.deepEqual(medicationNamesFromAnswer("Yes - ibuprofen, Flexeril."), ["ibuprofen", "Flexeril"]);
  assert.deepEqual(medicationNamesFromAnswer("None"), []);
  assert.deepEqual(medicationNamesFromAnswer("N/A; NKDA; 20 mg"), []);
  assert.deepEqual(medicationNamesFromAnswer("Tylenol and Advil"), ["Tylenol", "Advil"]);
  assert.deepEqual(medicationNamesFromAnswer("Hydrocodone / Acetaminophen"), ["Hydrocodone / Acetaminophen"]);
});

test("only medication questions of saved macro runs are used, most-used first", () => {
  const macros = [
    { id: "m1", questions: [{ id: "meds", label: "Medications prescribed" }, { id: "pain", label: "Pain Scale" }] },
    { id: "m2", questions: [{ id: "x", label: "Other" }] },
  ];
  const notes = [
    { macroRuns: [{ macroId: "m1", answers: { meds: "Flexeril, mobic", pain: "7" } }] },
    { macroRuns: [{ macroId: "m1", answers: { meds: ["Flexeril"], pain: "Ibuprofen" } }, { macroId: "m2", answers: { x: "Aspirin" } }] },
    { macroRuns: [{ macroId: "gone", answers: { meds: "Zzz" } }] },
    {},
  ];
  assert.deepEqual(collectOfficeMedicationNames(notes, macros), ["Flexeril", "mobic"]);
  assert.deepEqual(collectOfficeMedicationNames(notes, [{ id: "m2", questions: [{ id: "x", label: "Other" }] }]), []);
});

// ---- vitals: the office takes them ------------------------------------------
const q = (id: string, label: string, options: string[] = []) => ({ id, label, options });
const macro = (id: string, buttonName: string, questions: ReturnType<typeof q>[]): MacroTemplate => ({ id, section: "objective", buttonName, body: "", questions, active: true });
const MACROS: MacroTemplate[] = [
  macro("vit", "Vitals", [q("bp", "Blood Pressure"), q("pulse", "Pulse"), q("hr", "Heart Rate"), q("temp", "Temperature"), q("resp", "Respirations"), q("o2", "O2 Sat"), q("height", "Height"), q("weight", "Weight")]),
  macro("hx", "Medical & Family HX", [q("meds", "Medications"), q("htn", "High blood pressure?", ["Yes", "No"])]),
];
const now = "2026-12-14T00:00:00.000Z";
const FORM: FormTemplate = {
  id: "f", name: "New Patient Questionnaire", intro: "", createdAt: now, updatedAt: now,
  sections: [
    { id: "v", kind: "macro", macroName: "Vitals", title: "Vitals", enabled: true, includeWhen: "always" },
    { id: "h", kind: "macro", macroName: "Medical & Family HX", title: "History", enabled: true, includeWhen: "always" },
    { id: "c", kind: "custom", macroName: "", title: "More", enabled: true, includeWhen: "always", customQuestions: [
      { id: "c1", label: "Blood Pressure", type: "short", enabled: true },
      { id: "c2", label: "Do you have high blood pressure?", type: "yesno", enabled: true },
      { id: "c3", label: "Current Medications", type: "long", enabled: true },
    ] },
  ],
};

test("the form no longer asks patients for blood pressure, pulse, temperature...", () => {
  const { snapshot } = resolveForm(FORM, MACROS, { decompression: false });
  const asked = snapshot.sections.flatMap((s) => s.questions.map((x) => x.label));
  assert.deepEqual(snapshot.sections.find((s) => s.id === "v")?.questions.map((x) => x.label), ["Height", "Weight"]);
  assert.ok(!asked.includes("Blood Pressure") && !asked.includes("Pulse") && !asked.includes("Temperature"));
});

test("history questions and the practice's own medication questions stay", () => {
  const asked = resolveForm(FORM, MACROS, { decompression: false }).snapshot.sections.flatMap((s) => s.questions.map((x) => x.label));
  for (const l of ["Medications", "High blood pressure?", "Do you have high blood pressure?", "Current Medications"]) assert.ok(asked.includes(l), l);
});

test("vitals are only dropped from the Vitals macro or a custom label that starts with one", () => {
  assert.ok(isOfficeVitalQuestion("Vitals", "Blood Pressure"));
  assert.ok(isOfficeVitalQuestion("Vitals", "Resp Rate"));
  assert.ok(!isOfficeVitalQuestion("Vitals", "Height"));
  assert.ok(!isOfficeVitalQuestion("Medical & Family HX", "Blood Pressure"));
  assert.ok(isOfficeVitalQuestion("", "Pulse", true));
  assert.ok(!isOfficeVitalQuestion("", "Do you take blood pressure medication?", true));
});

test("an older sent link stops asking too, and saved answers are not touched", () => {
  // A frozen form from before the change (the vitals are still inside it).
  const old = resolveForm(FORM, MACROS, { decompression: false }).snapshot;
  old.sections[0].questions.unshift({ key: "v.bp", macroQuestionId: "bp", label: "Blood Pressure", kind: "text", options: [], allowOther: false });
  const stored = validateSnapshot(JSON.parse(JSON.stringify(old)));
  assert.ok(stored?.sections[0].questions.some((x) => x.label === "Blood Pressure"), "the stored copy still has it (saved answers stay readable)");
  const shown = withoutOfficeVitals(stored!);
  assert.ok(!shown.sections[0].questions.some((x) => x.label === "Blood Pressure"));
  assert.ok(shown.sections[0].questions.some((x) => x.label === "Height"));
  assert.ok(stored!.sections[0].questions.some((x) => x.label === "Blood Pressure"), "input not mutated");
});

// ---- answers seen in the office's real notes (made-up copies of their shape) ----
test("yes / no wording, denies, DELETE and notes to self are not medication names", () => {
  for (const a of ["prescribed during the hospital visit.", "not prescribed during the hospital visit.", "prescribed during the urgent care visit.", "DELETE", "Patient denies taking any prescription medication.", "WILL TEXT ME THE NAMES", "Patient states they are currently taking medication for their mentioned conditions but do not remember the names at this time.",  "OTC", "Over The Counter Only", "Hypertension medicine"]) {
    assert.deepEqual(medicationNamesFromAnswer(a), [], a);
  }
});

test("a dose after the name is dropped; the name stays", () => {
  assert.deepEqual(medicationNamesFromAnswer("Tylenol 500mg"), ["Tylenol"]);
  assert.deepEqual(medicationNamesFromAnswer("Metformin 500 mg, Losartan 50 mg"), ["Metformin", "Losartan"]);
  assert.deepEqual(medicationNamesFromAnswer("Vitamin B12"), ["Vitamin B12"]);
});

test("the current-medications question counts as a medication question", () => {
  assert.ok(isMedicationLabel("Are you taking any prescription medications?"));
  assert.ok(isMedicationLabel("Were medications prescribed?"));
  assert.deepEqual(medicationMacroIds([{ id: "a", questions: [{ id: "q", label: "Are you taking any prescription medications?" }] }, { id: "b", questions: [{ id: "q", label: "Pulse" }] }]), ["a"]);
});

test("a note counts once per name, and the same note from cloud and this computer counts once", () => {
  const macros = [{ id: "h", questions: [{ id: "m", label: "Are you taking any prescription medications?" }] }];
  const cloud = [
    { id: "n1", macroRuns: [{ macroId: "h", answers: { m: "Losartan, losartan" } }, { macroId: "h", answers: { m: "Losartan" } }] },
    { id: "n2", macroRuns: [{ macroId: "h", answers: { m: "Losartan, Metformin" } }] },
    { id: "old", macroRuns: [{ macroId: "h", answers: { m: "Janumet" } }] },
  ];
  const local = [
    { id: "n1", macroRuns: [{ macroId: "h", answers: { m: "Losartan" } }] },
    { id: "n3", macroRuns: [{ macroId: "h", answers: { m: "Janumet" } }] },
  ];
  const merged = mergeNoteSources(cloud, local);
  assert.deepEqual(merged.map((n) => n.id).sort(), ["n1", "n2", "n3", "old"]);
  assert.deepEqual(collectOfficeMedicationNames(merged, macros), ["Losartan", "Janumet", "Metformin"]);
});

test("office names also come from the cloud, read-only, and only notes with a medication macro", () => {
  const o = read("src/lib/office-medication-names.ts");
  assert.match(o, /\.select\("id, macro_runs"\)/);
  assert.match(o, /\.contains\("macro_runs", \[\{ macroId \}\]\)/);
  assert.match(read("src/components/medication-input.tsx"), /loadOfficeMedicationNames\(\)/);
});

// ---- wiring -------------------------------------------------------------------
test("one shared component is used in the note and on the patient form", () => {
  const note = read("src/components/macro-prompt-question.tsx");
  const form = read("src/components/patient-form-page.tsx");
  assert.match(note, /from "@\/components\/medication-input"/);
  assert.match(form, /from "@\/components\/medication-input"/);
  assert.match(form, /includeOffice=\{false\}/, "patient form never reads the office's records");
  assert.match(form, /withoutOfficeVitals\(json\.snapshot/);
  // no second type-ahead anywhere
  assert.equal((read("src/components/medication-input.tsx").match(/role="listbox"/g) ?? []).length, 1);
});

test("the type-ahead reads, never writes, and makes no outside calls", () => {
  const c = read("src/components/medication-input.tsx") + read("src/lib/office-medication-names.ts") + read("src/lib/medication-suggest.ts");
  assert.ok(!/localStorage\.setItem|dualWriteKv|saveEncounterNoteRecords|\.upsert\(|\.insert\(|\.delete\(/.test(c));
  assert.ok(!/https?:\/\//.test(c.replace(/\/\*[\s\S]*?\*\//g, "")), "no outside address");
  assert.match(c, /fetch\(MEDICATION_ASSET\)/);
});

console.log(`medication-typeahead: ${passed} passed`);
