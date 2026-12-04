import assert from "node:assert/strict";
import {
  defaultNpObjectiveTrim,
  dropNpHistory,
  isExamNoteType,
  isReExamType,
  shouldTrimExamObjective,
  isNewPatientExamType,
  isRegularVisitType,
  normalizeNpObjectiveTrim,
  trimNpObjective,
} from "../../src/lib/np-objective-trim";

const h = (t: string) => `<p><strong><u>${t}</u></strong></p>`;
const on = { ...defaultNpObjectiveTrim, enabled: true };
const np =
  h("History of Injury") + "<p>MVC story</p>" + h("Vitals") + "<p>BP</p>" +
  h("Cervical Exam") + "<p>ok</p>" + h("Cervical Range of Motion") + "<p>Flex 40/50</p>" +
  h("Knee Exam- right") + "<p>swelling</p>" + h("Knee Range of Motion") +
  "<p>Flexion: 100/135 degrees | Extension: 40/0 degrees</p>" + h("Orthopedic Assessment") + "<p>neg</p>" +
  h("Musculature") + "<p><b>Cervical Musculature</b>: hypertonic</p><p><b>Lumbar Musculature</b>: spasm</p>";

const out = trimNpObjective(np, on)!;
assert.ok(out.includes("Cervical Musculature") && out.includes("Lumbar Musculature"));
assert.ok(out.includes("Knee Range of Motion") && out.includes("100/135"));
assert.ok(out.indexOf("Knee Range") < out.indexOf("Cervical Musculature"), "order kept");
assert.ok(!out.includes("<u>Musculature</u>"), "bare generic heading dropped");
assert.ok(trimNpObjective(h("Musculature") + "<p>General tightness.</p>", on)!.includes("<u>Musculature</u>"), "generic with its own paragraph kept");
for (const gone of ["History of Injury", "Vitals", "Cervical Exam", "Cervical Range", "Knee Exam", "Orthopedic", "MVC"]) {
  assert.ok(!out.includes(gone), gone);
}
assert.ok(!trimNpObjective(np, { ...on, keep: { ...on.keep, rom: false } })!.includes("Knee"));
const both = trimNpObjective(np, { ...on, romOnlyIfNoMusculature: false })!;
assert.ok(both.includes("Cervical Range of Motion") && both.includes("Knee Range"));
const ortho = trimNpObjective(np, { ...on, keep: { ...on.keep, ortho: true, vitals: true } })!;
assert.ok(ortho.includes("Orthopedic") && ortho.includes("Vitals") && !ortho.includes("Cervical Exam"));
assert.equal(trimNpObjective("<p>no headings here</p>", on), null);
assert.equal(trimNpObjective(h("Vitals") + "<p>x</p>", on), null);
assert.equal(normalizeNpObjectiveTrim(undefined).enabled, false);
assert.ok(isNewPatientExamType("New Patient") && isNewPatientExamType("Initial Exam"));
assert.ok(isReExamType("Personal Injury Re-Exam") && isExamNoteType("Re-Exam") && isExamNoteType("New Patient"));
assert.ok(isRegularVisitType("Follow-Up") && !isRegularVisitType("Re-Exam") && !isRegularVisitType("New Patient"));
assert.ok(shouldTrimExamObjective("New Patient", "Personal Injury Office Visit", on));
assert.ok(shouldTrimExamObjective("Personal Injury Re-Exam", "Follow-Up", on));
assert.ok(!shouldTrimExamObjective("Personal Injury Re-Exam", "Personal Injury Re-Exam", on));
assert.ok(!shouldTrimExamObjective("New Patient", "Re-Exam", on));
assert.ok(!shouldTrimExamObjective("Follow-Up", "Follow-Up", on));
assert.ok(!shouldTrimExamObjective("Re-Exam", "Follow-Up", { ...on, enabled: false }));
// Generic Musculature block with palpation paragraphs -> per-region headings.
const np2 = h("Vitals") + "<p>BP</p>" + h("Cervical Range of Motion") + "<p>C ROM</p>" + h("Knee Range of Motion") + "<p>K ROM</p>" + h("Musculature") +
  "<p>Palpation of the cervical musculature revealed hypertonicity.</p><p>Palpation of the lumbar musculature revealed spasm.</p><p>Palpation of the left shoulder musculature revealed tenderness.</p>";
const o2 = trimNpObjective(np2, on)!;
assert.ok(o2.includes("<p><strong><u>Cervical Musculature</u></strong></p><p>Palpation of the cervical"), o2);
assert.ok(o2.includes("<u>Shoulder Musculature</u>") && o2.includes("Palpation of the left shoulder musculature revealed tenderness."));
assert.ok(!o2.includes("<u>Musculature</u>") && !o2.includes("C ROM") && o2.includes("K ROM") && o2.includes("<p><br></p>"));
// Copy Objective from NP: History left out, starting at the first body-region heading.
const r = dropNpHistory(np)!;
assert.ok(r.startsWith("<p><strong><u>Cervical Exam") && !r.includes("Vitals") && r.includes("Orthopedic"));
const withHead = dropNpHistory(h("Vitals") + "<p>x</p>" + h("Head Exam") + "<p>ok</p>" + h("Cervical Exam") + "<p>y</p>")!;
assert.ok(withHead.startsWith("<p><strong><u>Head Exam"));
assert.equal(dropNpHistory("<p>no headings</p>"), null);
assert.equal(normalizeNpObjectiveTrim({}).copyLeavesOutHistory, true);
console.log("np-objective-trim ok");
