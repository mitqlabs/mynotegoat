/**
 * Treatment Plan Plan Note line breaks (server-side / G.O.A.T.+ MCP fill).
 *
 * Plan region macros are stored as inline HTML (`<strong><u>Cervical:</u></strong>&nbsp;...`).
 * In the browser, appendSoapSection → normalizeEditorBlocks wraps each inline
 * snippet in its own <p>, so every region and Exercises: is on its own line.
 * On the server (no DOMParser) the old regex fallback skipped that wrapping,
 * so goat_apply_treatment_plan wrote every region on one horizontal line.
 *
 * Run:  npx tsx scripts/tests/tp-plan-note-line-breaks.test.ts
 */
import assert from "node:assert/strict";
import { normalizeEditorBlocks } from "../../src/lib/soap-html-normalize";
import { appendPlanSnippetsToSoap, type PlanSnippet } from "../../src/lib/treatment-plan-fill";

assert.equal(typeof DOMParser, "undefined", "this test must run server-side (no DOMParser)");

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const chip = (runId: string, promptId: string, text: string) =>
  `<span class="macro-prompt" contenteditable="false" data-macro-run-id="${runId}" data-prompt-id="${promptId}">${text}</span>`;
const region = (label: string, text: string, runId: string) =>
  `<strong><u>${label}:</u></strong>&nbsp;${chip(runId, "treatments_performed", text)}`;
const snippet = (name: string, html: string, id: string): PlanSnippet =>
  ({ snippetId: id, macro: { id: name, buttonName: name }, answers: {}, html }) as unknown as PlanSnippet;

const ankleLabel = `${chip("r4", "left_right", "Left")} Ankle/Foot`;
const block2 = [
  snippet("Head", region("Head", "Therapeutic Massage", "r1"), "r1"),
  snippet("Cervical", region("Cervical", "ADJ (1-2), TPT w/CMT, Therapeutic Massage, Therapeutic Exercise, and EMS", "r2"), "r2"),
  snippet("Thoracic", region("Thoracic", "ADJ (1-2), TPT w/CMT, Therapeutic Massage, Therapeutic Exercise, and EMS", "r3"), "r3"),
  snippet("Ankle/Foot", region(ankleLabel, "ADJ (Extremity), Therapeutic Exercise, and EMS", "r4"), "r4"),
  snippet(
    "Exercises",
    `<u style="font-weight: bold;">Exercises:</u> ${chip("r5", "exercises_performed", "Ankle Rocker, Elastic Bands, and Foam Roller")}`,
    "r5",
  ),
];

check("each region and Exercises: gets its own <p> block (Block 2 shape)", () => {
  const { planHtml } = appendPlanSnippetsToSoap(block2);
  const blocks = planHtml.match(/<p>[\s\S]*?<\/p>/g) ?? [];
  assert.equal(blocks.length, 5);
  assert.deepEqual(
    blocks.map((b) => b.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").split(":")[0].trim()),
    ["Head", "Cervical", "Thoracic", "Left Ankle/Foot", "Exercises"],
  );
  // Nothing outside the <p> blocks, and no region glued to the next.
  assert.equal(planHtml.replace(/<p>[\s\S]*?<\/p>/g, ""), "");
  assert.doesNotMatch(planHtml, /<\/span><strong>/);
  assert.doesNotMatch(planHtml, /<\/span><u /);
});

check("output matches NoteGoat UI Fill Treatment Plan structure (07/27/2026)", () => {
  const { planHtml } = appendPlanSnippetsToSoap(block2.slice(0, 4));
  const expected =
    `<p>${region("Head", "Therapeutic Massage", "r1")}</p>` +
    `<p>${region("Cervical", "ADJ (1-2), TPT w/CMT, Therapeutic Massage, Therapeutic Exercise, and EMS", "r2")}</p>` +
    `<p>${region("Thoracic", "ADJ (1-2), TPT w/CMT, Therapeutic Massage, Therapeutic Exercise, and EMS", "r3")}</p>` +
    `<p>${region(ankleLabel, "ADJ (Extremity), Therapeutic Exercise, and EMS", "r4")}</p>`;
  assert.equal(planHtml, expected);
});

check("macro chips and run ids are preserved", () => {
  const { planHtml, planMacroRuns } = appendPlanSnippetsToSoap(block2);
  for (const id of ["r1", "r2", "r3", "r4", "r5"]) assert.ok(planHtml.includes(`data-macro-run-id="${id}"`));
  assert.equal(planMacroRuns.length, 5);
});

check("snippets already wrapped in <p> are unchanged", () => {
  const { planHtml } = appendPlanSnippetsToSoap([
    snippet("Head", "<p><strong>Head:</strong> LLLT</p>", "a"),
    snippet("Cervical", "<p><strong>Cervical:</strong> ADJ</p>", "b"),
  ]);
  assert.equal(planHtml, "<p><strong>Head:</strong> LLLT</p><p><strong>Cervical:</strong> ADJ</p>");
});

check("chained decompression regions stay on the same line", () => {
  const { planHtml } = appendPlanSnippetsToSoap([
    snippet("Cervical", region("Cervical", "ADJ", "c1"), "c1"),
    snippet("Begin Decompression", "<strong>Begin Decompression:</strong> Lumbar", "d1"),
    snippet("Decompression", "Lumbar 40 lbs", "d2"),
  ]);
  const blocks = planHtml.match(/<p>[\s\S]*?<\/p>/g) ?? [];
  assert.equal(blocks.length, 2, planHtml);
  assert.match(blocks[1], /Begin Decompression:[\s\S]*Lumbar 40 lbs/);
});

check("appending to an existing inline Plan wraps it too", () => {
  const { planHtml } = appendPlanSnippetsToSoap(
    [snippet("Thoracic", region("Thoracic", "EMS", "t1"), "t1")],
    region("Head", "LLLT", "h1"),
  );
  assert.equal(planHtml, `<p>${region("Head", "LLLT", "h1")}</p><p>${region("Thoracic", "EMS", "t1")}</p>`);
});

check("server normalizer matches browser rules for blocks, <br>, and empty edges", () => {
  assert.equal(normalizeEditorBlocks("<p>A</p><br><br><p></p><p>&nbsp;</p><p>B</p><p><br></p>"), "<p>A</p><p><br></p><p>B</p>");
  assert.equal(normalizeEditorBlocks("<p><br></p>Text after<p>x</p>tail"), "<p>Text after</p><p>x</p><p>tail</p>");
  assert.equal(normalizeEditorBlocks("<div>D</div><span>s</span> more"), "<div>D</div><p><span>s</span> more</p>");
  assert.equal(normalizeEditorBlocks("<blockquote>Q</blockquote>inline"), "<blockquote>Q</blockquote><p>inline</p>");
  assert.equal(normalizeEditorBlocks("<p>A</p>\n<p>B</p>"), "<p>A</p><p>B</p>");
  assert.equal(normalizeEditorBlocks("   "), "");
  assert.equal(normalizeEditorBlocks("<p><span data-prompt-id=\"q\"></span></p>"), "<p><span data-prompt-id=\"q\"></span></p>");
  assert.equal(
    normalizeEditorBlocks('<strong title="a>b">x</strong><p>y</p>'),
    '<p><strong title="a>b">x</strong></p><p>y</p>',
  );
});

console.log(`\n${passed} checks passed`);
