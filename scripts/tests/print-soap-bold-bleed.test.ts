/**
 * SOAP print: an empty bold + underline line break right after an exam
 * heading (e.g. "<strong><u><br></u></strong>") must never leave bold /
 * underline open so it bleeds into the following exam lines, Assessment,
 * or Plan. Also checks multi-line bold blocks and normal headings keep
 * their formatting. Made-up fixtures only.
 * Run: npx tsx scripts/tests/print-soap-bold-bleed.test.ts
 */
import assert from "node:assert/strict";
import { buildSoapPrintDocument, prepareSoapPrintHtml } from "../../src/lib/print-soap";

const INLINE = ["span", "b", "strong", "u", "i", "em", "font"];

/** Every printed block closes its own inline formatting. */
function assertBlocksBalanced(out: string, label: string) {
  const blocks = [...out.matchAll(/<(p|li|div|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  for (const b of blocks) {
    const inner = b[2];
    if (/<(p|li|div|blockquote)\b/i.test(inner)) continue;
    for (const tag of INLINE) {
      const open = (inner.match(new RegExp("<" + tag + "(?=[\\s>/])", "gi")) ?? []).length;
      const close = (inner.match(new RegExp("</" + tag + "\\s*>", "gi")) ?? []).length;
      assert.equal(open, close, label + ": <" + tag + "> balanced inside <" + b[1] + ">: " + inner);
    }
  }
  for (const tag of INLINE) {
    const open = (out.match(new RegExp("<" + tag + "(?=[\\s>/])", "gi")) ?? []).length;
    const close = (out.match(new RegExp("</" + tag + "\\s*>", "gi")) ?? []).length;
    assert.equal(open, close, label + ": <" + tag + "> balanced overall");
  }
}

/** The printed block that contains the text. */
function blockWith(out: string, text: string) {
  const at = out.indexOf(text);
  assert.ok(at >= 0, 'contains "' + text + '"');
  const start = Math.max(
    out.lastIndexOf("<p", at),
    out.lastIndexOf("<li", at),
    out.lastIndexOf("<div", at),
    out.lastIndexOf("<blockquote", at),
  );
  const ends = ["</p>", "</li>", "</div>", "</blockquote>"]
    .map((e) => out.indexOf(e, at))
    .filter((i) => i >= 0);
  return out.slice(start, Math.min(...ends));
}

function assertPlain(out: string, text: string, label: string) {
  const block = blockWith(out, text);
  assert.doesNotMatch(block, /<(strong|b|u)\b/i, label + ': "' + text + '" is not bold/underlined: ' + block);
  assert.doesNotMatch(block, /<\/(strong|b|u)\s*>/i, label + ': "' + text + '" has no stray closing bold/underline: ' + block);
}

function assertBoldUnderline(out: string, text: string, label: string) {
  const block = blockWith(out, text);
  assert.match(block, /<(strong|b)\b/i, label + ': "' + text + '" stays bold: ' + block);
  assert.match(block, /<u\b/i, label + ': "' + text + '" stays underlined: ' + block);
}

const HEADING = "<strong><u>Shoulder Exam- right<span which_shoulder></span></u></strong>";
const EMPTY_BREAK = "<strong><u><br></u></strong>";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log("  PASS  " + name);
}

test("Rafik snippet: empty bold+underline break after Shoulder Exam heading inside a paragraph", () => {
  const out = prepareSoapPrintHtml(
    "<p>" + HEADING + EMPTY_BREAK + "Inspection: normal<br>Palpation: tender<br>" +
      "<strong><u>Knee Exam</u></strong><br>Flexion: 120</p><p>Assessment: improving.</p><p>Plan: continue care.</p>",
  );
  assertBlocksBalanced(out, "rafik p");
  assertBoldUnderline(out, "Shoulder Exam- right", "rafik p");
  for (const t of ["Inspection: normal", "Palpation: tender", "Flexion: 120", "Assessment: improving.", "Plan: continue care."]) {
    assertPlain(out, t, "rafik p");
  }
  assertBoldUnderline(out, "Knee Exam", "rafik p");
  assert.doesNotMatch(out, /<strong><u><\/p>/, "no dangling open <strong><u> before </p>");
});

test("Rafik snippet as loose text followed by block elements (closing tags used to be dropped)", () => {
  const out = prepareSoapPrintHtml(
    HEADING + EMPTY_BREAK + "<div>Inspection: normal</div><div><strong><u>Knee Exam</u></strong></div>" +
      "<p>Assessment: improving.</p><p>Plan: continue care.</p>",
  );
  assertBlocksBalanced(out, "rafik loose");
  assertBoldUnderline(out, "Shoulder Exam- right", "rafik loose");
  for (const t of ["Inspection: normal", "Assessment: improving.", "Plan: continue care."]) assertPlain(out, t, "rafik loose");
  assertBoldUnderline(out, "Knee Exam", "rafik loose");
});

test("Rafik snippet inside nested blockquotes, blank line kept", () => {
  const out = prepareSoapPrintHtml(
    "<blockquote><blockquote>" + HEADING + EMPTY_BREAK + "<br>Inspection: normal<br>" +
      "<strong><u>Knee Exam</u></strong></blockquote></blockquote><blockquote>Assessment text</blockquote>",
  );
  assertBlocksBalanced(out, "rafik blockquote");
  assertBoldUnderline(out, "Shoulder Exam- right", "rafik blockquote");
  assertPlain(out, "Inspection: normal", "rafik blockquote");
  assertBoldUnderline(out, "Knee Exam", "rafik blockquote");
  assertPlain(out, "Assessment text", "rafik blockquote");
  assert.equal((out.match(/soap-blank/g) ?? []).length, 1, "blank line after the heading is kept");
});

test("Rafik snippet inside list items", () => {
  const out = prepareSoapPrintHtml("<ul><li>" + HEADING + EMPTY_BREAK + "<br>Inspection: normal</li><li>Knee Exam</li></ul>");
  assertBlocksBalanced(out, "rafik li");
  assertBoldUnderline(out, "Shoulder Exam- right", "rafik li");
  assertPlain(out, "Inspection: normal", "rafik li");
  assertPlain(out, "Knee Exam", "rafik li");
});

test("Variations: <b><u><br/></u></b>, <em><br></em>, <i>&nbsp;<br></i>, <b><br></b>", () => {
  for (const wrapper of ["<b><u><br/></u></b>", "<em><br></em>", "<i>&nbsp;<br></i>", "<b><br></b>", "<u> <br /> </u>", "<font><br></font>"]) {
    const out = prepareSoapPrintHtml("<p>" + HEADING + wrapper + "Inspection: normal<br/>Knee Exam</p><p>Assessment</p>");
    assertBlocksBalanced(out, wrapper);
    assertBoldUnderline(out, "Shoulder Exam- right", wrapper);
    for (const t of ["Inspection: normal", "Knee Exam", "Assessment"]) assertPlain(out, t, wrapper);
  }
});

test("Nested <span> + <strong> + <u> wrappers around the break", () => {
  const out = prepareSoapPrintHtml(
    "<p><span>" + HEADING + "</span><span><u><br></u></span>Inspection: normal<br><span><strong><br></strong></span>Knee Exam</p>",
  );
  assertBlocksBalanced(out, "nested span");
  assertBoldUnderline(out, "Shoulder Exam- right", "nested span");
  assertPlain(out, "Inspection: normal", "nested span");
  assertPlain(out, "Knee Exam", "nested span");
});

test("Multi-line bold/underline block split by <br> stays bold + underlined on every line", () => {
  const out = prepareSoapPrintHtml(
    "<p><strong><u>Cervical Exam<br>Flexion: 50<br>Extension: 40</u></strong><br>Thoracic Exam<br>Rotation: 60</p>",
  );
  assertBlocksBalanced(out, "multi-line bold");
  for (const t of ["Cervical Exam", "Flexion: 50", "Extension: 40"]) assertBoldUnderline(out, t, "multi-line bold");
  assertPlain(out, "Thoracic Exam", "multi-line bold");
  assertPlain(out, "Rotation: 60", "multi-line bold");
});

test("Bold closing after a <br> on loose text does not bold the next block", () => {
  const out = prepareSoapPrintHtml("<strong>Bold text<br></strong><div>Inspection: normal</div><p>Knee Exam</p>");
  assertBlocksBalanced(out, "loose bold close");
  assert.match(blockWith(out, "Bold text"), /<strong>Bold text<\/strong>/);
  assertPlain(out, "Inspection: normal", "loose bold close");
  assertPlain(out, "Knee Exam", "loose bold close");
});

test("Normal bold + underlined headings still print bold + underlined", () => {
  const out = prepareSoapPrintHtml(
    "<p><strong><u>Shoulder Exam- right</u></strong><br>Inspection: normal</p><p><strong><u>Knee Exam</u></strong></p>",
  );
  assert.equal(
    out,
    '<p class="soap-keep soap-heading"><strong><u>Shoulder Exam- right</u></strong></p><p class="soap-keep">Inspection: normal</p>' +
      '<p class="soap-keep soap-heading"><strong><u>Knee Exam</u></strong></p>',
  );
});

test("Earlier #405 pattern (break wrapped in bold+underline between lines) stays fixed", () => {
  const out = prepareSoapPrintHtml(
    "<blockquote><blockquote><b><u>Ankle/Foot Exam-left </u></b><strong><u><br></u></strong><br>&nbsp;<br>" +
      "<strong><u>Ankle Range of Motion<br></u></strong>Flexion: 40/50 degrees</blockquote></blockquote><p>Prognosis</p>",
  );
  assertBlocksBalanced(out, "#405");
  assertBoldUnderline(out, "Ankle/Foot Exam-left", "#405");
  assertBoldUnderline(out, "Ankle Range of Motion", "#405");
  assertPlain(out, "Flexion: 40/50 degrees", "#405");
  assertPlain(out, "Prognosis", "#405");
});

test("Full printed document (Print Encounters and attached notes) has no dangling open formatting", () => {
  const doc = buildSoapPrintDocument({
    officeName: "Northside Spine Clinic",
    officeAddress: "100 Example Avenue",
    officePhone: "(512) 555-0148",
    officeFax: "",
    officeEmail: "records@example-clinic.test",
    logoDataUrl: "",
    patientName: "Sample, Patient",
    encounters: [
      {
        encounterDate: "08/20/2026",
        provider: "Dr. Alex Rivera",
        appointmentType: "Personal Injury Discharge",
        soap: {
          subjective: "<p>Neck pain.</p>",
          objective: "<p>" + HEADING + EMPTY_BREAK + "Inspection: normal<br><strong><u>Knee Exam</u></strong></p>",
          assessment: "<p>Assessment text</p>",
          plan: "<p>Plan text</p>",
        },
      },
    ],
  });
  const body = doc.slice(doc.indexOf("<main>"));
  assertBlocksBalanced(body, "document");
  assertBoldUnderline(body, "Shoulder Exam- right", "document");
  assertPlain(body, "Inspection: normal", "document");
  assertPlain(body, "Assessment text", "document");
  assertPlain(body, "Plan text", "document");
});

console.log("print-soap bold bleed ok (" + passed + " tests)");
