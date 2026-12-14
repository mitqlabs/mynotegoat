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
import { doctorMatchTerms, fileFromDoctor, isImagingFileName, isPmReportName, pmProviders, providerNameCore, recommendationsFromFiles, type GoatFile } from "../../src/lib/goat-docs";
import { goatFileFor, patientFileRecords, primeGoatText } from "../../src/lib/goat-files";
import { renameFileRecord, type FileManagerState } from "../../src/lib/file-manager";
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

// ---------------------------------------------------------------------------
// A file whose NAME says "PM REPORT" (the doctor's name isn't in the file)
// ---------------------------------------------------------------------------
const ocrGarbled = facet.replace(/Haroutunian/g, "Haroutunlan").replace(/Armen/g, "Arrnen"); // a scan: OCR can't read the name
const pmNamed = "020526GUAN Sample, Ani - PM REPORT.pdf";

test("file names that say PM report are recognised; referrals, imaging and office papers are not", () => {
  for (const n of [pmNamed, "020526GUAN_Sample__Ani_-_PM_REPORT.pdf", "Pain Management Report.pdf", "PM Consult 11-20.pdf", "pm follow up.pdf", "Sample - Pain Mgmt Eval", "Dr Smith PM progress note.pdf"]) {
    assert.ok(isPmReportName(n), n);
  }
  for (const n of ["PM Referral.pdf", "Specialist Referral - PM.pdf", "PM MRI Report.pdf", "MRI REPORT.pdf", "Discharge Report PM.pdf", "Lien.pdf", "ID.jpg", "Info.pdf", "Appointment 3 PM report.pdf".replace("3 PM", "3pm")]) {
    assert.ok(!isPmReportName(n), n);
  }
});

test("Suggestion: \"PM REPORT\" file is the PM report even when the doctor's name can't be read from it", () => {
  assert.doesNotMatch(ocrGarbled, /Haroutunian/);
  const file = f("n1", pmNamed, ocrGarbled);
  const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
  if (s.status === "found") {
    assert.equal(s.file.name, pmNamed);
    assert.equal(s.nameOnly, true, "says it was chosen from the file name");
  }
});

test("Suggestion: a PM REPORT that lists earlier MRI studies and doesn't name the doctor is still found", () => {
  const noName = planBreak.replace(/Haroutunian/g, "Unreadable").replace(/Armen/g, "Name");
  const s = specialistRecsSuggestion({ files: [f("n2", pmNamed, noName)], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
});

test("Suggestion: a report that names the doctor is not marked name-only", () => {
  const s = specialistRecsSuggestion({ files: [f("n3", pmNamed, facet)], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found");
  if (s.status === "found") assert.ok(!s.nameOnly);
});

test("Suggestion: the specialist isn't a PM doctor (orthopedics) → a PM REPORT file is not theirs", () => {
  const s = specialistRecsSuggestion({
    files: [f("n4", pmNamed, ocrGarbled)],
    specialist: "Dr. Otto Bonesmith",
    people: goatPeople([{ name: "Dr. Otto Bonesmith", sentDate: "2026-10-01" }], contacts),
    termGroups: DEFAULT_GOAT_TERM_GROUPS,
  });
  assert.equal(s.status, "no-report");
});

test("Suggestion: a specialist who isn't in Contacts yet counts as the PM for a PM REPORT file", () => {
  const s = specialistRecsSuggestion({ files: [f("n5", pmNamed, ocrGarbled)], specialist: "Dr. New Doctor", people: [], termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
});

test("G.O.A.T. answers \"PM report\" / recommendations from the PM REPORT file (same shared matcher)", () => {
  const file = f("n6", pmNamed, ocrGarbled);
  const ctx = ctxWith([file], referredHarout);
  assert.ok(fileFromDoctor(file, "Dr. Armen Haroutunian", true));
  assert.ok(!fileFromDoctor(file, "Dr. Armen Haroutunian", false), "without the PM flag only the doctor's name counts");
  const t = answerText(ctx, "PM report");
  assert.match(t, /PM REPORT\.pdf/);
  assert.doesNotMatch(t, /no report on file yet/);
  const q = "what did the PM recommend";
  const asked = groupsInQuestion(q, DEFAULT_GOAT_TERM_GROUPS);
  const rec = recommendationsFromFiles([file], { question: q, words: [], asked, allGroups: DEFAULT_GOAT_TERM_GROUPS, people: ctx.people ?? [], region: parseRegionQuery(q, asked) });
  assert.equal(rec?.file?.name, pmNamed);
  assert.equal(rec?.nameOnly, true);
  assert.equal(pickReport(ctx, "what did the PM doctor recommend")?.file.name, pmNamed);
});

test("an unread scan named PM REPORT: says it looks like the PM's report and isn't read yet", () => {
  const file = f("n7", pmNamed, null, "needsOcr");
  const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "no-report");
  assert.match((s as { message: string }).message, /PM REPORT\.pdf looks like Dr\. Armen Haroutunian's report but isn't read yet/);
});

test("Ani-style file list: 6 files, ID / Lien / Info unread, PM REPORT read: report found, no unread message", () => {
  const files = [
    f("a1", "ID.jpg", null, "unread"),
    f("a2", "020526GUAN MRI REPORT.pdf", "RADIOLOGY CENTER\nMRI LUMBAR SPINE\nIMPRESSION:\nDisc protrusion L4-5."),
    f("a3", "020526GUAN Sample, Ani - Specialist Referral - Dr. Armen Haroutunian.pdf", "REFERRAL FORM\nReason for referral: pain management."),
    f("a4", "Lien.pdf", null, "needsOcr"),
    f("a5", "Info.pdf", null, "unread"),
    f("a6", pmNamed, ocrGarbled),
  ];
  const s = specialistRecsSuggestion({ files, specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
  // Nothing found yet: the card says how many files aren't read and lets the user read them.
  const none = specialistRecsSuggestion({ files: files.filter((x) => x.id !== "a6"), specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(none.status, "no-report");
  assert.equal((none as { unread?: number }).unread, 3);
  assert.match((none as { message: string }).message, /3 files aren't read yet/);
});

test("a PM REFERRAL file is never taken as the PM report", () => {
  const s = specialistRecsSuggestion({ files: [f("n8", "PM Referral.pdf", "REFERRAL FORM\nPlease evaluate for pain management.")], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "no-report");
});

// ---------------------------------------------------------------------------
// A patient surname that contains "mri" / "ct" must not make their files "imaging"
// (the real case: every file for a patient named Gu-mri-kyan was skipped as an MRI)
// ---------------------------------------------------------------------------
test("imaging file names are whole words: a surname with mri / ct inside is not an MRI", () => {
  for (const n of ["MRI REPORT.pdf", "020526ZAMR MRI REPORT.pdf", "020526ZAMR_MRI_REPORT.pdf", "Lumbar MRI 11-20.pdf", "LumbarMRI.pdf", "MRIReport.pdf", "X-Ray Lumbar.pdf", "xray.pdf", "Cervical XR.pdf", "CT Head.pdf", "CAT scan.pdf", "Radiograph L-spine.pdf"]) {
    assert.ok(isImagingFileName(n), n);
  }
  for (const n of ["020526ZAMR Zamrian, Ani - Dr. Armen Haroutunian Report", "020526ZAMR Zamrian, Ani - PM REPORT.pdf", "Pactonian PM Report.pdf", "ZAMRIAN Lien.pdf", "ZAMRIAN, ANI Info.pdf", "Stuckey Report.pdf"]) {
    assert.ok(!isImagingFileName(n), n);
  }
});

test("Suggestion finds the doctor-named report for a patient whose surname contains \"mri\" (6 files, all read)", () => {
  const files = [
    f("z1", "ID.jpg", "DRIVER LICENSE"),
    f("z2", "020526ZAMR MRI REPORT.pdf", "RADIOLOGY CENTER\nMRI LUMBAR SPINE\nIMPRESSION:\nDisc protrusion L4-5."),
    f("z3", "020526ZAMR Zamrian, Ani - Specialist Referral - Dr. Armen Haroutunian.pdf", "REFERRAL FORM\nReason for referral: pain management."),
    f("z4", "Lien.pdf", "LIEN"),
    f("z5", "Info.pdf", "Patient information"),
    f("z6", "020526ZAMR Zamrian, Ani - Dr. Armen Haroutunian Report", facet),
  ];
  const s = specialistRecsSuggestion({ files, specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
  if (s.status === "found") assert.equal(s.file.name, files[5].name);
  // The same surname with the "PM REPORT" name and an unreadable doctor name.
  const s2 = specialistRecsSuggestion({ files: [...files.slice(0, 5), f("z7", "020526ZAMR Zamrian, Ani - PM REPORT.pdf", ocrGarbled)], specialist: "Dr. Armen Haroutunian", people: goatPeople(referredHarout, contacts), termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s2.status, "found", s2.status === "found" ? "" : s2.message);
});

// ---------------------------------------------------------------------------
// Renaming a file: its read text stays with the FILE (storage path), every check uses the NEW name
// ---------------------------------------------------------------------------
test("rename: the file stays read (text tied to its storage path) and G.O.A.T. uses the new name only", () => {
  const path = "owner-1/SYSTEM-PATIENT-PT-1/1797018595132-020526ZAMR_Zamrian__Ani_-_PM_REPORT.pdf";
  const oldName = "020526ZAMR Zamrian, Ani - PM REPORT.pdf";
  const newName = "020526ZAMR Zamrian, Ani - Dr. Armen Haroutunian Report";
  const rec = { id: "FILE-1", name: oldName, folderId: "SYSTEM-PATIENT-PT-1", mimeType: "application/pdf", sizeBytes: 147407, storagePath: path, createdAt: "2026-12-11T19:49:55.536Z", updatedAt: "2026-12-11T19:49:55.536Z" };
  let state = {
    folders: [{ id: "SYSTEM-PATIENT-PT-1", name: "020526ZAMR Zamrian, Ani", parentId: null, createdAt: "2026-04-09T00:00:00Z", updatedAt: "2026-12-11T00:00:00Z", patientId: "PT-1", isSystemFolder: true }],
    files: [rec],
  } as unknown as FileManagerState;
  // Read once (this is what "Read files" / the office text cache does); text is keyed by storage path.
  primeGoatText({ v: 1, path, size: 147407, method: "text", pages: facet.split("\f"), pageCount: 1, pendingOcrPages: [], extractedAt: "2026-12-11T19:49:56Z" });
  const goatBefore = patientFileRecords(state, "PT-1").map((r) => goatFileFor(r.file, r.folder));
  assert.equal(goatBefore[0].status, "read");
  assert.equal(goatBefore[0].name, oldName);

  state = renameFileRecord(state, "FILE-1", newName);
  assert.equal(state.files[0].storagePath, path, "a rename never changes the storage path");
  const after = patientFileRecords(state, "PT-1").map((r) => goatFileFor(r.file, r.folder));
  assert.equal(after.length, 1, "no leftover entry under the old name");
  assert.equal(after[0].id, "FILE-1");
  assert.equal(after[0].name, newName);
  assert.equal(after[0].status, "read", "still read: no re-read after a rename");
  assert.deepEqual(after[0].pages, goatBefore[0].pages, "same text");
  assert.ok(!after.some((x) => x.name === oldName));

  // Every G.O.A.T. check uses the new name at once.
  const people = goatPeople(referredHarout, contacts);
  const s = specialistRecsSuggestion({ files: after, specialist: "Dr. Armen Haroutunian", people, termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found", s.status === "found" ? "" : s.message);
  if (s.status === "found") assert.equal(s.file.name, newName);
  const chat = answerText(ctxWith(after, referredHarout), "PM report");
  assert.ok(chat.includes("Dr. Armen Haroutunian Report"), chat);
  assert.ok(!chat.includes("PM REPORT"), "old name is not listed after the rename");
  // The other direction: renamed to something that isn't the doctor's report → no longer matched.
  const lien = renameFileRecord(state, "FILE-1", "Lien.pdf");
  const none = specialistRecsSuggestion({ files: patientFileRecords(lien, "PT-1").map((r) => goatFileFor(r.file, r.folder)), specialist: "Dr. Armen Haroutunian", people, termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(none.status, "found", "text still names the doctor on its letterhead, so it is still found by content");
  if (none.status === "found") assert.equal(none.file.name, "Lien.pdf");
});

test("rename shows up in G.O.A.T. at once: saving the file list notifies the file reader; reading is tracked by path", () => {
  const fm = readFileSync("src/lib/file-manager.ts", "utf8");
  assert.match(fm, /export function saveFileManagerState[\s\S]{0,400}notifyChange\(STORAGE_KEY\)/);
  const gf = readFileSync("src/lib/goat-files.ts", "utf8");
  assert.match(gf, /state\.current\?\.path === file\.storagePath/);
  assert.doesNotMatch(gf, /current\?\.fileName === file\.name/);
});

test("Specialist status, chat and Suggestion agree: completed referral with the report in Patient Files is not \"waiting on the report\"", () => {
  const file = f("s1", "020526ZAMR Zamrian, Ani - Dr. Armen Haroutunian Report", facet);
  file.uploaded = "2026-12-11T19:49:55.536Z";
  const ctx = ctxWith([file], [{ name: "Dr. Armen Haroutunian", sentDate: "2026-04-20" }]);
  (ctx.specialists[0] as { completedDate: string }).completedDate = "2026-06-03";
  const card = answerText(ctx, "specialist referrals");
  assert.doesNotMatch(card, /waiting on the report/, card);
  assert.match(card, /report uploaded 12\/11\/2026/, card);
  assert.match(card, /Dr\. Armen Haroutunian Report/, card);
  // Same file list, same matcher: the chat answer and the popup Suggestion find the same file.
  assert.match(answerText(ctx, "pm rec"), /Dr\. Armen Haroutunian Report/);
  const s = specialistRecsSuggestion({ files: [file], specialist: "Dr. Armen Haroutunian", people: ctx.people ?? [], termGroups: DEFAULT_GOAT_TERM_GROUPS });
  assert.equal(s.status, "found");
  // Still waiting when there is no report in the files.
  const empty = ctxWith([], [{ name: "Dr. Armen Haroutunian", sentDate: "2026-04-20" }]);
  (empty.specialists[0] as { completedDate: string }).completedDate = "2026-06-03";
  assert.match(answerText(empty, "specialist referrals"), /waiting on the report/);
});

console.log(`pm-report-doctor-name: ${pass} passed`);
