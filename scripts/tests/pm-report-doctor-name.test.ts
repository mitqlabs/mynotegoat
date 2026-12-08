/**
 * G.O.A.T. finds a PM report named after the PM doctor even when the name
 * doesn't say "PM": "Dr. Haroutunian Report", "Haroutunian 11-20-2026.pdf", and
 * the letterhead "Armen Haroutunian MD, INC." in the text. One shared doctor
 * matcher (goat-docs doctorMatchTerms / fileFromDoctor) is used by the G.O.A.T.
 * file answers, recommendations, ROM, the Specialist box status, the Edit
 * Specialist Referral G.O.A.T. Suggestion and the Smart-mode document lookup.
 * Synthetic fixtures only (no patient data).
 * Run: npx tsx scripts/tests/pm-report-doctor-name.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { askGoat, type GoatContext } from "../../src/lib/goat";
import { DEFAULT_GOAT_TERM_GROUPS } from "../../src/lib/goat-terms";
import { goatPeople } from "../../src/lib/goat-context";
import { doctorMatchTerms, fileFromDoctor, pmProviders, providerNameCore, recommendationsFromFiles, type GoatFile } from "../../src/lib/goat-docs";
import { specialistRecsSuggestion } from "../../src/lib/specialist-recs-suggestion";
import { doctorFromFileName } from "../../src/lib/goat-referrals";
import { extractFileFacts } from "../../src/lib/goat-facts";
import { pickReport } from "../../src/lib/goat-ai/report-text";
import { parseRegionQuery } from "../../src/lib/goat-regions";
import { groupsInQuestion } from "../../src/lib/goat-terms";

let pass = 0;
function test(name: string, fn: () => void) {
  fn();
  pass++;
  console.log("PASS", name);
}

const fixture = (n: string) => readFileSync(`scripts/tests/fixtures/${n}`, "utf8");
const planBreak = fixture("armen-plan-page-break.txt"); // PM report that lists earlier MRI studies
const facet = fixture("armen-facet-rfa.txt");
const f = (id: string, name: string, text: string | null, status: GoatFile["status"] = "read"): GoatFile =>
  ({ id, name, folder: "Records", uploaded: "2026-11-21T00:00:00Z", status, pages: text === null ? null : text.split("\f") }) as GoatFile;

const contacts = [
  { name: "Dr. Armen Haroutunian", category: "Specialist", subCategory: "Pain Management" },
  { name: "Dr. Raymond Tatevossian", category: "Specialist", subCategory: "Pain Management" },
  { name: "Premier Pain Solutions", category: "Specialist", subCategory: "Pain Management" },
  { name: "JHS Medical Center", category: "Specialist", subCategory: "Pain Management" },
  { name: "Dr. Otto Bonesmith", category: "Specialist", subCategory: "Orthopedics" },
];
const referredHarout = [{ name: "Dr. Armen Haroutunian", sentDate: "2026-10-01" }];

function ctxWith(files: GoatFile[], refs: Array<{ name: string; sentDate?: string }>): GoatContext {
  return {
    today: "2026-12-08", patientName: "Sample, Jane", dob: "", phone: "", email: "", address: "", alerts: [], attorney: "", caseStatus: "", lien: "", review: "", isCashPatient: false,
    doi: "", initialExam: "", priorCare: "", xrayFindings: "", mriFindings: "", specialistRecommendations: "", imaging: [],
    specialists: refs.map((r, i) => ({ id: String(i), name: r.name, sentDate: r.sentDate ?? "", completedDate: "", scheduledDate: "", recommendations: "", reportReceivedDate: "", reportReviewedDate: "" })),
    notes: "", encounters: [], plans: [], diagnoses: [], details: null, billing: null,
    termGroups: DEFAULT_GOAT_TERM_GROUPS,
    people: goatPeople(refs, contacts),
    files,
  } as unknown as GoatContext;
}

const answerText = (ctx: GoatContext, q: string) => {
  const r = askGoat(ctx, q);
  return [
    ...r.answers.map((a) => [a.title, a.source, ...(a.lines ?? []), ...(a.groups ?? []).map((g) => `${g.lead} ${g.note ?? ""}`)].join(" ")),
    ...(r.files ? [...r.files.notes, ...r.files.matches.map((m) => `${m.name} ${m.who.join(",")}`)] : []),
  ].join("\n");
};

test("shared matcher: name parts of a doctor, the letterhead corporation and practices", () => {
  assert.deepEqual(doctorMatchTerms("Dr. Armen Haroutunian"), ["Armen Haroutunian", "Haroutunian"]);
  assert.deepEqual(doctorMatchTerms("Armen Haroutunian MD, INC."), ["Armen Haroutunian", "Haroutunian"]);
  assert.deepEqual(doctorMatchTerms("Armen Haroutunian MD, INC., Glendale Office"), ["Armen Haroutunian", "Haroutunian"]);
  assert.equal(providerNameCore("Haroutunian, Armen"), "Haroutunian, Armen");
  assert.ok(doctorMatchTerms("Haroutunian, Armen").includes("Haroutunian"));
  // Practices keep their distinctive part only (the old "Center" bug stays fixed).
  assert.deepEqual(doctorMatchTerms("JHS Medical Center"), ["JHS Medical Center", "JHS"]);
  assert.deepEqual(doctorMatchTerms("Premier Pain Solutions"), ["Premier Pain Solutions", "Premier"]);
  assert.ok(!doctorMatchTerms("JHS Medical Center").includes("Center"));
});

test("shared matcher: file names and letterhead text", () => {
  for (const doctor of ["Dr. Armen Haroutunian", "Armen Haroutunian MD, INC."]) {
    assert.equal(fileFromDoctor(f("a", "Dr. Haroutunian Report.pdf", null), doctor), true, doctor);
    assert.equal(fileFromDoctor(f("b", "Haroutunian 11-20-2026.pdf", null), doctor), true, doctor);
    assert.equal(fileFromDoctor(f("c", "020926BAHA Sample, Pat - Dr. Haroutunian Report.pdf", null), doctor), true, doctor);
    assert.equal(fileFromDoctor(f("d", "Specialist_Report_-_Dr._Armen_Haroutunian.pdf", null), doctor), true, doctor);
    assert.equal(fileFromDoctor(f("e", "scan001.pdf", "Armen Haroutunian MD, INC.\nGlendale Office\nProvider: Dr. Armen Haroutunian, M.D."), doctor), true, doctor);
    assert.equal(fileFromDoctor(f("f", "MRI Lumbar.pdf", "RADIOLOGY CENTER\nMRI LUMBAR SPINE"), doctor), false, doctor);
  }
  assert.equal(fileFromDoctor(f("g", "Dr. Tatevossian Report.pdf", null), "Dr. Armen Haroutunian"), false);
});

test("PM providers: the case's specialist referral + saved pain-management contacts", () => {
  const names = pmProviders(goatPeople(referredHarout, contacts)).map((p) => p.name);
  assert.ok(names.includes("Dr. Armen Haroutunian"));
  assert.ok(names.includes("Premier Pain Solutions"));
  assert.ok(!names.includes("Dr. Otto Bonesmith"));
});

for (const [label, file] of [
  ["Dr. Haroutunian Report", f("r1", "Dr. Haroutunian Report.pdf", planBreak)],
  ["Haroutunian 11-20-2026.pdf", f("r2", "Haroutunian 11-20-2026.pdf", facet)],
] as Array<[string, GoatFile]>) {
  test(`G.O.A.T. "PM report" / "PM findings" / recommendations find "${label}"`, () => {
    const ctx = ctxWith([file], referredHarout);
    for (const q of ["PM report", "PM findings"]) {
      const t = answerText(ctx, q);
      assert.match(t, new RegExp(file.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${q}: ${t}`);
      assert.match(t, /seen, report/, `${q} status: ${t}`);
      assert.doesNotMatch(t, /no report on file yet/, q);
    }
    const q = "what did the PM recommend";
    const asked = groupsInQuestion(q, DEFAULT_GOAT_TERM_GROUPS);
    const rec = recommendationsFromFiles([file], { question: q, words: [], asked, allGroups: DEFAULT_GOAT_TERM_GROUPS, people: ctx.people ?? [], region: parseRegionQuery(q, asked) });
    assert.equal(rec?.file?.name, file.name);
    assert.ok((rec?.blocks.length ?? 0) > 0);
  });

  test(`Edit Specialist Referral G.O.A.T. Suggestion finds "${label}"`, () => {
    const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
    assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
    if (s.status === "found") assert.equal(s.file.name, file.name);
  });
}

test("letterhead text \"Armen Haroutunian MD, INC.\" alone identifies the PM report (generic file name)", () => {
  const file = f("r3", "scan-2026-11-20.pdf", facet);
  assert.match(facet, /Armen Haroutunian MD, INC\./);
  const ctx = ctxWith([file], referredHarout);
  const t = answerText(ctx, "PM report");
  assert.match(t, /scan-2026-11-20\.pdf/);
  assert.doesNotMatch(t, /no report on file yet/);
  const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
});

test("saved contact is the letterhead corporation name; file name has only the surname", () => {
  const file = f("r4", "Dr. Haroutunian Report.pdf", facet);
  const people = goatPeople([{ name: "Armen Haroutunian MD, INC." }], []);
  const s = specialistRecsSuggestion({ files: [file], specialist: "Armen Haroutunian MD, INC.", people, termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
});

test("case referred to another PM provider: a saved PM doctor's report is still found", () => {
  const file = f("r5", "Dr. Haroutunian Report.pdf", facet);
  const ctx = ctxWith([file], [{ name: "Premier Pain Solutions", sentDate: "2026-10-01" }]);
  const t = answerText(ctx, "what did the PM recommend");
  assert.match(t, /Dr\. Haroutunian Report\.pdf/);
  assert.doesNotMatch(t, /No file I've read mentions/);
});

test("doctor read off a file name drops the word Report", () => {
  assert.equal(doctorFromFileName("Dr. Haroutunian Report.pdf"), "Dr. Haroutunian");
  assert.equal(doctorFromFileName("Specialist Report - DR. ARMEN HAROUTUNIAN.pdf"), "Dr. ARMEN HAROUTUNIAN");
  assert.equal(extractFileFacts(f("r6", "Dr. Haroutunian Report.pdf", facet)).doctor, "Dr. Haroutunian");
});

test("unread scan named after the PM doctor: G.O.A.T. says it's there but not read yet", () => {
  const file = f("u1", "Dr. Haroutunian Report.pdf", null, "needsOcr");
  const ctx = ctxWith([file], referredHarout);
  const t = answerText(ctx, "PM report");
  assert.match(t, /Dr\. Haroutunian Report\.pdf looks like their report but isn't read yet/);
  assert.doesNotMatch(t, /no report on file yet/);
  const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "no-report");
  assert.match((s as { message: string }).message, /Dr\. Haroutunian Report\.pdf looks like Dr\. Armen Haroutunian's report but isn't read yet/);
});

test("Smart-mode document lookup picks the doctor-named PM report", () => {
  const file = f("r7", "Dr. Haroutunian Report.pdf", facet);
  const mri = f("m", "MRI Lumbar.pdf", "RADIOLOGY CENTER\nMRI LUMBAR SPINE\nIMPRESSION:\nDisc protrusion.");
  const pick = pickReport(ctxWith([mri, file], referredHarout), "what did the PM doctor recommend");
  assert.equal(pick?.file.name, file.name);
});

test("an MRI report is still not suggested as the PM report", () => {
  const mri = f("m", "MRI Lumbar.pdf", "RADIOLOGY CENTER\nMRI LUMBAR SPINE\nIMPRESSION:\nDisc protrusion L4-5.\nRECOMMENDATIONS:\nRecommend clinical correlation.");
  const s = specialistRecsSuggestion({ files: [mri], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "no-report");
});

console.log(`pm-report-doctor-name: ${pass} passed`);
