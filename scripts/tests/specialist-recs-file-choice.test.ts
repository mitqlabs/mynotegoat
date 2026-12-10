/**
 * G.O.A.T. Suggestion for a specialist referral: picks the specialist's OWN report (their name in the
 * file name), not the office's discharge that only mentions them; reads the Planned Intervention items
 * by region; mends PDF "fi" / "fl" ligature splits; drops referral / return-visit / quoted-article lines
 * and a stray "Alternatives." heading echo. Made-up text only (mirrors the shape of a real PM report).
 * Run: npx tsx scripts/tests/specialist-recs-file-choice.test.ts
 */
import assert from "node:assert/strict";
import type { GoatFile } from "../../src/lib/goat-docs";
import { doctorFileRank } from "../../src/lib/goat-docs";
import { extractRecommendations, fixLigatureSplits } from "../../src/lib/goat-recs";
import { specialistRecsSuggestion } from "../../src/lib/specialist-recs-suggestion";

const f = (id: string, name: string, pages: string[] | null, status: GoatFile["status"] = "read", uploaded = "2026-02-09"): GoatFile =>
  ({ id, name, folder: "Records", uploaded, status, pages }) as GoatFile;

const REPORT = [
  "ARMEN HAROUTUNIAN, M.D.\nPain Management Consultation\nPatient: Sample Patient\nDate of Service: 02/09/2026\nHistory of present illness: The patient reports neck and low back pain.\nPhysical exam: Tenderness over the lumbar facets.\nAssessment:\nLumbar facet syndrome. Cervical facet syndrome.",
  "RECOMMENDATIONS:\n1. Planned intervention:\n-For the patient's lumbar facet syndrome: Right L4/5 and L5/S1 facet PRP injections. The professional fee for the lumbar facet PRP injections is $4000 per injection.\n-For the patient's cervical facet syndrome: Right C4/5 and C5/6 facet PRP injections. The professional fee for the cervical facet PRP injections is $4000 per injection.\n-Alternative to injection therapy: 4 sessions cervical and 4 sessions lumbar Biowave PENS.\n-Alternative to pain management procedures: Intermittent Disc Decompression (IDD).\n2. Medications: None\n\nSincerely,\nArmen Haroutunian, M.D.",
];

const DISCHARGE = [
  "SAMPLE CHIROPRACTIC OF fi CE\nPersonal Injury Discharge Summary\nDate of Service: 03/20/2026\nPatient: Sample Patient\nThe MRI identi fi es disc protrusions and the pain is ampli fi ed with motion.",
  "Alternatives.\nRECOMMENDATIONS:\nThe patient was advised to return 2-3x per week for 3-4 weeks.\nThe patient was referred for further imaging.\nThe patient was referred to Dr. Armen Haroutunian for pain management.\nThe patient was advised to return to my office as needed.\nThe authors also update a previous finding that spinal manipulation recommended in this population is effective.",
];

const files = [
  f("dis", "020926BAHA Sample, Patient - Personal Injury Discharge.pdf", DISCHARGE, "read", "2026-03-20"),
  f("rep", "020926BAHA Sample, Patient - Dr. Haroutunian Report.pdf", REPORT, "read", "2026-02-09"),
];
const people = [{ name: "Dr. Armen Haroutunian", specialty: "Pain Management", referred: true }];

const EXPECTED = [
  "Cervical\n- Right C4/5 and C5/6 facet PRP injections.",
  "Lumbar\n- Right L4/5 and L5/S1 facet PRP injections.",
  "Alternatives\n- Alternative to Injection Therapy: 4 sessions cervical and 4 sessions lumbar Biowave PENS.\n- Alternative to Pain Management: Intermittent Disc Decompression (IDD).",
].join("\n\n");

// The specialist's own report wins over a newer office discharge that mentions them.
{
  const s = specialistRecsSuggestion({ files, specialist: "Dr. Armen Haroutunian", people });
  assert.equal(s.status, "found");
  if (s.status === "found") {
    assert.equal(s.file.id, "rep");
    assert.ok(s.text.startsWith(EXPECTED), s.text);
    assert.doesNotMatch(s.text, /^Other$/m, "no Other bucket");
    assert.doesNotMatch(s.text, /referred|return|authors|imaging|2-3x/i);
    assert.match(s.text, /^Lumbar\n- Right L4\/5 and L5\/S1 facet PRP injections\.$/m);
  }
}
// Same with the specialist typed without "Dr." and with only the surname.
for (const name of ["Armen Haroutunian", "Haroutunian", "HAROUTUNIAN"]) {
  const s = specialistRecsSuggestion({ files, specialist: name, people: [] });
  assert.equal(s.status, "found", name);
  if (s.status === "found") assert.equal(s.file.id, "rep", name);
}
// Order of the files in the list doesn't matter.
{
  const s = specialistRecsSuggestion({ files: [...files].reverse(), specialist: "Dr. Armen Haroutunian", people });
  assert.equal(s.status, "found");
  if (s.status === "found") assert.equal(s.file.id, "rep");
}

// Ranks: file name > letterhead / signature > mention in the text > mention in an office document.
assert.equal(doctorFileRank(files[1], "Dr. Armen Haroutunian"), 0);
assert.equal(doctorFileRank(files[0], "Dr. Armen Haroutunian"), 3);
assert.equal(doctorFileRank(f("x", "Scan 12.pdf", REPORT), "Armen Haroutunian"), 1, "letterhead names them");
assert.equal(doctorFileRank(f("x", "Scan 12.pdf", ["Chart note.\n" + "x ".repeat(500) + "The patient may see Dr. Haroutunian later.\n" + "y ".repeat(500)]), "Armen Haroutunian"), 2);
assert.equal(doctorFileRank(f("x", "Scan 12.pdf", ["nothing here"]), "Armen Haroutunian"), null);

// Authored by them by letterhead only (scan with a plain file name) still beats the discharge.
{
  const s = specialistRecsSuggestion({ files: [files[0], f("scan", "Scan 12.pdf", REPORT)], specialist: "Dr. Armen Haroutunian", people });
  assert.equal(s.status, "found");
  if (s.status === "found") assert.equal(s.file.id, "scan");
}

// Their report isn't read yet: say so, don't fall back to the discharge.
{
  const s = specialistRecsSuggestion({ files: [files[0], f("rep", "020926BAHA Sample, Patient - Dr. Haroutunian Report.pdf", null, "needsOcr")], specialist: "Dr. Armen Haroutunian", people });
  assert.equal(s.status, "no-report");
  assert.match(s.message, /Dr\. Haroutunian Report\.pdf looks like Dr\. Armen Haroutunian's report but isn't read yet/);
}

// No file with their name: the old behavior (any report that names them with a region-bearing plan) still works.
{
  const pm = f("pm", "Pain Center Consult.pdf", ["PAIN CENTER\nPatient: Sample\nDate of Service: 01/05/2026\nRECOMMENDATIONS:\n1. Recommend right L4/5 facet injections.\nDr. Haroutunian evaluated the patient."]);
  const s = specialistRecsSuggestion({ files: [pm], specialist: "Dr. Armen Haroutunian", people });
  assert.equal(s.status, "found");
  if (s.status === "found") assert.match(s.text, /Lumbar\n- Right L4\/5 facet injections\./);
}

// The discharge alone (nothing better): no Other bucket, no junk, no broken words.
{
  const s = specialistRecsSuggestion({ files: [files[0]], specialist: "Dr. Armen Haroutunian", people });
  if (s.status === "found") {
    assert.doesNotMatch(s.text, /^Other$/m);
    assert.doesNotMatch(s.text, /referred|authors|2-3x|as needed/i);
    assert.doesNotMatch(s.text, /^- Alternatives\.?$/m);
  }
}

// Ligature splits.
assert.equal(fixLigatureSplits("The MRI identi fi es disc protrusions."), "The MRI identifies disc protrusions.");
assert.equal(fixLigatureSplits("pain is ampli fi ed"), "pain is amplified");
assert.equal(fixLigatureSplits("our of fi ce"), "our office");
assert.equal(fixLigatureSplits("signi fi cant and suf fi cient"), "significant and sufficient");
assert.equal(fixLigatureSplits("the fi ndings and fl exion"), "the findings and flexion");
assert.equal(fixLigatureSplits("e ff ective"), "effective");
assert.equal(fixLigatureSplits("an in fl ammatory process"), "an inflammatory process");
// Normal text is left alone.
for (const t of ["The patient was seen in the office.", "Take 8 fl oz of water.", "Right L4/5 and L5/S1 facet PRP injections.", "He is a fit man of fifty.", "no fi ll needed 5 fl oz", "Fl 33101"]) {
  const out = fixLigatureSplits(t);
  if (t.includes("fi ll")) assert.equal(out, "no fill needed 5 fl oz");
  else assert.equal(out, t);
}

// Heading echo: "Alternatives." alone is dropped, a real alternative stays.
{
  const r = extractRecommendations("RECOMMENDATIONS:\nAlternatives.\nAlternative to injection therapy: Biowave PENS.\nRecommend right L4/5 facet injections.");
  assert.deepEqual(r.alternatives.map((a) => a.text), ["Biowave PENS."]);
  assert.equal(r.interventions.length, 1);
}

// Items under "Planned intervention:" on its own line end at the next numbered section.
{
  const r = extractRecommendations("Plan:\n1. Planned intervention:\n-For the patient's cervical pain: Right C4/5 facet PRP injection.\n2. Medications: Naproxen 500 mg.\n-Return in 2 weeks.");
  assert.deepEqual(r.interventions.map((i) => [i.region, i.text]), [["Cervical", "Right C4/5 facet PRP injection."]]);
  assert.deepEqual(r.medications, ["Naproxen 500 mg."]);
}

console.log("specialist-recs-file-choice: all passed");
