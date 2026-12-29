/**
 * T.I.T.S. master rules: every enforced rule ID has a test (named here with the
 * ID, or listed in COVERED_ELSEWHERE), the registry's code references are real,
 * and docs/TITS_RULES.md matches the registry. Fictional data only; no network.
 *
 * Run: npx tsx scripts/tests/tits-rules.test.ts
 * Regenerate the doc: npx tsx scripts/tests/tits-rules.test.ts --write-doc
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractObjectiveRom } from "../../src/lib/encounter-copy-forward";
import { normalizeImagingFindingsText } from "../../src/lib/imaging-findings-text";
import { getDefaultMacroLibrary, type MacroLibraryConfig, type MacroRenderContext } from "../../src/lib/macro-templates";
import { ADJ_COUNT_REGIONS, applyAutoTreatmentRules, AUTO_ADJ, isGenericAdjustment, type TreatmentChoices } from "../../src/lib/tits-auto-treatments";
import { buildPlanSnippetsFromCoverage } from "../../src/lib/treatment-plan-fill";
import { findShockwaveEmsConflict, isEmsName, isInfraredName, isLlltName, isShockwaveName, isUltrasoundName, shockwaveEmsBlockRefusal, shockwaveEmsPlanRefusal } from "../../src/lib/tits-shockwave-ems";
import type { TreatmentPlan, WeekdayRegion } from "../../src/lib/treatment-plans";
import { buildAccess } from "../../src/lib/mcp/access";
import { sortDiagnosisCodes } from "../../src/lib/mcp/diagnosis-order";
import { applyMacroPromptUpdates, buildMacroChoicesForExam, type MacroChoicesCatalog } from "../../src/lib/mcp/macro-choices";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import { buildReExamCardPlan, CARD_MAX_QUESTIONS, type CardPlan } from "../../src/lib/mcp/tits-card-plan";
import { checkInQuestion } from "../../src/lib/mcp/tits-check-in";
import { applyMriSentAssessment } from "../../src/lib/mcp/tits-mri-sent";
import { addUses, collectTitsRules, saveTitsRuleUses, type TitsRuleUsage, type TitsRuleUsageStore } from "../../src/lib/mcp/tits-rule-usage";
import { renderTitsRulesMarkdown, TITS_RULES } from "../../src/lib/mcp/tits-rules-registry";
import { getTitsRulesTool } from "../../src/lib/mcp/tools/tits-rules-tools";
import { applyReexamAssessmentAndPlanRules } from "../../src/lib/mcp/tools/report-fast-path-tools";
import { shouldUseProgressAssessment } from "../../src/lib/progress-assessment";
import { collapseResolvedSubjective } from "../../src/lib/subjective-resolved";
import { resolveAdjustmentHold, stripAdjustmentCharges, withoutAdjustmentPicks } from "../../src/lib/tits-adjustment-hold";
import { isPostDischargeVisit } from "../../src/lib/tits-post-discharge-guard";
import { improvingRomOptions, strictRomProgression } from "../../src/lib/tits-rom-progression";
import { noteTitsRule } from "../../src/lib/tits-rule-hits";
import { cleanNarrativeReportHtml } from "../../src/lib/report-html-cleanup";

const ROOT = join(__dirname, "..", "..");
const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const OFFICE: MacroLibraryConfig = { ...getDefaultMacroLibrary(), templates: JSON.parse(fixture("office-macro-library-all.json")) };
const SUBJECTIVE = fixture("reexam-subjective-macro-chips.html");
const OBJECTIVE = fixture("reexam-objective-macro-chips.html");

const tests: Array<[string, () => void | Promise<void>]> = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);

function officeCatalog(subjective = SUBJECTIVE, objective = OBJECTIVE): MacroChoicesCatalog {
  const ids = [...new Set([...subjective.matchAll(/data-macro-run-id="([^"]+)"/g)].map((m) => m[1]))];
  const macroRuns = ids.map((id, i) => {
    const name = ["Headaches", "Cervical", "Thoracic", "Lumbar"][i];
    return { id, section: "subjective", macroName: name, macroId: OFFICE.templates.find((t) => t.section === "subjective" && t.buttonName === name)?.id };
  });
  return buildMacroChoicesForExam([{ soap: { subjective, objective, assessment: "", plan: "" }, macroRuns }], OFFICE, "office", { includeSubjectiveFallback: false });
}

function plan(extra: Partial<Parameters<typeof buildReExamCardPlan>[0]> = {}): CardPlan {
  const catalog = officeCatalog();
  return buildReExamCardPlan({ previous: catalog, previousObjectiveHtml: OBJECTIVE, history: [catalog], initial: catalog, visitKind: "re_exam", library: OFFICE, ...extra });
}
const questions = (p: CardPlan) => p.cards.flatMap((c) => c.questions);

test("CARD-01: every non-ROM card option is a live office macro choice", () => {
  const live = new Set(OFFICE.templates.flatMap((t) => (t.questions ?? []).flatMap((q) => q.options ?? [])));
  for (const q of questions(plan())) {
    if (q.rule === "ROM-01" || q.rule === "SUBJ-01") continue;
    for (const o of q.options) assert.ok(live.has(o.label), `${q.prompt}: ${o.label}`);
  }
  const bad = applyMacroPromptUpdates(
    { subjective: SUBJECTIVE, objective: "", assessment: "", plan: "" },
    [],
    [{ section: "subjective", region: "Headaches", prompt_id: "duration", to: "<15 mins" }],
    OFFICE,
  );
  assert.equal(bad.changedCount, 0);
  assert.doesNotMatch(bad.soap.subjective, /<15 mins|&lt;15/);
});

test("CARD-02 / CARD-03 / CARD-04: previous value shown, no 'No Change' option, single picks hide the current value", () => {
  for (const q of questions(plan())) {
    if (q.rule !== "EXAM-06") assert.match(q.prompt, /(Prev|was): /);
    for (const o of q.options) assert.doesNotMatch(o.label, /no change/i);
    if (q.mode === "choose" && !q.multi_select && q.rule !== "SUBJ-01" && q.previous) {
      assert.ok(!q.options.some((o) => o.label.toLowerCase() === q.previous!.toLowerCase()), q.prompt);
    }
  }
});

test("CARD-05: at most 8 per card, Subjective before Objective, ROM then Orthopedic then Musculature", () => {
  const p = plan();
  assert.ok(p.cards.every((c) => c.questions.length <= CARD_MAX_QUESTIONS));
  const sections = p.cards.map((c) => c.section);
  assert.ok(sections.lastIndexOf("subjective") < sections.indexOf("objective"));
  const cervical = questions(p).filter((q) => q.section === "objective" && q.region === "Cervical").map((q) => q.rule);
  assert.ok(cervical.lastIndexOf("ROM-01") < cervical.indexOf("ORTHO-01"));
  assert.ok(cervical.lastIndexOf("ORTHO-01") < cervical.indexOf("MUSC-01"));
  const regions = [...new Set(questions(p).filter((q) => q.section === "objective").map((q) => q.region.split("/")[0]))];
  assert.deepEqual(regions, ["Cervical", "Thoracic", "Left Ankle"]);
});

test("SUBJ-01: 3 steps down from previous pain, Constant before Intermittent, Resolved only as the live choice", () => {
  const q = questions(plan()).find((x) => x.rule === "SUBJ-01" && x.region === "Cervical")!;
  assert.deepEqual(q.options.map((o) => o.label), ["8 Constant", "7 Constant", "6 Constant", "8 Intermittent", "7 Intermittent", "6 Intermittent", "Resolved"]);
});

test("SUBJ-02: an Intermittent complaint is never offered Constant again", () => {
  const html = SUBJECTIVE.replace(/(data-prompt-id="frequency">)Constant/g, "$1Intermittent");
  const catalog = officeCatalog(html);
  const p = plan({ previous: catalog, history: [catalog] });
  for (const q of questions(p).filter((x) => x.section === "subjective")) {
    for (const o of q.options) assert.doesNotMatch(o.label, /(^| )Constant$/);
  }
  assert.equal(p.left_out.intermittent_frequency.length, 4);
});

test("SUBJ-03: a Resolved complaint reads only Resolved and gets no further cards", () => {
  const out = collapseResolvedSubjective('<p><b><u>Cervical</u></b><br>Pain: <span class="macro-prompt" data-prompt-id="pain_scale">Resolved</span>/10 | Frequency: Constant | Provocative: Work</p>');
  assert.equal(out.collapsed > 0, true);
  assert.match(out.html, /Resolved\./);
  assert.doesNotMatch(out.html, /Frequency|Provocative|Constant/);
  const html = SUBJECTIVE.replace(/(data-prompt-id="pain_scale">)9/, "$1Resolved");
  const catalog = officeCatalog(html);
  const p = plan({ previous: catalog, history: [catalog] });
  assert.deepEqual(p.left_out.resolved_complaints, ["Cervical"]);
  assert.ok(!questions(p).some((q) => q.section === "subjective" && q.region === "Cervical"));
});

test("SUBJ-04: each complaint keeps its own Duration / Location questions", () => {
  const qs = questions(plan()).filter((q) => q.rule === "SUBJ-04");
  assert.deepEqual(qs.map((q) => q.prompt.split(" — ")[0]), ["Headaches Duration", "Headaches Location"]);
});

test("SUBJ-05: Provocative / Palliative list only active items, to remove", () => {
  const q = questions(plan()).find((x) => x.rule === "SUBJ-05" && x.region === "Headaches")!;
  assert.equal(q.mode, "remove");
  assert.deepEqual(q.options.map((o) => o.label), ["ADL's", "Work"]);
});

test("ROM-01: one movement per question, 5° steps above previous up to Normal", () => {
  assert.deepEqual(improvingRomOptions(45, 60), [50, 55, 60]);
  assert.deepEqual(improvingRomOptions(60, 60), []);
  const q = questions(plan()).find((x) => x.prompt.startsWith("Cervical Flexion"))!;
  assert.equal(q.prompt, "Cervical Flexion — Prev: 20/60°");
  assert.deepEqual(q.options.map((o) => o.label), ["25°", "30°", "35°", "40°", "45°", "50°", "55°", "60° (WNL)"]);
});

test("ROM-02: only 5° / 10° steps, holds once the target is reached, manual cards when unreachable or not given", () => {
  assert.deepEqual(strictRomProgression(30, 50, 2).values, [40, 50]);
  const early = strictRomProgression(30, 50, 3);
  assert.equal(early.values.at(-1), 50);
  const held = strictRomProgression(40, 50, 3);
  assert.deepEqual(held.values, [45, 50, 50]);
  assert.equal(held.values.at(-1), 50);
  for (const [a, b, n] of [[30, 50, 3], [20, 60, 4], [10, 45, 5]]) {
    const r = strictRomProgression(a, b, n);
    assert.ok(r.ok, r.reason ?? "");
    let prev = a;
    for (const v of r.values) {
      assert.ok([0, 5, 10].includes(v - prev), `${prev} -> ${v}`);
      prev = v;
    }
    assert.equal(prev, b);
  }
  assert.equal(strictRomProgression(30, 53, 3).ok, false);
  assert.equal(strictRomProgression(10, 80, 2).ok, false);
  const auto = plan({ autoRom: [{ region: "Cervical", movement: "flexion", degrees: 30 }] });
  assert.ok(!questions(auto).some((q) => q.prompt.startsWith("Cervical Flexion")));
  assert.ok(questions(plan()).some((q) => q.prompt.startsWith("Cervical Flexion")));
  assert.ok(extractObjectiveRom(OBJECTIVE).length > 0);
});

test("ORTHO-01: Negative tests stay on the card; Did Not Perform tests are never asked again", () => {
  assert.ok(questions(plan()).some((q) => /Medial Stability Test — was: Negative/.test(q.prompt)));
  const skipped = officeCatalog(SUBJECTIVE, OBJECTIVE.replace(/(data-prompt-id="medial_stability_test">)Negative/, "$1Did Not Perform").replace(/(data-prompt-id="spurlings">)[^<]*/, "$1Did Not Perform"));
  const p = plan({ previous: officeCatalog(), history: [officeCatalog(), skipped] });
  assert.ok(!questions(p).some((q) => /Medial Stability|Spurling/i.test(q.prompt)));
  assert.equal(p.left_out.did_not_perform.length, 2);
});

test("MUSC-01: musculature cards list only the active muscles, to remove", () => {
  const q = questions(plan()).find((x) => x.rule === "MUSC-01")!;
  assert.equal(q.mode, "remove");
  assert.match(q.prompt, /^Cervical Muscle .*tap any to REMOVE/);
  const all = OFFICE.templates.flatMap((t) => t.questions ?? []).find((x) => x.id === q.apply!.prompt_id)!.options!;
  assert.ok(q.options.length <= all.length);
  for (const o of q.options) assert.ok(q.previous!.toLowerCase().includes(o.label.toLowerCase()), o.label);
});

test("EXAM-06: the Re-Exam frequency question comes from the live Plan macro; not on Discharge", () => {
  const q = questions(plan()).find((x) => x.rule === "EXAM-06")!;
  assert.deepEqual(q.options.map((o) => o.label), ["1-2", "2-3"]);
  assert.ok(!questions(plan({ visitKind: "discharge" })).some((x) => x.rule === "EXAM-06"));
});

const PATIENT = { id: "p1", full_name: "Demo, Ofelia", matrix: {}, mri_referrals: [{ sentDate: "12/09/2026", regions: ["Cervical"] }] } as never;

test("EXAM-01: an office visit dated on the MRI Sent date gets MRI Necessary; other dates do not", () => {
  const make = () => ({ soap: { assessment: "<p>Progress slow but steady.</p>" }, macroRuns: [] });
  const on = make();
  assert.equal(applyMriSentAssessment(on, { patient: PATIENT, visitDateUs: "12/09/2026", targetAppointmentType: "Office Visit", macroLibrary: OFFICE }), true);
  assert.match(on.soap.assessment, /MRI/i);
  assert.equal(applyMriSentAssessment(make(), { patient: PATIENT, visitDateUs: "12/11/2026", targetAppointmentType: "Office Visit", macroLibrary: OFFICE }), false);
});

function examRules(targetAppointmentType: string, assessment: string, plan = "<p>A re-evaluation and examination was performed.</p>") {
  const soap = { subjective: "", objective: "", assessment, plan };
  const result = applyReexamAssessmentAndPlanRules({
    soap,
    macroRuns: [],
    targetAppointmentType,
    sourceAppointmentType: "PI New Patient",
    visitDateUs: "12/21/2026",
    patient: { id: "p1", full_name: "Demo, Ofelia", matrix: {} } as never,
    macroLibrary: OFFICE,
    protectPlan: false,
    nowIso: "2026-12-21T00:00:00.000Z",
  });
  return { soap, result };
}

test("EXAM-02 / EXAM-05: a Re-Exam with no MRI sent gets Continue Conservative Care, not the copied X-Ray text", () => {
  const { soap, result } = examRules("Re-Exam", "<p>X-Ray Necessary.</p>");
  assert.match(result.assessmentAutoSelected ?? "", /Continue Conservative Care/);
  assert.doesNotMatch(soap.assessment, /X-Ray Necessary/);
});

function exam02(
  patient: Record<string, unknown>,
  priorEncounters: Array<{ encounter_date: string; soap?: { assessment?: string } }> = [],
  assessment = "<p>X-Ray Necessary.</p>",
) {
  const soap = { subjective: "", objective: "", assessment, plan: "<p>A re-evaluation and examination was performed.</p>" };
  const result = applyReexamAssessmentAndPlanRules({
    soap,
    macroRuns: [],
    targetAppointmentType: "Re-Exam",
    sourceAppointmentType: "Re-Exam",
    visitDateUs: "12/21/2026",
    patient: { id: "p1", full_name: "Demo, Ofelia", matrix: {}, ...patient } as never,
    macroLibrary: OFFICE,
    protectPlan: false,
    nowIso: "2026-12-21T00:00:00.000Z",
    priorEncounters,
  });
  return { soap, result, plain: soap.assessment.replace(/<[^>]+>/g, " ") };
}

test("EXAM-02: Re-Exam with no MRI ordered or completed and no MRI sent today gets Continue Conservative Care", () => {
  const { plain, result } = exam02({});
  assert.match(result.assessmentAutoSelected ?? "", /Continue Conservative Care/);
  assert.match(plain, /continue with conservative chiropractic care/i);
  assert.doesNotMatch(plain, /slow but steady/i);
});

test("EXAM-02: Re-Exam after an MRI was ordered/sent on an earlier Re-Exam gets Progress slow but steady", () => {
  const sent = exam02({ mri_referrals: [{ sentDate: "11/20/2026", regions: ["Cervical"] }] });
  assert.match(sent.plain, /Progress slow but steady\./);
  assert.doesNotMatch(sent.plain, /continue with conservative chiropractic care/i);
  const earlier = exam02({}, [{ encounter_date: "11/20/2026", soap: { assessment: "<p><strong>MRI Necessary:</strong> advanced imaging is being ordered</p>" } }]);
  assert.match(earlier.plain, /Progress slow but steady\./);
  assert.doesNotMatch(earlier.plain, /continue with conservative chiropractic care/i);
});

test("EXAM-02: Re-Exam after the MRI was completed before this Re-Exam gets Progress slow but steady", () => {
  const done = exam02({ mri_referrals: [{ doneDate: "12/01/2026", reportReceivedDate: "12/03/2026", regions: ["Lumbar"] }] });
  assert.match(done.plain, /Progress slow but steady\./);
  assert.doesNotMatch(done.plain, /continue with conservative chiropractic care/i);
  const reviewed = exam02({ mri_referrals: [{ reportReviewedDate: "12/05/2026", regions: ["Lumbar"] }] });
  assert.match(reviewed.plain, /Progress slow but steady\./);
});

test("EXAM-02: an MRI sent on THIS Re-Exam still gets MRI Necessary", () => {
  const { plain, result } = exam02({ mri_referrals: [{ sentDate: "12/21/2026", regions: ["Cervical"] }] });
  assert.match(result.assessmentAutoSelected ?? "", /MRI Necessary/);
  assert.match(plain, /MRI Necessary/);
  const again = exam02(
    { mri_referrals: [{ sentDate: "11/20/2026", doneDate: "12/01/2026", regions: ["Cervical"] }, { sentDate: "12/21/2026", regions: ["Lumbar"] }] },
  );
  assert.match(again.result.assessmentAutoSelected ?? "", /MRI Necessary/);
});

test("EXAM-02: chiro-only patient with X-Ray only (no MRI) still gets Continue Conservative Care", () => {
  const { plain, result } = exam02({
    xray_referrals: [{ sentDate: "10/01/2026", doneDate: "10/02/2026", reportReviewedDate: "10/05/2026", regions: ["Cervical"] }],
    matrix: { xrayReviewed: "10/05/2026" },
  });
  assert.match(result.assessmentAutoSelected ?? "", /Continue Conservative Care/);
  assert.match(plain, /continue with conservative chiropractic care/i);
});

test("EXAM-03 / EXAM-04: Discharge gets Progress and Completed Treatment", () => {
  const { soap, result } = examRules("Final Exam / Discharge", "<p>MRI Necessary.</p>");
  assert.match(soap.assessment, /slow but steady/i);
  assert.match(result.planAutoSelected ?? "", /Completed Treatment/);
});

test("NOTE-04: an office visit carrying an exam-only Assessment switches to Progress", () => {
  assert.equal(shouldUseProgressAssessment("<p>Patient declined X-Rays today.</p>", "Office Visit"), true);
  assert.equal(shouldUseProgressAssessment("<p>Progress slow but steady.</p>", "Office Visit"), false);
});

test("TREAT-02: visits are asked about, with a warning when nothing is Canceled", () => {
  assert.match(checkInQuestion(2, false), /2 visits are not marked checked in.*Would you like.*Canceled/);
  assert.doesNotMatch(checkInQuestion(1, true), /Canceled/);
});

test("TREAT-06: hold by date, X-Ray review or first N visits; only adjustments are removed", () => {
  const visits = ["12/09/2026", "12/11/2026", "12/18/2026"];
  const byDate = resolveAdjustmentHold({ request: { no_adjustments_before_date: "12/11/2026" }, treatmentVisitDates: visits, xrayReviewDates: [] });
  assert.ok(byDate.ok && byDate.hold?.before_iso === "2026-12-11");
  const byN = resolveAdjustmentHold({ request: { no_adjustments_first_n_visits: 2 }, treatmentVisitDates: visits, xrayReviewDates: [] });
  assert.ok(byN.ok && byN.hold?.held_dates_iso.length === 2);
  assert.equal(resolveAdjustmentHold({ request: { no_adjustments_until_xray_review: true }, treatmentVisitDates: visits, xrayReviewDates: [[]] }).ok, false);
  assert.deepEqual(withoutAdjustmentPicks(["ADJ (3-4)", "TPT w/CMT", "LLLT"], { options: ["ADJ (3-4)", "TPT", "TPT w/CMT", "LLLT"] }), ["TPT", "LLLT"]);
  assert.deepEqual(stripAdjustmentCharges([{ procedureCode: "98941" }, { procedureCode: "97014" }, { procedureCode: "98943" }]), [{ procedureCode: "97014" }]);
});

// ---- TREAT-07 / TREAT-08: automatic Treatment Plan choices ----
const planMacro = (name: string) => OFFICE.templates.find((t) => t.section === "plan" && t.buttonName === name)!;
function choicesFor(macroId: string): TreatmentChoices | null {
  const macro = OFFICE.templates.find((t) => t.id === macroId);
  const q = macro?.questions.find((x) => x.linksCharges);
  return macro && q ? { name: macro.buttonName, options: q.options ?? [], optionCharges: q.optionCharges } : null;
}
const dayOf = (spec: Record<string, string[]>): WeekdayRegion[] =>
  Object.entries(spec).map(([name, picks]) => ({ macroId: planMacro(name).id, treatments: picks.map((p) => (isGenericAdjustment(p) ? AUTO_ADJ : p)) }));
function autoDay(spec: Record<string, string[]>): Record<string, string[]> {
  const res = applyAutoTreatmentRules(dayOf(spec), choicesFor);
  assert.ok(res.ok);
  return Object.fromEntries(res.regions.map((r) => [choicesFor(r.macroId)!.name, r.treatments]));
}
function fillPicks(regions: WeekdayRegion[], opts: { holdAdjustments?: boolean; pairWithCmt?: boolean }) {
  const plan = { id: "p", patientId: "x", startDate: "12/01/2026", endDate: "12/31/2026", days: { 1: regions }, active: true, createdAt: "", updatedAt: "" } as TreatmentPlan;
  const snippets = buildPlanSnippetsFromCoverage({ coverage: { plan, weekday: 1, regions }, macroLibrary: OFFICE, context: {} as MacroRenderContext, decompVisitIndex: 0, createRunId: () => "run", ...opts });
  return Object.fromEntries(snippets.map((s) => [s.macro.buttonName, s.answers[s.macro.questions.find((q) => q.linksCharges)!.id]]));
}

test("TREAT-08 / TREAT-07: generic ADJ resolves by count and pairs TPT / Manual Traction with w/CMT", () => {
  for (const word of ["ADJ", "adj", "Adjustment", "Chiropractic Adjustment", "adjust", "CMT"]) assert.ok(isGenericAdjustment(word), word);
  for (const word of ["ADJ (1-2)", "ADJ (3-4)", "ADJ (Extremity)", "TPT w/CMT", "TPT"]) assert.ok(!isGenericAdjustment(word), word);
  assert.deepEqual(autoDay({ Cervical: ["ADJ", "TPT"] }), { Cervical: ["ADJ (1-2)", "TPT w/CMT"] });
  assert.deepEqual(autoDay({ Cervical: ["Adjustment", "Manual Traction"], Lumbar: ["Chiropractic Adjustment", "Manual Traction"] }), {
    Cervical: ["ADJ (1-2)", "Manual Traction w/CMT"],
    Lumbar: ["ADJ (1-2)", "Manual Traction w/CMT"],
  });
  assert.deepEqual(autoDay({ Cervical: ["ADJ"], Thoracic: ["ADJ"], Lumbar: ["ADJ", "TPT"] }), {
    Cervical: ["ADJ (3-4)"],
    Thoracic: ["ADJ (3-4)"],
    Lumbar: ["ADJ (3-4)", "TPT w/CMT"],
  });
  // An ADJ choice named outright is kept, and still counts toward the day's total.
  assert.deepEqual(autoDay({ Cervical: ["ADJ (3-4)"], Thoracic: ["ADJ"], Lumbar: ["ADJ"] }), { Cervical: ["ADJ (3-4)"], Thoracic: ["ADJ (3-4)"], Lumbar: ["ADJ (3-4)"] });
  assert.deepEqual(autoDay({ Cervical: ["ADJ (3-4)"] }), { Cervical: ["ADJ (3-4)"] });
});

test("TREAT-08: only Cervical, Thoracic, Lumbar and Hip count; every other region is ADJ (Extremity)", () => {
  assert.deepEqual([...ADJ_COUNT_REGIONS], ["Cervical", "Thoracic", "Lumbar", "Hip"]);
  assert.deepEqual(autoDay({ Cervical: ["ADJ"], Lumbar: ["ADJ"], Hip: ["ADJ", "TPT"] }), {
    Cervical: ["ADJ (3-4)"],
    Lumbar: ["ADJ (3-4)"],
    Hip: ["ADJ (3-4)", "TPT w/CMT"],
  });
  assert.deepEqual(autoDay({ Cervical: ["ADJ"], Hip: ["ADJ"], Knee: ["ADJ", "TPT"] }), {
    Cervical: ["ADJ (1-2)"],
    Hip: ["ADJ (1-2)"],
    Knee: ["ADJ (Extremity)", "TPT w/CMT"],
  });
  assert.deepEqual(autoDay({ Hip: ["ADJ"] }), { Hip: ["ADJ (1-2)"] });
  const all4 = autoDay({ Cervical: ["ADJ"], Thoracic: ["ADJ"], Lumbar: ["ADJ"], Hip: ["ADJ"] });
  assert.ok(Object.values(all4).every((p) => p[0] === "ADJ (3-4)"));
  const extremities = ["Shoulder", "Arm/Forearm", "Elbow", "Wrist/Hand", "Thigh", "Knee", "Lower Leg", "Ankle/Foot"];
  const mixed = autoDay({ Cervical: ["ADJ"], Lumbar: ["ADJ"], ...Object.fromEntries(extremities.map((r) => [r, ["ADJ"]])) });
  assert.deepEqual(mixed.Cervical, ["ADJ (1-2)"]);
  assert.deepEqual(mixed.Lumbar, ["ADJ (1-2)"]);
  for (const r of extremities) assert.deepEqual(mixed[r], ["ADJ (Extremity)"], r);
  const rule = TITS_RULES.find((r) => r.id === "TREAT-08")!;
  assert.match(rule.summary, /Cervical, Thoracic, Lumbar and Hip/);
});

test("TREAT-07: no adjustment on that region/day keeps plain TPT / Manual Traction; sides pair separately", () => {
  assert.deepEqual(autoDay({ Cervical: ["ADJ", "TPT"], Lumbar: ["TPT", "Manual Traction"] }), {
    Cervical: ["ADJ (1-2)", "TPT w/CMT"],
    Lumbar: ["TPT", "Manual Traction"],
  });
  assert.deepEqual(autoDay({ Lumbar: ["TPT", "Manual Traction", "EMS"] }), { Lumbar: ["TPT", "Manual Traction", "EMS"] });
  const sides = applyAutoTreatmentRules([{ macroId: planMacro("Knee").id, treatments: [], sideTreatments: { left: [AUTO_ADJ, "TPT"], right: ["TPT"] } }], choicesFor);
  assert.ok(sides.ok);
  assert.deepEqual(sides.regions[0].sideTreatments, { left: ["ADJ (Extremity)", "TPT w/CMT"], right: ["TPT"] });
});

test("TREAT-07 / TREAT-08: only live macro choices are used", () => {
  const bare = (): TreatmentChoices => ({ name: "Cervical", options: ["ADJ (1-2)", "TPT"] });
  const res = applyAutoTreatmentRules([{ macroId: "c", treatments: [AUTO_ADJ, "TPT"] }], bare);
  assert.ok(res.ok);
  assert.deepEqual(res.regions[0].treatments, ["ADJ (1-2)", "TPT"]);
  const knee = applyAutoTreatmentRules([{ macroId: "k", treatments: [AUTO_ADJ] }], () => ({ name: "Knee", options: ["ADJ (1-2)"] }));
  assert.equal(knee.ok, false);
});

test("TREAT-07 / TREAT-06: block fills pair w/CMT, and held visits omit ADJ and keep plain TPT / Manual Traction", () => {
  const resolved = applyAutoTreatmentRules(dayOf({ Cervical: ["ADJ", "TPT", "Manual Traction"], Lumbar: ["TPT"] }), choicesFor);
  assert.ok(resolved.ok);
  assert.deepEqual(fillPicks(resolved.regions, { pairWithCmt: true }), { Cervical: ["ADJ (1-2)", "TPT w/CMT", "Manual Traction w/CMT"], Lumbar: ["TPT"] });
  assert.deepEqual(fillPicks(resolved.regions, { pairWithCmt: true, holdAdjustments: true }), { Cervical: ["TPT", "Manual Traction"], Lumbar: ["TPT"] });
  // A plan saved on the website with plain TPT is paired only by the T.I.T.S. block fill.
  const saved = dayOf({ Cervical: ["ADJ (1-2)", "TPT"] });
  assert.deepEqual(fillPicks(saved, { pairWithCmt: true }), { Cervical: ["ADJ (1-2)", "TPT w/CMT"] });
  assert.deepEqual(fillPicks(saved, { pairWithCmt: true, holdAdjustments: true }), { Cervical: ["TPT"] });
  assert.deepEqual(fillPicks(saved, {}), { Cervical: ["ADJ (1-2)", "TPT"] });
  for (const file of ["treatment-plan-tools.ts", "finish-block-tools.ts", "advance-report-phase-tools.ts"]) {
    const src = readFileSync(join(ROOT, "src/lib/mcp/tools", file), "utf8");
    const calls = src.split("buildPlanSnippetsFromCoverage({").slice(1);
    assert.ok(calls.length, file);
    for (const call of calls) assert.match(call.slice(0, call.indexOf("});")), /pairWithCmt: true/, file);
  }
});

test("TREAT-07 / TREAT-08: usage counter records each rule only when it fires", async () => {
  const both = await collectTitsRules(async () => autoDay({ Cervical: ["ADJ", "TPT"], Lumbar: ["ADJ", "TPT"] }));
  assert.deepEqual(both.fired.sort(), ["TREAT-07", "TREAT-08"]);
  const none = await collectTitsRules(async () => autoDay({ Cervical: ["TPT"], Lumbar: ["ADJ (1-2)", "TPT w/CMT"] }));
  assert.deepEqual(none.fired, []);
  assert.equal(addUses({}, both.fired, "2026-12-27T00:00:00.000Z")["TREAT-08"].count, 1);
});

test("RPT-05: only visits dated after Discharge are limited to the referral", () => {
  assert.equal(isPostDischargeVisit({ specialist: "X", completedDate: "12/20/2026" }, "12/15/2026"), true);
  assert.equal(isPostDischargeVisit({ specialist: "X", completedDate: "12/10/2026" }, "12/15/2026"), false);
});

test("RPT-04: report cleanup keeps Research Articles with no X-Ray and no MRI", () => {
  const html = "<div class=\"content\"><p><b><u>Research Articles</u></b></p><p>Study one: spinal manipulation outcomes (2019).</p></div>";
  const out = cleanNarrativeReportHtml(html, {});
  assert.match(out, /Research Articles/);
  assert.match(out, /Study one/);
});

test("DX-03: ICD-10 codes sort Vehicle, Headaches, Cervical, Thoracic, Lumbar", () => {
  const sorted = sortDiagnosisCodes([{ code: "S33.5XXA" }, { code: "S23.3XXA" }, { code: "S13.4XXA" }, { code: "G44.319" }, { code: "V43.52XA" }]);
  assert.deepEqual(sorted.map((d) => d.code), ["V43.52XA", "G44.319", "S13.4XXA", "S23.3XXA", "S33.5XXA"]);
});

test("IMG-01 / IMG-02: ALL CAPS findings become sentence case with short region headers", () => {
  const out = normalizeImagingFindingsText("MRI OF THE LUMBAR SPINE\nAT L4-L5 THERE IS A 3 MM DISC PROTRUSION.");
  assert.match(out, /^Lumbar:/);
  assert.match(out, /L4-L5.*3 mm disc protrusion/);
  assert.doesNotMatch(out, /THERE IS/);
});

// ---- usage counter and lookup tool ----
function memoryStore(failWrites = false) {
  const state: { usage: TitsRuleUsage; updatedAt: string | null; writes: number } = { usage: {}, updatedAt: null, writes: 0 };
  const store: TitsRuleUsageStore = {
    async read() { return { usage: structuredClone(state.usage), updatedAt: state.updatedAt }; },
    async write(_ws, usage, updatedAt) {
      if (failWrites) throw new Error("db down");
      if (updatedAt !== state.updatedAt) return false;
      state.usage = usage;
      state.updatedAt = String(++state.writes);
      return true;
    },
  };
  return { state, store };
}

test("usage counter: counts rule IDs and times only, once per call, and never throws", async () => {
  const { fired } = await collectTitsRules(async () => noteTitsRule("ROM-02", "ROM-02", "TREAT-06", "Demo Patient", "GEN-01"));
  assert.deepEqual(fired, ["ROM-02", "TREAT-06"]);
  const { state, store } = memoryStore();
  await saveTitsRuleUses(store, "ws", fired, "2026-12-01T00:00:00.000Z");
  await saveTitsRuleUses(store, "ws", ["ROM-02"], "2026-12-02T00:00:00.000Z");
  assert.deepEqual(state.usage["ROM-02"], { count: 2, first_used_at: "2026-12-01T00:00:00.000Z", last_used_at: "2026-12-02T00:00:00.000Z" });
  assert.deepEqual(Object.keys(state.usage).sort(), ["ROM-02", "TREAT-06"]);
  assert.deepEqual(Object.keys(addUses({}, ["not-a-rule"], "x")), []);
  await saveTitsRuleUses(memoryStore(true).store, "ws", ["ROM-02"], "x");
});

function toolCaller(store?: TitsRuleUsageStore): McpCaller {
  return { userId: "u1", workspaceId: "ws", demo: true, access: buildAccess({ roleTier: "owner" } as never), ruleUsage: store, audit: { async append() { return true; } } } as unknown as McpCaller;
}

test("goat_get_tits_rules: read-only lookup with search, code and unused_only", async () => {
  assert.ok(registeredTools({ writesEnabled: false }).some((t) => t.name === "goat_get_tits_rules" && t.kind === "read"));
  const { store } = memoryStore();
  await saveTitsRuleUses(store, "ws", ["ROM-02"], "2026-12-01T00:00:00.000Z");
  const run = async (args: Record<string, unknown>, s: TitsRuleUsageStore | undefined = store) => runTool(getTitsRulesTool, toolCaller(s), args, new Date());
  const ids = async (args: Record<string, unknown>) => {
    const r = await run(args);
    assert.ok(r.ok);
    return (r.data as { rules: Array<{ id: string; usage: { count: number } | null }> }).rules;
  };
  assert.deepEqual((await ids({ code: "rom-02" })).map((r) => [r.id, r.usage?.count]), [["ROM-02", 1]]);
  assert.ok((await ids({ search: "adjustment" })).some((r) => r.id === "TREAT-06"));
  assert.ok((await ids({ search: "52" })).some((r) => r.id === "CARD-05"));
  const unused = await ids({ unused_only: true });
  assert.ok(!unused.some((r) => r.id === "ROM-02" || (r.id.startsWith("GEN-") && r.id !== "GEN-08")));
  assert.ok(unused.some((r) => r.id === "GEN-08"), "counted Morning Debrief rule can appear unused");
  assert.equal((await run({ unused_only: true }, {} as TitsRuleUsageStore)).ok, false);
});

// ---- TREAT-09: restricted modality groups on the same region ----
const conflictOf = (regions: WeekdayRegion[]) => findShockwaveEmsConflict(regions, (id) => OFFICE.templates.find((t) => t.id === id));

test("TREAT-09: modalities from the same group conflict only on the same region", () => {
  assert.deepEqual(conflictOf(dayOf({ Cervical: ["Shockwave", "EMS"] })), { modalities: [{ modality: "Shockwave", regions: ["Cervical"] }, { modality: "EMS", regions: ["Cervical"] }] });
  assert.equal(conflictOf(dayOf({ Cervical: ["Shockwave"], Lumbar: ["EMS"] })), null);
  assert.ok(conflictOf([{ macroId: planMacro("Knee").id, treatments: ["EMS"], sideTreatments: { left: [], right: ["Shockwave"] } }]));
  assert.equal(conflictOf(dayOf({ Cervical: ["Shockwave"], Lumbar: ["IST", "LLLT", "Neuromuscular Re-Education"] })), null);
  assert.equal(conflictOf(dayOf({ Cervical: ["Shockwave", "IST"] })), null);
  assert.equal(conflictOf(dayOf({ Cervical: ["EMS"], Lumbar: ["EMS"] })), null);
  assert.equal(conflictOf(dayOf({ Cervical: ["EMS", "E-Stim", "Electrical Stimulation"] })), null);
  const q = planMacro("Cervical").questions.find((x) => x.linksCharges)!;
  const named = (fn: (s: string) => boolean) => (q.options ?? []).filter((o) => fn(o) || fn(q.optionCharges?.[o]?.name ?? ""));
  assert.deepEqual(named(isEmsName), ["EMS"]);
  assert.deepEqual(named(isShockwaveName), ["Shockwave"]);
  assert.deepEqual(named(isUltrasoundName), ["Ultrasound"]);
  assert.deepEqual(named(isLlltName), ["LLLT"]);
  assert.deepEqual(named(isInfraredName), ["Infrared"]);
  for (const name of ["EMS", "E-Stim", "Electrical Muscle Stimulation"]) assert.ok(isEmsName(name), name);
  for (const name of ["IST", "Inter-Segmental Traction", "Ultrasound", "Neuromuscular Re-Education"]) assert.ok(!isEmsName(name), name);

  const pairs = [["Ultrasound", "EMS"], ["Ultrasound", "Shockwave"], ["EMS", "Shockwave"], ["LLLT", "Infrared"]];
  for (const [a, b] of pairs) {
    const conflict = conflictOf(dayOf({ Cervical: [a, b] }));
    assert.ok(conflict, a + " + " + b);
    for (const message of [
      shockwaveEmsPlanRefusal("Monday", conflict!),
      shockwaveEmsBlockRefusal([{ date_us: "12/07/2026", conflict: conflict! }]),
    ]) {
      assert.ok(message.includes(a) && message.includes(b) && message.includes("Cervical"), message);
      assert.match(message, /Monday|12\/07\/2026/);
      assert.match(message, /TREAT-09.*Nothing was saved/);
    }
    assert.equal(conflictOf(dayOf({ Cervical: [a], Lumbar: [b] })), null, a + " + " + b);
  }
  assert.ok(conflictOf(dayOf({ Cervical: ["Shockwave", "EMS", "Ultrasound"] })));
  assert.equal(conflictOf(dayOf({ Cervical: ["Shockwave"], Thoracic: ["EMS"], Lumbar: ["Ultrasound"] })), null);
  for (const a of ["LLLT", "Infrared"]) {
    for (const b of ["Shockwave", "EMS", "Ultrasound", "IST"]) {
      assert.equal(conflictOf(dayOf({ Cervical: [a, b] })), null, a + " + " + b);
    }
  }
  for (const laser of ["LLLT", "Low Level Laser Therapy", "Low-Level Laser", "Cold Laser", "Laser"]) {
    for (const infrared of ["Infrared", "Infrared Therapy", "Infra-Red", "IR Therapy"]) {
      assert.ok(conflictOf(dayOf({ Cervical: [laser, infrared] })), laser + " + " + infrared);
    }
  }
  for (const charges of [
    ["Low Level Laser Therapy", "Infrared Therapy"],
    ["Therapeutic Ultrasound", "Electrical Stimulation"],
  ]) {
    const linked = findShockwaveEmsConflict(
      [{ macroId: "demo", treatments: ["Custom A", "Custom B"] }],
      () => ({
        buttonName: "Cervical",
        questions: [{
          ...q,
          optionCharges: {
            "Custom A": { name: charges[0], procedureCode: "97000", unitPrice: 0 },
            "Custom B": { name: charges[1], procedureCode: "97000", unitPrice: 0 },
          },
        }],
      }),
    );
    assert.ok(linked);
  }
});

test("TREAT-09: left and right are separate regions; bilateral and unsided regions include both", () => {
  const shoulder = planMacro("Shoulder").id;
  const sided = (side: string | null, treatment: string): WeekdayRegion => ({
    macroId: shoulder,
    treatments: [treatment],
    ...(side ? { answers: { left_right: [side] } } : {}),
  });
  assert.equal(conflictOf([...dayOf({ Cervical: ["EMS"], Lumbar: ["EMS"] }), sided("Right", "Shockwave")]), null);
  for (const [a, b] of [["Shockwave", "EMS"], ["Ultrasound", "EMS"], ["Ultrasound", "Shockwave"], ["LLLT", "Infrared"]]) {
    assert.equal(conflictOf([sided("Right", a), sided("Left", b)]), null);
    assert.ok(conflictOf([sided("Right", a), sided("Right", b)]));
    assert.ok(conflictOf([sided("Right", a), sided("Bilateral", b)]));
    assert.ok(conflictOf([sided("Right", a), sided(null, b)]));
    assert.equal(conflictOf([{ macroId: shoulder, treatments: [], sideTreatments: { left: [a], right: [b] }, answers: { left_right: ["Right"] } }]), null);
    assert.ok(conflictOf([{ macroId: shoulder, treatments: [b], sideTreatments: { left: [], right: [a] } }]));
  }
  assert.deepEqual(conflictOf([
    sided("Right", "Shockwave"), sided("Right", "EMS"),
    ...dayOf({ Lumbar: ["Ultrasound"] }),
  ]), { modalities: [
    { modality: "Shockwave", regions: ["Right Shoulder"] },
    { modality: "EMS", regions: ["Right Shoulder"] },
  ] });

  const names = new Map([
    ["right", { ...planMacro("Shoulder"), buttonName: "Right Shoulder" }],
    ["left", { ...planMacro("Shoulder"), buttonName: "Left Shoulder" }],
    ["both", { ...planMacro("Shoulder"), buttonName: "Bilateral Shoulders" }],
  ]);
  const custom = (a: string, b: string) => findShockwaveEmsConflict(
    [{ macroId: a, treatments: ["Shockwave"] }, { macroId: b, treatments: ["EMS"] }],
    (id) => names.get(id),
  );
  assert.equal(custom("right", "left"), null);
  assert.ok(custom("right", "both"));
});

test("TREAT-09: the guard is counted even though the call is refused", async () => {
  const conflict = conflictOf(dayOf({ Cervical: ["Shockwave", "EMS"] }))!;
  const { fired, result } = await collectTitsRules(async () => shockwaveEmsPlanRefusal("Monday", conflict));
  assert.deepEqual(fired, ["TREAT-09"]);
  assert.match(result, /Monday has Shockwave on Cervical and EMS on Cervical/);
  assert.match(shockwaveEmsBlockRefusal([{ date_us: "12/07/2026", conflict }]), /12\/07\/2026.*Nothing was saved/);
  const { state, store } = memoryStore();
  const guardTool = {
    ...getTitsRulesTool,
    async run() {
      noteTitsRule("ROM-02");
      return { ok: false as const, reason: "input" as const, refusal: shockwaveEmsPlanRefusal("Monday", conflict) };
    },
  };
  assert.equal((await runTool(guardTool, toolCaller(store), {}, new Date())).ok, false);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(Object.keys(state.usage), ["TREAT-09"]);
});

// ---- the registry itself ----
/** Rules whose behaviour test lives in a tool-level file (needs a full office harness). */
const COVERED_ELSEWHERE: Record<string, [string, RegExp]> = {
  "NOTE-01": ["mcp-report-workflow-rules.test.ts", /all-Unremarkable/],
  "NOTE-02": ["mcp-report-workflow-rules.test.ts", /partial Present keeps/],
  "NOTE-03": ["mcp-finish-block-and-checkout.test.ts", /musculature-only Objective/],
  "TREAT-03": ["mcp-finish-block-and-checkout.test.ts", /Close\+Check Out/],
  "BILL-01": ["mcp-report-workflow-rules.test.ts", /gets the Re-Evaluation charge/],
  "BILL-02": ["mcp-report-fast-path.test.ts", /goat_apply_mri_reviewed: expands workspace macro/],
  "RPT-02": ["mcp-report-pdf.test.ts", /RPT-03 \/ RPT-02 \/ RPT-07/],
  "RPT-03": ["mcp-report-pdf.test.ts", /RPT-03 \/ RPT-02 \/ RPT-07/],
  "RPT-07": ["mcp-report-pdf.test.ts", /asks when Recommend Decompression/],
  "RPT-06": ["no-mri-report-conditional.test.ts", /MRI/],
  "DX-01": ["mcp-report-pdf.test.ts", /DX-01/],
  "DX-02": ["mcp-diagnosis-rules.test.ts", /bundle/i],
  "REF-02": ["mcp-referral-pdf-tools.test.ts", /same document|SAME document/i],
  "PT-03": ["mcp-create-patient.test.ts", /confirm: saves the UI-shaped record/],
  "GEN-08": ["mcp-morning-debrief.test.ts", /GEN-08/],
};

test("registry: permanent IDs are unique, every Word rule 1-87 is mapped or dropped, every enforced rule is tested", () => {
  const ids = TITS_RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  const mapped = new Set(TITS_RULES.flatMap((r) => r.doc_rules));
  for (let n = 1; n <= 87; n++) assert.ok(mapped.has(String(n)) || n === 51, `Word rule ${n}`);
  const here = readFileSync(__filename, "utf8");
  const names = [...here.matchAll(/^test\("([^"]+)"/gm)].map((m) => m[1]).join("\n");
  for (const r of TITS_RULES.filter((x) => x.layer === "tits_code")) {
    const elsewhere = COVERED_ELSEWHERE[r.id];
    if (!elsewhere) {
      assert.ok(names.includes(r.id), `no test for ${r.id}`);
      continue;
    }
    const file = join(__dirname, elsewhere[0]);
    assert.ok(existsSync(file), `${r.id}: ${elsewhere[0]} missing`);
    assert.match(readFileSync(file, "utf8"), elsewhere[1], r.id);
  }
});

test("registry: every code reference names a real file and symbol", () => {
  for (const r of TITS_RULES) {
    if (r.layer === "tits_code") assert.ok(r.code.length, r.id);
    for (const ref of r.code) {
      const [file, symbols = ""] = ref.split(" :: ");
      assert.ok(existsSync(join(ROOT, file)), `${r.id}: ${file}`);
      const src = readFileSync(join(ROOT, file), "utf8");
      for (const symbol of symbols.split(",").map((s) => s.trim().split(" ")[0]).filter(Boolean)) {
        assert.ok(src.includes(symbol), `${r.id}: ${symbol} not in ${file}`);
      }
    }
  }
});

test("registry: docs/TITS_RULES.md matches the registry", () => {
  const file = join(ROOT, "docs", "TITS_RULES.md");
  if (process.argv.includes("--write-doc")) writeFileSync(file, renderTitsRulesMarkdown());
  assert.equal(readFileSync(file, "utf8"), renderTitsRulesMarkdown());
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      passed += 1;
      console.log(`PASS ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`FAIL ${name}\n`, err instanceof Error ? err.message.slice(0, 900) : err);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
