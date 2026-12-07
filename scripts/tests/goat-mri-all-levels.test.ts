/**
 * "mri results": every region and every level in full — from the report (across page breaks)
 * and the MRI Section the office filled in. Never cut off mid-sentence, never only 5 items.
 * Run: npx tsx scripts/tests/goat-mri-all-levels.test.ts
 */
import assert from "node:assert/strict";
import { extractFileFacts, withoutPageChrome } from "../../src/lib/goat-facts";
import { imagingFactsAnswer } from "../../src/lib/goat-facts-answer";
import { regionLevelFindings } from "../../src/lib/imaging-levels";
import type { GoatFile } from "../../src/lib/goat-docs";
import type { GoatContext } from "../../src/lib/goat";

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log(`ok - ${name}`); };
const file = (id: string, name: string, pages: string[], status = "read") => ({ id, name, pages, status, uploaded: "2026-06-08T00:00:00Z" }) as unknown as GoatFile;

const HEAD = `MOCKVIEW IMAGING NETWORK\nPatient: SAMPLE, PAT DOB: 01/01/1980\nAccession #: 0000-TEST`;
const lv = (l: string, mm: string, tail = "There is no significant neural foraminal narrowing. There is no significant facet disease.") =>
  `${l}: There is loss of normal disc signal with relative preservation of the disc height. There is a ${mm} mm broad-based disc herniation, resulting in mild central canal stenosis. ${tail}`;
// Combined Cervical + Lumbar report; the impression runs over two page breaks, one of them mid-sentence.
const PAGE1 = `${HEAD}
MRI CERVICAL AND LUMBAR SPINE WITHOUT CONTRAST
Exam Date: 05/30/2026
IMPRESSION:
Cervical:
1. There is loss of normal lordotic curvature of the cervical spine. In the setting of acute trauma, soft tissue/ligamentous injury must be excluded.`;
const PAGE2 = `${HEAD}
2. ${lv("C2-3", "2.5")}
3. ${lv("C3-4", "2.5")}
4. ${lv("C4-5", "2.5")}
5. ${lv("C5-6", "3")}
6. ${lv("C6-7", "2")}
7. C7-T1: There is loss of normal disc signal with relative preservation of the disc height. There is no disc herniation, central canal stenosis or neural foraminal narrowing.
Lumbar:
1. There is loss of normal lordotic curvature of the lumbar spine. In the setting of acute trauma, soft tissue/ligamentous injury must be excluded.
2. ${lv("L2-3", "2.5")}
3. ${lv("L3-4", "3")}
4. L4-5: There is loss of normal disc height and disc signal. There is a 5 mm broad-based disc herniation, resulting in moderate central canal stenosis. There is extension of the disc into the neuroforamina bilaterally resulting in moderate bilateral`;
const PAGE3 = `${HEAD}
neuroforaminal stenosis. There is no significant facet disease.
5. L5-S1: There is loss of normal disc height and disc signal. There is a 4 mm broad-based disc osteophyte complex, resulting in moderate central canal stenosis. The L5 nerve roots are impinged bilaterally.
Electronically signed by: Mock Radiologist, MD`;

const SECTION = `Cervical:
1. There is loss of normal lordotic curvature of the cervical spine. In the setting of acute trauma, soft tissue/ligamentous injury must be excluded.
2. ${lv("C2-3", "2.5")}
3. ${lv("C3-4", "2.5")}
4. ${lv("C4-5", "2.5")}
5. ${lv("C5-6", "3")}
6. ${lv("C6-7", "2")}
7. C7-T1: There is loss of normal disc signal with relative preservation of the disc height. There is no disc herniation, central canal stenosis or neural foraminal narrowing. There is no significant facet disease.

Lumbar:
1. There is loss of normal lordotic curvature of the lumbar spine. In the setting of acute trauma, soft tissue/ligamentous injury must be excluded.
2. ${lv("L2-3", "2.5")}`;

const report = () => file("r", "SAMPLE MRI REPORT.pdf", [PAGE1, PAGE2, PAGE3]);
const ctx = (imaging: unknown[], files: GoatFile[] = []) => ({ patientName: "Sample, Pat", imaging, files }) as unknown as GoatContext;
const box = (findings: string, regions = ["Cervical", "Lumbar", "Shoulder"]) => ({ modality: "MRI", center: "Mockview", regions, doneDate: "05/30/2026", scheduledDate: "", findings, refused: false });
const C = ["C2-3", "C3-4", "C4-5", "C5-6", "C6-7", "C7-T1"];
const L = ["L2-3", "L3-4", "L4-5", "L5-S1"];

test("page letterhead is dropped, so a section keeps going onto the next page", () => {
  const t = withoutPageChrome([PAGE1, PAGE2, PAGE3].join("\n"));
  assert.ok(!/MOCKVIEW IMAGING NETWORK/.test(t));
  assert.ok(!/Accession/.test(t));
  assert.match(t, /IMPRESSION:/);
  assert.match(t, /MRI CERVICAL AND LUMBAR SPINE/);
});

test("the report's impression keeps every cervical and lumbar level, and the split sentence is joined", () => {
  const f = extractFileFacts(report());
  const all = f.impressions.join("\n");
  for (const l of [...C, ...L]) assert.match(all, new RegExp(`\\b${l}:`), `${l} missing:\n${all}`);
  assert.match(all, /moderate bilateral neuroforaminal stenosis\. There is no significant facet disease\./);
});

test("'mri results' shows every level, grouped by region, in full", () => {
  const f = report();
  const ans = imagingFactsAnswer(ctx([box("")], [f]), "mri results", [extractFileFacts(f)])!;
  assert.ok(ans.groups?.length === 1, JSON.stringify(ans, null, 1));
  const blocks = ans.groups![0].blocks;
  assert.deepEqual(blocks.map((b) => b.heading), ["Cervical", "Lumbar"]);
  const cerv = blocks[0].items, lumb = blocks[1].items;
  assert.match(cerv[0], /lordotic curvature of the cervical spine/);
  assert.deepEqual(cerv.slice(1).map((i) => i.split(":")[0]), C);
  assert.match(lumb[0], /lordotic curvature of the lumbar spine/);
  assert.deepEqual(lumb.slice(1).map((i) => i.split(":")[0]), L);
  const l45 = lumb.find((i) => i.startsWith("L4-5"))!;
  assert.match(l45, /moderate bilateral neuroforaminal stenosis\. There is no significant facet disease\.$/);
  assert.match(ans.lines[0], /Cervical, Lumbar MRI was done on 05\/30\/2026/);
  assert.match(ans.lines.join(" "), /No Shoulder findings in the report or the MRI Section\./);
});

test("same report laid out one region per page (each page restarts IMPRESSION:) — nothing lost", () => {
  const p2 = PAGE2.replace(/\nLumbar:[\s\S]*$/, "");
  const p3 = `${HEAD}\nIMPRESSION:\n${PAGE2.slice(PAGE2.indexOf("Lumbar:"))}`;
  const f = file("v", "SAMPLE MRI REPORT.pdf", [PAGE1, p2, p3, PAGE3]);
  const ans = imagingFactsAnswer(ctx([box("")], [f]), "mri results", [extractFileFacts(f)])!;
  const [cerv, lumb] = ans.groups![0].blocks.map((b) => b.items);
  assert.deepEqual(cerv.slice(1).map((i) => i.split(":")[0]), C);
  assert.deepEqual(lumb.slice(1).map((i) => i.split(":")[0]), L);
  assert.match(lumb.find((i) => i.startsWith("L4-5"))!, /facet disease\.$/);
});

test("the filled-in MRI Section is used too (report text missing levels → Section fills them)", () => {
  // A report whose text lost the cervical levels: the Section has them.
  const partial = file("p", "SAMPLE MRI REPORT.pdf", [`MRI CERVICAL AND LUMBAR SPINE\nExam Date: 05/30/2026\nIMPRESSION:\nCervical:\n1. There is loss of normal lordotic curvature of the cervical spine.\nLumbar:\n1. ${lv("L2-3", "2.5")}\n`]);
  const ans = imagingFactsAnswer(ctx([box(SECTION)], [partial]), "mri results", [extractFileFacts(partial)])!;
  const cerv = ans.groups![0].blocks.find((b) => b.heading === "Cervical")!.items;
  assert.deepEqual(cerv.slice(1).map((i) => i.split(":")[0]), C);
  // The more complete wording wins (Section's lordosis line has the trauma sentence).
  assert.match(cerv[0], /must be excluded\.$/);
  assert.equal(cerv.filter((i) => /lordotic/.test(i)).length, 1);
  assert.match(ans.groups![0].lead, /\+ MRI Section/);
  assert.match(ans.source, /\+ MRI Section/);
});

test("Section only (no report file): every level in full", () => {
  const ans = imagingFactsAnswer(ctx([box(SECTION)]), "mri results", [])!;
  const blocks = ans.groups![0].blocks;
  assert.deepEqual(blocks.map((b) => b.heading), ["Cervical", "Lumbar"]);
  assert.match(blocks[0].items.find((i) => i.startsWith("C7-T1"))!, /There is no significant facet disease\.$/);
});

test("an unread MRI file is called out; unread non-MRI scans are not", () => {
  const f = report();
  const scan = file("s", "SAMPLE_MRI_SHOULDER.pdf", [], "needsOcr");
  (scan as unknown as { pages: null }).pages = null;
  const id = file("i", "SAMPLE_ID.pdf", [], "needsOcr");
  const ans = imagingFactsAnswer(ctx([box("")], [f, scan, id]), "mri results", [extractFileFacts(f)])!;
  const text = ans.lines.join(" ");
  assert.match(text, /1 MRI file isn't read yet \(SAMPLE_MRI_SHOULDER\.pdf\)/);
  assert.ok(!/SAMPLE_ID/.test(text));
});

test("region headings: sides and joints", () => {
  const r = regionLevelFindings(["Left Shoulder:\n1. Rotator Cuff: There is a partial thickness tear.\nLUMBAR SPINE:\nL4-5: 3 mm bulge."]);
  assert.deepEqual(r.map((x) => x.region), ["Lumbar", "Left Shoulder"]);
  assert.deepEqual(r[1].items, ["Rotator Cuff: There is a partial thickness tear."]);
});

test("numbered items run together on one line are split ('… no significant 4. C4-5: …')", () => {
  const r = regionLevelFindings(["Cervical:\n3. C3-4: Mild stenosis. There is no significant 4. C4-5: Moderate stenosis."]);
  assert.deepEqual(r[0].items.map((i) => i.split(":")[0]), ["C3-4", "C4-5"]);
});

console.log(`\n${n} passed`);
