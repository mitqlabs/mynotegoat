import assert from "node:assert/strict";
import {
  defaultNpObjectiveTrim,
  dropNpHistory,
  isExamNoteType,
  isReExamType,
  shouldTrimExamObjective,
  isNewPatientExamType,
  isRegularVisitType,
  normalizeCarriedObjective,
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
assert.ok(o2.includes("<p><strong><u>Cervical Musculature</u></strong><br>Palpation of the cervical"), o2);
assert.ok(o2.includes("<u>Shoulder Musculature</u>") && o2.includes("Palpation of the left shoulder musculature revealed tenderness."));
assert.ok(!o2.includes("<u>Musculature</u>") && !o2.includes("C ROM") && o2.includes("K ROM") && o2.includes("<p><br></p>"));
// Copy Objective from NP: History left out, starting at the first body-region heading.
const r = dropNpHistory(np)!;
assert.ok(r.startsWith("<p><strong><u>Cervical Exam") && !r.includes("Vitals") && r.includes("Orthopedic"));
const withHead = dropNpHistory(h("Vitals") + "<p>x</p>" + h("Head Exam") + "<p>ok</p>" + h("Cervical Exam") + "<p>y</p>")!;
assert.ok(withHead.startsWith("<p><strong><u>Head Exam"));
assert.equal(dropNpHistory("<p>no headings</p>"), null);
assert.equal(normalizeNpObjectiveTrim({}).copyLeavesOutHistory, true);
// Real NP Objective shape (History of Injury, Vitals, Medical History,
// Family & Social, Functional Limitations, Chief Complaints, then Head Exam).
const npToReexam =
  h("History of Injury") + "<p>collision story</p>" +
  h("Vitals") + "<p>BP</p>" +
  h("Medical History") + "<p>none</p>" +
  h("Family & Social History") + "<p>denies</p>" +
  h("Functional Limitations") + "<p>lifting</p>" +
  h("Chief Complaints") + "<p>neck</p>" +
  h("Head Exam") + "<p>Abrasions: Unremarkable</p>" +
  h("Cervical Exam") + "<p>findings</p>";
const examOnly = dropNpHistory(npToReexam)!;
assert.ok(examOnly.startsWith("<p><strong><u>Head Exam"), examOnly.slice(0, 80));
assert.ok(examOnly.includes("Cervical Exam") && examOnly.includes("Abrasions: Unremarkable"));
for (const gone of ["History of Injury", "Vitals", "Medical History", "Family & Social", "Functional Limitations", "Chief Complaints", "collision story"]) {
  assert.ok(!examOnly.includes(gone), gone);
}

// Real-world re-exam layout from the editor: each region is ROM, then a
// GENERIC Musculature heading that shares its paragraph with one
// "Palpation of the <region> musculature..." line. Extra empty <p><br>
// and &nbsp; paragraphs sit between regions. Shoulder already has a
// region heading, with a blank line before its paragraph. Knee has ROM
// only. Headings use <p><strong><u>…</u></strong></p>, the editor's
// bold+underline form; blank lines are <p><br></p>.
const real =
  h("Cervical Range of Motion") +
  "<p>Flexion: 50/50 degrees | Extension: 60/60 degrees | Left Lateral Bending: 40/40 degrees | Right Lateral Bending: 40/40 degrees</p>" +
  "<p><br></p>" +
  "<p><strong><u>Musculature</u></strong> Palpation of the cervical musculature revealed tenderness of the upper trapezius.</p>" +
  "<p><br></p><p><br></p>" +
  h("Lumbar Range of Motion") +
  "<p>Flexion: 60/90 degrees | Extension: 20/30 degrees</p>" +
  "<p><br></p>" +
  "<p><strong><u>Musculature</u></strong> Palpation of the lumbar musculature revealed tenderness of the paraspinals.</p>" +
  "<p><br></p><p>&nbsp;</p>" +
  h("Knee Range of Motion") +
  "<p>Flexion: 100/135 degrees | Extension: 40/0 degrees</p>" +
  "<p><br></p><p><br></p>" +
  h("Shoulder Musculature") +
  "<p><br></p>" +
  "<p>Palpation of the left shoulder musculature revealed tenderness of the supraspinatus.</p>";
const expectedReal =
  "<p><strong><u>Cervical Musculature</u></strong><br>Palpation of the cervical musculature revealed tenderness of the upper trapezius.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Lumbar Musculature</u></strong><br>Palpation of the lumbar musculature revealed tenderness of the paraspinals.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Knee Range of Motion</u></strong><br>Flexion: 100/135 degrees | Extension: 40/0 degrees</p>" +
  "<p><br></p>" +
  "<p><strong><u>Shoulder Musculature</u></strong><br>Palpation of the left shoulder musculature revealed tenderness of the supraspinatus.</p>";
assert.equal(trimNpObjective(real, on), expectedReal);

// Same regions, Musculature heading in its own paragraph (musculature before ROM too).
const muscThenRom =
  h("Musculature") + "<p>Palpation of the cervical musculature revealed tightness.</p>" +
  h("Cervical Range of Motion") + "<p>Flexion: 50/50 degrees</p>" +
  h("Knee Range of Motion") + "<p>Flexion: 100/135 degrees</p>";
const muscThenRomOut = trimNpObjective(muscThenRom, on)!;
assert.ok(muscThenRomOut.includes("Cervical Musculature") && muscThenRomOut.includes("Palpation of the cervical"));
assert.ok(muscThenRomOut.includes("Knee Range of Motion") && !muscThenRomOut.includes("Cervical Range"));

// Legacy contentEditable: heading + body in one <p>, split by <br>.
const brLayout =
  "<p><strong><u>Cervical Range of Motion</u></strong><br>Flexion: 50/50 degrees<br><br><strong><u>Musculature</u></strong><br>Palpation of the cervical musculature revealed tenderness.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Lumbar Range of Motion</u></strong><br>Flexion: 60/90<br><br><strong><u>Musculature</u></strong><br>Palpation of the lumbar musculature revealed tightness.</p>";
assert.equal(
  trimNpObjective(brLayout, on),
  "<p><strong><u>Cervical Musculature</u></strong><br>Palpation of the cervical musculature revealed tenderness.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Lumbar Musculature</u></strong><br>Palpation of the lumbar musculature revealed tightness.</p>",
);

// Target structure (Mike's hand-typed note in the editor):
// a bold underlined heading, then <br>, then the paragraph in the SAME <p>
// so CSS p-margins cannot open a gap under the heading. Sections are
// separated by exactly one <p><br></p>.
assert.ok(/Musculature<\/u><\/strong><br>Palpation/.test(expectedReal), "heading and body share a paragraph, joined by one <br>");
assert.ok(!expectedReal.includes("</strong></p><p>"), "do not put the body in a following <p>");
assert.ok(!expectedReal.includes("</p><p><br></p><p><br></p>"));
assert.equal((trimNpObjective(real, on)!.match(/<p><br><\/p>/g) ?? []).length, 3);


// Real Copy-SOAP shape: ROM then a generic Musculature heading, blanks the
// editor stores between regions, and a FIRST section whose heading and
// paragraph are in separate <p> tags (the source of the heading gap).
const messy =
  "<p><br></p>" +
  h("Cervical Range of Motion") +
  "<p>Flexion: 50/50 degrees | Extension: 60/60 degrees</p>" +
  "<p><br></p>" +
  h("Musculature") +
  "<p><br></p>" +
  "<p>Palpation of the cervical musculature revealed tenderness of the upper trapezius.</p>" +
  "<p><br></p><p><br></p>" +
  h("Lumbar Range of Motion") +
  "<p>Flexion: 60/90 degrees</p>" +
  "<p><br></p>" +
  "<p><strong><u>Musculature</u></strong><br>Palpation of the lumbar musculature revealed tenderness of the paraspinals.</p>" +
  "<p><br></p><p>&nbsp;</p><p><br></p>" +
  h("Shoulder Musculature") +
  "<p><br></p>" +
  "<p>Palpation of the left shoulder musculature revealed tenderness of the supraspinatus.</p>" +
  "<p><br></p>";
const expectedClean =
  "<p><strong><u>Cervical Musculature</u></strong><br>Palpation of the cervical musculature revealed tenderness of the upper trapezius.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Lumbar Musculature</u></strong><br>Palpation of the lumbar musculature revealed tenderness of the paraspinals.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Shoulder Musculature</u></strong><br>Palpation of the left shoulder musculature revealed tenderness of the supraspinatus.</p>";
assert.equal(trimNpObjective(messy, on), expectedClean);

// Final normalizer: 1 empty at the top, heading and body as separate <p>s
// with a blank between them, 3 blanks between sections, 1 at the end.
const alreadyTrimmedButLoose =
  "<p><br></p>" +
  "<p><strong><u>Cervical Musculature</u></strong></p>" +
  "<p><br></p>" +
  "<p>Palpation of the cervical musculature revealed tenderness.</p>" +
  "<p><br></p><p><br></p><p><br></p>" +
  "<p><strong><u>Lumbar Musculature</u></strong><br>Palpation of the lumbar musculature revealed tightness.</p>" +
  "<p><br></p><p><br></p><p><br></p>" +
  "<p><strong><u>Shoulder Musculature</u></strong><br>Palpation of the left shoulder musculature revealed tenderness.</p>" +
  "<p><br></p>";
const normalized = normalizeCarriedObjective(alreadyTrimmedButLoose);
assert.equal(
  normalized,
  "<p><strong><u>Cervical Musculature</u></strong><br>Palpation of the cervical musculature revealed tenderness.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Lumbar Musculature</u></strong><br>Palpation of the lumbar musculature revealed tightness.</p>" +
  "<p><br></p>" +
  "<p><strong><u>Shoulder Musculature</u></strong><br>Palpation of the left shoulder musculature revealed tenderness.</p>",
);
const blocks = normalized.match(/<p\b[^>]*>[\s\S]*?<\/p>/g) ?? [];
const empty = (b: string) => !b.replace(/<[^>]+>/g, "").replace(/&nbsp;|\s/g, "");
assert.equal(empty(blocks[0]), false, "zero leading empties");
assert.equal(empty(blocks[blocks.length - 1]), false, "zero trailing empties");
const midRuns: number[] = [];
let run = 0;
for (const b of blocks) {
  if (empty(b)) run += 1;
  else {
    if (run) midRuns.push(run);
    run = 0;
  }
}
assert.deepEqual(midRuns, [1, 1], "exactly one empty line between sections");
assert.equal((normalized.match(/<p><br><\/p>/g) ?? []).length, 2);
assert.ok(!normalized.includes("</strong></p><p>Palpation"), "every heading shares its paragraph, including the first");

// Real re-exam notes indent with nested <blockquote> (the editor's Quote /
// indent). #283 only looked at <p>, so the trimmer emitted invalid
// <p><blockquote>…</blockquote></p>. Chrome then "repairs" that into extra
// empty paragraphs and hoisted blockquotes, which look like 2–3 blank lines
// between sections. Unwrap blockquotes and emit only clean <p>s.
const bq =
  "<p><b><u>Cervical Exam</u></b></p>" +
  "<blockquote><blockquote>" +
  "<blockquote><strong><u>Cervical Range of Motion</u></strong></blockquote>" +
  "<blockquote>Flexion: 30/60 Degrees</blockquote>" +
  "<blockquote><br></blockquote>" +
  "<blockquote><span style=\"font-weight: bolder;\"><u>Musculature</u></span></blockquote>" +
  "<blockquote>Palpation of the cervical musculature revealed tenderness of the paraspinals.</blockquote>" +
  "<blockquote><br></blockquote>" +
  "<blockquote><b><u>Lumbar Exam</u></b></blockquote>" +
  "<blockquote><span style=\"font-weight: bolder;\"><u>Musculature</u></span></blockquote>" +
  "<blockquote>Palpation of the lumbar musculature revealed tenderness of the quadratus lumborum.</blockquote>" +
  "<blockquote><br></blockquote>" +
  "<blockquote><strong><u>Musculature<br></u></strong>Palpation of the left shoulder musculature revealed tenderness of the supraspinatus.</blockquote>" +
  "</blockquote></blockquote>";
const bqOut = trimNpObjective(bq, on)!;
assert.ok(!/blockquote/i.test(bqOut), "no leftover blockquote wrappers\n" + bqOut);
assert.ok(bqOut.includes("Cervical Musculature") && bqOut.includes("Lumbar Musculature") && bqOut.includes("Shoulder Musculature"));
assert.ok(bqOut.includes("<br>Palpation of the cervical") || /Cervical Musculature<\/u><\/span><br>Palpation/.test(bqOut), bqOut);
assert.ok(!bqOut.includes("Range of Motion") && !bqOut.includes("Cervical Exam"));
assert.ok(bqOut.startsWith("<p>") && !bqOut.startsWith("<p><br>"));
assert.ok(!bqOut.endsWith("<p><br></p>"));
assert.equal((bqOut.match(/<p><br><\/p>/g) ?? []).length, 2, "one blank between each of 3 sections");
assert.equal((bqOut.match(/<p\b/g) ?? []).length, 5, "3 content paragraphs + 2 blanks");

console.log("np-objective-trim ok");


