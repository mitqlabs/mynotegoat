/**
 * Macro Date prompts: "Fill From" picks a case date the box starts with.
 * Mock data only (fictional case).
 * Run: npx tsx scripts/tests/macro-date-sources.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  latestUsDate,
  macroDatePrefills,
  macroDateSources,
  readMacroDateSource,
  resolveMacroDate,
  type MacroDateContext,
} from "../../src/lib/macro-date-sources";
import { normalizeMacroLibrary } from "../../src/lib/macro-templates";

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const ctx: MacroDateContext = {
  visitDate: "12/08/2026",
  dateOfInjury: "2026-09-01",
  initialExam: "09/10/2026",
  discharge: "11/30/2026",
  rbSent: "2026-12-02",
  redReqSigned: "09/12/26",
  xrayReferrals: [
    { id: "x1", sentDate: "09/11/2026", doneDate: "09/12/2026", reportReceivedDate: "09/14/2026", reportReviewedDate: "09/15/2026" },
    { id: "x2", sentDate: "10/05/2026", doneDate: "10/06/2026", reportReviewedDate: "10/09/2026" },
  ],
  mriReferrals: [
    { id: "m1", sentDate: "2026-09-20", completedDate: "2026-09-25" },
    { id: "m2", sentDate: "2026-11-01" },
  ],
  specialistReferrals: [{ id: "s1", sentDate: "10/01/2026", completedDate: "10/20/2026", reportReceivedDate: "10/22/2026", reportReviewedDate: "10/23/2026" }],
  legacyReviewed: { mri: "10/02/2026" },
};

test("the Fill From list has the dates Quick Glance shows, with Title Case labels", () => {
  const labels = macroDateSources.map((s) => s.label);
  for (const want of [
    "Today (Visit Date)", "Date of Injury", "Initial Exam", "Discharge", "X-Ray Completed", "X-Ray Reviewed",
    "MRI Completed", "MRI Reviewed", "PM Completed", "PM Reviewed", "R&B Sent",
  ]) assert.ok(labels.includes(want), want);
  assert.equal(new Set(macroDateSources.map((s) => s.id)).size, macroDateSources.length);
});

test("case dates resolve to MM/DD/YYYY from any stored format", () => {
  assert.equal(resolveMacroDate("today", ctx), "12/08/2026");
  assert.equal(resolveMacroDate("dateOfInjury", ctx), "09/01/2026");
  assert.equal(resolveMacroDate("initialExam", ctx), "09/10/2026");
  assert.equal(resolveMacroDate("discharge", ctx), "11/30/2026");
  assert.equal(resolveMacroDate("rbSent", ctx), "12/02/2026");
  assert.equal(resolveMacroDate("redReqSigned", ctx), "09/12/2026");
});

test("several referrals of one type: the most recent date wins", () => {
  assert.equal(resolveMacroDate("xraySent", ctx), "10/05/2026");
  assert.equal(resolveMacroDate("xrayCompleted", ctx), "10/06/2026");
  assert.equal(resolveMacroDate("xrayReviewed", ctx), "10/09/2026");
  // The earlier X-Ray is the only one with a received date.
  assert.equal(resolveMacroDate("xrayReceived", ctx), "09/14/2026");
  assert.equal(resolveMacroDate("mriSent", ctx), "11/01/2026");
});

test("completedDate and doneDate both count; PM reads completedDate", () => {
  assert.equal(resolveMacroDate("mriCompleted", ctx), "09/25/2026");
  assert.equal(resolveMacroDate("pmCompleted", ctx), "10/20/2026");
  assert.equal(resolveMacroDate("pmReceived", ctx), "10/22/2026");
  assert.equal(resolveMacroDate("pmReviewed", ctx), "10/23/2026");
});

test("an older chart's matrix reviewed date stands in for the last referral, as in Quick Glance", () => {
  // m2 (the last MRI) has no reviewed date of its own, so the matrix date is used.
  assert.equal(resolveMacroDate("mriReviewed", ctx), "10/02/2026");
  // The last X-Ray has its own, so the matrix date is ignored.
  assert.equal(resolveMacroDate("xrayReviewed", { ...ctx, legacyReviewed: { xray: "12/30/2026" } }), "10/09/2026");
});

test("a date the case does not have is blank", () => {
  assert.equal(resolveMacroDate("pmSent", { visitDate: "12/08/2026" }), "");
  assert.equal(resolveMacroDate("discharge", { ...ctx, discharge: "" }), "");
  assert.equal(resolveMacroDate("mriReceived", ctx), "");
  assert.equal(resolveMacroDate("xrayCompleted", { ...ctx, xrayReferrals: [{ doneDate: "not a date" }, null, "x"] }), "");
  assert.equal(resolveMacroDate("xrayCompleted", { ...ctx, xrayReferrals: undefined }), "");
  assert.equal(resolveMacroDate(undefined, ctx), "");
});

test("latestUsDate compares real dates, not text", () => {
  assert.equal(latestUsDate(["12/31/2025", "01/02/2026"]), "01/02/2026");
  assert.equal(latestUsDate([]), "");
});

test("prefills only date boxes with a Fill From, no choice list, and a date on the case", () => {
  const out = macroDatePrefills(
    [
      { id: "a", options: [], dateInput: true, dateFillFrom: "xrayCompleted" },
      { id: "b", options: [], dateInput: true },
      { id: "c", options: [], dateFillFrom: "xrayCompleted" },
      { id: "d", options: ["Yes", "No"], dateInput: true, dateFillFrom: "xrayCompleted" },
      { id: "e", options: [], dateInput: true, dateFillFrom: "pmSent" },
    ],
    { ...ctx, specialistReferrals: [] },
  );
  assert.deepEqual(out, { a: "10/06/2026" });
});

test("Fill From saves with the macro and survives a reload; None is not saved", () => {
  const library = normalizeMacroLibrary({
    setName: "Mock",
    templates: [
      {
        id: "xr", section: "objective", buttonName: "X-Ray Review", body: "Taken [[date_of_xray]] [[plain]] [[bad]]",
        questions: [
          { id: "date_of_xray", label: "Date of Xray", options: [], dateInput: true, dateFillFrom: "xrayCompleted" },
          { id: "plain", label: "Plain", options: [], dateInput: true },
          { id: "bad", label: "Bad", options: [], dateInput: true, dateFillFrom: "not-a-source" },
        ],
      },
    ],
  });
  const qs = library.templates[0].questions;
  assert.equal(qs[0].dateFillFrom, "xrayCompleted");
  assert.equal("dateFillFrom" in qs[1], false);
  assert.equal("dateFillFrom" in qs[2], false);
  const again = normalizeMacroLibrary(JSON.parse(JSON.stringify(library)));
  assert.equal(again.templates[0].questions[0].dateFillFrom, "xrayCompleted");
  assert.equal(readMacroDateSource(""), undefined);
  assert.equal(readMacroDateSource("rbSent"), "rbSent");
});

test("a Fill From is dropped when the prompt is not a Date prompt", () => {
  const library = normalizeMacroLibrary({
    templates: [
      { id: "t", section: "plan", buttonName: "T", body: "[[q]]", questions: [{ id: "q", label: "Q", options: [], dateFillFrom: "rbSent" }] },
    ],
  });
  assert.equal("dateFillFrom" in library.templates[0].questions[0], false);
});

test("settings show Fill From only for Date prompts; the encounter fills it when the macro opens", () => {
  const panel = readFileSync(new URL("../../src/components/macro-settings-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /question\.dateInput === true &&[\s\S]{0,200}data-testid="fill-from-row"/);
  assert.match(panel, /<option value="">None<\/option>/);
  const workspace = readFileSync(new URL("../../src/components/encounter-workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /macroDatePrefills\(macro\.questions, buildMacroDateContext\(\)\)/);
  const quickGlance = readFileSync(new URL("../../src/components/quick-glance.tsx", import.meta.url), "utf8");
  assert.match(quickGlance, /referralDateKeys/);
});

console.log(`macro-date-sources ok (${passed})`);
