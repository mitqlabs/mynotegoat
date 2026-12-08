/**
 * G.O.A.T. Suggestion in Edit Specialist Referral: reads the specialist's PM report
 * from Patient Files with the same reader G.O.A.T. uses for "what did dr X recommend",
 * and Use fills / appends the Recommendations box. Made-up report text only.
 * Run: npx tsx scripts/tests/specialist-recs-suggestion.test.ts
 */
import assert from "node:assert/strict";
import { recommendationsFromFiles, type GoatFile } from "../../src/lib/goat-docs";
import { parseRegionQuery } from "../../src/lib/goat-regions";
import { applyRecsSuggestion, specialistRecsSuggestion } from "../../src/lib/specialist-recs-suggestion";

const f = (id: string, name: string, pages: string[] | null, status: GoatFile["status"] = "read"): GoatFile =>
  ({ id, name, folder: "Records", uploaded: "2026-03-01", status, pages }) as GoatFile;

const PM_REPORT = [
  "MOCK PAIN CENTER\nJANE MOCKERTON, M.D.\nPatient: Kara Testpatient\nConsultation Visit 02/25/2026\nPHYSICAL EXAMINATION:\nCervical spine: Range of motion of the cervical spine is 40 degrees in anterior flexion with pain.",
  "RECOMMENDATIONS:\n1. Recommend right L4/5 facet injections.\n2. Alternative: lumbar medial branch blocks.\nFollow up in 4 weeks.",
];
const MRI = ["RADIOLOGY CENTER\nMRI LUMBAR SPINE\nIMPRESSION:\nDisc protrusion L4-5.\nRECOMMENDATIONS:\nRecommend clinical correlation and orthopedic consultation."];
const files = [
  f("ref", "Specialist Referral - DR. JANE MOCKERTON.pdf", ["SPECIALIST REFERRAL FORM\nRefer to: Dr. Jane Mockerton — Pain Management\nDate of Referral: 01/20/2026"]),
  f("pm", "Specialist Report - DR. JANE MOCKERTON.pdf", PM_REPORT),
  f("mri", "MRI Lumbar.pdf", MRI),
];
const people = [{ name: "Dr. Jane Mockerton", specialty: "Pain Management", referred: true }];

// Same text as G.O.A.T.'s recommendations answer (its Copy text).
{
  const q = "recommendations from Dr. Jane Mockerton";
  const goat = recommendationsFromFiles(files, { question: q, words: [], asked: [], allGroups: [], people, region: parseRegionQuery(q, []) });
  const s = specialistRecsSuggestion({ files, specialist: "Dr. Jane Mockerton", people });
  assert.equal(s.status, "found");
  if (s.status === "found") {
    assert.equal(s.text, goat?.text.trim());
    assert.equal(s.file.id, "pm");
    assert.match(s.text, /Lumbar\n- Right L4\/5 facet injections\./);
    assert.match(s.text, /Alternatives\n- Lumbar medial branch blocks\./);
    assert.match(s.text, /Follow up\n- In 4 weeks\./);
    assert.doesNotMatch(s.text, /clinical correlation/i, "MRI report lines must not be suggested");
  }
}

// MRI only → no PM report.
{
  const s = specialistRecsSuggestion({ files: [files[0], files[2]], specialist: "Dr. Jane Mockerton", people });
  assert.equal(s.status, "no-report");
  assert.match(s.message, /^No PM report found for Dr\. Jane Mockerton in Patient Files\./);
}

// Another specialist on the referral → don't suggest a different doctor's recommendations.
{
  const s = specialistRecsSuggestion({ files, specialist: "Dr. Bob Someone", people });
  assert.equal(s.status, "no-report");
}

// Report not read yet → say so.
{
  const s = specialistRecsSuggestion({ files: [f("pm", "Specialist Report - DR. JANE MOCKERTON.pdf", null, "needsOcr")], specialist: "Dr. Jane Mockerton", people });
  assert.equal(s.status, "no-report");
  assert.match(s.message, /Specialist Report - DR\. JANE MOCKERTON\.pdf looks like Dr\. Jane Mockerton's report but isn't read yet/);
}

// Report read but no recommendations.
{
  const s = specialistRecsSuggestion({
    files: [f("pm", "Specialist Report - DR. JANE MOCKERTON.pdf", ["PAIN CENTER\nJANE MOCKERTON, M.D.\nPHYSICAL EXAMINATION:\nTenderness."])],
    specialist: "Dr. Jane Mockerton",
    people,
  });
  assert.equal(s.status, "no-recs");
}

// Use: fill when empty, append below existing text, never duplicate.
assert.equal(applyRecsSuggestion("", "Lumbar\n- X"), "Lumbar\n- X");
assert.equal(applyRecsSuggestion("Old text", "Lumbar\n- X"), "Old text\n\nLumbar\n- X");
assert.equal(applyRecsSuggestion("Old text\n\nLumbar\n- X", "Lumbar\n- X"), "Old text\n\nLumbar\n- X");

console.log("specialist-recs-suggestion: all passed");
