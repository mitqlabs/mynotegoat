/**
 * NO MRI narrative report conditional + If / Else template blocks + NO MRI failsafe.
 * Made-up fixtures only. Run: npx tsx scripts/tests/no-mri-report-conditional.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isNoMriPatient, isNoMriStatusText, patientHasMri } from "../../src/lib/no-mri";
import { renderDocumentTemplate } from "../../src/lib/document-templates";
import { buildNarrativeReportContext, renderNarrativeReportBody, type NarrativeReportBuildInput } from "../../src/lib/report-generator";
import { cleanNarrativeReportHtml } from "../../src/lib/report-html-cleanup";

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; console.log("PASS", name); } catch (e) { fail++; console.log("FAIL", name, e); }
}

// ── Detection ──
test("explicit No MRI checkbox, no MRI data -> NO MRI", () => {
  assert.equal(isNoMriPatient({ mriNotNeeded: true, mriReferrals: [], legacyMriFindings: "" }), true);
  assert.equal(patientHasMri({ mriNotNeeded: true, mriReferrals: [], legacyMriFindings: "" }), false);
});
test("legacy 'NO MRI' / 'no mri / ct' status text -> NO MRI", () => {
  for (const t of ["NO MRI", "No MRI", "no mri", "No MRI / CT", "NO MRI/CT", "No-MRI"]) assert.equal(isNoMriStatusText(t), true, t);
  assert.equal(isNoMriPatient({ mriReferrals: [], legacyMriFindings: "NO MRI" }), true);
});
test("real MRI findings are not NO MRI", () => {
  assert.equal(isNoMriStatusText("No MRI was performed but disc herniation noted"), false);
  assert.equal(patientHasMri({ mriReferrals: [], legacyMriFindings: "Lumbar: L4-5 disc herniation." }), true);
  // Checkbox still ticked but real findings on file: real data wins.
  assert.equal(isNoMriPatient({ mriNotNeeded: true, mriReferrals: [], legacyMriFindings: "C5-6 disc protrusion" }), false);
});
test("MRI referral on file (order) is not NO MRI even if No MRI box ticked", () => {
  assert.equal(isNoMriPatient({ mriNotNeeded: true, mriReferrals: [{ findings: "" }] }), false);
  assert.equal(patientHasMri({ mriNotNeeded: true, mriReferrals: [{ findings: "" }] }), true);
});
test("blank / nothing marked and nothing on file -> not marked NO MRI, but Has MRI is false", () => {
  assert.equal(isNoMriPatient({ mriReferrals: [], legacyMriFindings: "" }), false);
  assert.equal(patientHasMri({ mriReferrals: [], legacyMriFindings: "" }), false);
  assert.equal(patientHasMri({ mriReferrals: [], legacyMriFindings: "BROADWAY IMAGING CENTER" }), false);
});
test("Patient Refused / Completed Prior Care alone are not NO MRI markings", () => {
  assert.equal(isNoMriPatient({ mriNotNeeded: false, mriReferrals: [], legacyMriFindings: "Patient refused" }), false);
});

// ── If / Else engine ──
const IFELSE = "{{#if HAS_MRI}}A{{else}}B{{/if}}";
test("if/else: true -> A", () => assert.equal(renderDocumentTemplate(IFELSE, { HAS_MRI: "yes" }), "A"));
test("if/else: false -> B", () => assert.equal(renderDocumentTemplate(IFELSE, { HAS_MRI: "" }), "B"));
test("if/else with spaces {{ else }}", () => assert.equal(renderDocumentTemplate("{{#if X}}A{{ else }}B{{/if}}", {}), "B"));
test("no-else block unchanged: false -> hidden", () => assert.equal(renderDocumentTemplate("x{{#if HAS_MRI}}A{{/if}}y", { HAS_MRI: "" }), "xy"));
test("empty else hides block", () => assert.equal(renderDocumentTemplate("x{{#if HAS_MRI}}A{{else}}{{/if}}y", {}), "xy"));
test("else works for any condition", () => {
  assert.equal(renderDocumentTemplate("{{#if DISCHARGE_DATE}}done{{else}}pending{{/if}}", { DISCHARGE_DATE: "" }), "pending");
  assert.equal(renderDocumentTemplate("{{#if DISCHARGE_DATE}}done{{else}}pending{{/if}}", { DISCHARGE_DATE: "05/07/2026" }), "done");
});
test("nested if/else resolves innermost first", () => {
  const t = "{{#if A}}{{#if B}}b{{else}}nb{{/if}}{{else}}na{{/if}}";
  assert.equal(renderDocumentTemplate(t, { A: "1", B: "" }), "nb");
  assert.equal(renderDocumentTemplate(t, { A: "", B: "1" }), "na");
  assert.equal(renderDocumentTemplate(t, { A: "1", B: "1" }), "b");
});
test("tokens inside else branch resolve", () => {
  assert.equal(renderDocumentTemplate("{{#if HAS_MRI}}A{{else}}No MRI for {{NAME}}{{/if}}", { NAME: "Pat" }), "No MRI for Pat");
});

// ── Full narrative render (shared by browser + G.O.A.T.+) ──
const MRI_LINE = "At this time, patient was referred for further imaging to rule out disc and other musculoskeletal injuries. MRI report returned positive findings.";
function input(opts: { notNeeded?: boolean; mri?: Array<{ findings?: string }>; legacy?: string }): NarrativeReportBuildInput {
  return {
    office: { officeName: "Demo Office", address: "", phone: "", fax: "", email: "", doctorName: "" },
    patient: {
      firstName: "Lorenzo", lastName: "Hernandez", fullName: "Lorenzo Hernandez", dob: "", dateOfLoss: "", initialExam: "",
      phone: "", email: "", caseNumber: "", attorney: "", attorneyPhone: "", attorneyFax: "", attorneyEmail: "", attorneyAddress: "",
      caseStatus: "", lienStatus: "", priorCare: "", patientNotes: "", xrayFindings: "-",
      mriCtFindings: (opts.mri ?? []).some((m) => m.findings) ? "Cervical: disc herniation" : "-",
      specialistRecommendations: "-", mrMrsMsLastName: "Mr. Hernandez", mrMrsMsFullName: "Mr. Lorenzo Hernandez", heShe: "He", hisHer: "His",
    },
    additional: { dischargeDate: "", rbSentDate: "", redReqSignedDate: "", paidDate: "", billedAmount: "0", paidAmount: "", reviewStatus: "" },
    encounters: [], diagnoses: [], xrayReferrals: [],
    mriReferrals: (opts.mri ?? []).map((m) => ({ modalityLabel: "MRI", sentDate: "", center: "", regions: [], doneDate: "", reportReceivedDate: "", reportReviewedDate: "", findings: m.findings })),
    specialistReferrals: [],
    followUpOverrides: { mriNotNeeded: opts.notNeeded === true },
    legacyMriFindings: opts.legacy ?? "",
  } as unknown as NarrativeReportBuildInput;
}
const plain = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

const withMri = input({ mri: [{ findings: "Cervical: disc herniation" }] });
const markedNoMri = input({ notNeeded: true });
const legacyNoMri = input({ legacy: "NO MRI" });
const emptyMri = input({});

test("context HAS_MRI: with MRI yes; marked NO MRI / legacy NO MRI / empty no", () => {
  assert.equal(buildNarrativeReportContext(withMri).context.HAS_MRI, "yes");
  assert.equal(buildNarrativeReportContext(markedNoMri).context.HAS_MRI, "");
  assert.equal(buildNarrativeReportContext(legacyNoMri).context.HAS_MRI, "");
  assert.equal(buildNarrativeReportContext(emptyMri).context.HAS_MRI, "");
});
test("existing {{#if MRI_CT_FINDINGS}} is false on NO MRI", () => {
  const t = "{{#if MRI_CT_FINDINGS}}MRI findings on file{{/if}}";
  assert.equal(plain(renderNarrativeReportBody(t, buildNarrativeReportContext(markedNoMri).context)), "");
});

const tplIfElse = "<div>Start.</div><div>{{#if HAS_MRI}}MRI section: positive findings.{{else}}No MRI was performed.{{/if}}</div><div>End.</div>";
const tplIf = "<div>Start.</div><div>{{#if HAS_MRI}}MRI section: positive findings.{{/if}}</div><div>End.</div>";
for (const [label, tpl] of [["if/else", tplIfElse], ["if only", tplIf]] as const) {
  test(label + ": patient with MRI keeps If text", () => {
    const { context } = buildNarrativeReportContext(withMri);
    const out = plain(renderNarrativeReportBody(tpl, context));
    assert.match(out, /MRI section: positive findings\./);
    assert.doesNotMatch(out, /No MRI was performed/);
  });
  test(label + ": marked NO MRI -> else text / hidden", () => {
    for (const inp of [markedNoMri, legacyNoMri]) {
      const out = plain(renderNarrativeReportBody(tpl, buildNarrativeReportContext(inp).context));
      assert.doesNotMatch(out, /MRI section/);
      if (label === "if/else") assert.match(out, /No MRI was performed\./);
      assert.match(out, /Start\./); assert.match(out, /End\./);
    }
  });
  test(label + ": empty MRI findings -> else text / hidden", () => {
    const out = plain(renderNarrativeReportBody(tpl, buildNarrativeReportContext(emptyMri).context));
    assert.doesNotMatch(out, /MRI section/);
    if (label === "if/else") assert.match(out, /No MRI was performed\./);
  });
}

// ── Failsafe on unedited template (Hernandez wording) ──
const unedited = "<div>Mr. Hernandez continued to have complaints of pain. " + MRI_LINE + " A final exam was performed on 05/07/2026.</div>";
test("failsafe: NO MRI strips the MRI line, keeps neighbors", () => {
  for (const inp of [markedNoMri, legacyNoMri]) {
    const out = plain(renderNarrativeReportBody(unedited, buildNarrativeReportContext(inp).context));
    assert.doesNotMatch(out, /further imaging|positive findings/);
    assert.match(out, /Mr\. Hernandez continued to have complaints of pain\./);
    assert.match(out, /A final exam was performed on 05\/07\/2026\./);
  }
});
test("failsafe: patient WITH MRI keeps the MRI line", () => {
  const out = plain(renderNarrativeReportBody(unedited, buildNarrativeReportContext(withMri).context));
  assert.ok(out.includes(MRI_LINE), out);
});
test("failsafe: empty MRI but NOT marked NO MRI keeps the line (only NO MRI marking triggers)", () => {
  const out = plain(renderNarrativeReportBody(unedited, buildNarrativeReportContext(emptyMri).context));
  assert.ok(out.includes(MRI_LINE), out);
});
test("failsafe: spacing / punctuation / inline tag variations", () => {
  const variants = [
    "<p>Pain continues.  At this time,  patient was referred for further imaging to rule out disc and other musculoskeletal injuries.&nbsp; MRI report returned positive findings.  A final exam was performed.</p>",
    "<p>Pain continues. At this time, patient was referred for <b>further imaging</b> to rule out disc and other musculoskeletal injuries. MRI report returned positive findings. A final exam was performed.</p>",
    "<p>Pain continues.<br>At this time, patient was referred for further imaging to rule out disc and other musculoskeletal injuries. MRI report returned positive findings.<br>A final exam was performed.</p>",
  ];
  for (const v of variants) {
    const out = plain(cleanNarrativeReportHtml(v, { noMri: true }));
    assert.doesNotMatch(out, /further imaging|positive findings/, v);
    assert.match(out, /Pain continues\./);
    assert.match(out, /A final exam was performed\./);
    assert.ok(plain(cleanNarrativeReportHtml(v)).includes("positive findings"), "unchanged without noMri");
  }
});
test("failsafe: blank PM referral failsafe still works alongside", () => {
  const html = "<div>" + MRI_LINE + " Patient was referred to -. A final exam was performed on 05/07/2026.</div>";
  const out = plain(cleanNarrativeReportHtml(html, { noMri: true }));
  assert.doesNotMatch(out, /referred to -|positive findings/);
  assert.match(out, /A final exam was performed on 05\/07\/2026\./);
});

// ── Parity wiring ──
test("browser and G.O.A.T.+ both pass the No MRI flag + legacy findings", () => {
  const browser = readFileSync("src/components/patient-case-file.tsx", "utf8");
  const mcp = readFileSync("src/lib/mcp/tools/report-pdf-tools.ts", "utf8");
  for (const src of [browser, mcp]) {
    assert.match(src, /mriNotNeeded:/);
    assert.match(src, /legacyMriFindings:/);
  }
  assert.match(readFileSync("src/lib/narrative-document.ts", "utf8"), /renderNarrativeReportBody\(/);
});
test("template editor offers the Has MRI rule preset, If / Else button and Otherwise marker", () => {
  const panel = readFileSync("src/components/report-template-settings-panel.tsx", "utf8");
  const rules = readFileSync("src/components/report-template-creator/rules-tab.tsx", "utf8");
  const catalog = readFileSync("src/lib/report-template-catalog.ts", "utf8");
  assert.match(panel, /Add If \/ Else Rule/);
  assert.match(catalog, /Has MRI \/ No MRI/);
  assert.match(rules, /Add Otherwise At Cursor/);
});

console.log(pass + " passed, " + fail + " failed");
if (fail) process.exit(1);
