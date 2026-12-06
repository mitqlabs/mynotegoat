/**
 * G.O.A.T. "Suggested from MRI": an MRI that covers cervical, lumbar AND a
 * shoulder suggests codes for every region, from the Imaging panel and from an
 * uploaded multi-study PDF. (Fixtures: findings wording from a real
 * three-region MRI with no patient identifiers; the PDF pages are built the way
 * such a report extracts: one letterhead and one FINDINGS / IMPRESSION heading
 * per study.)
 *
 * Run:  npx tsx scripts/tests/dx-suggest-all-regions.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { suggestMriDiagnoses, suggestJointDiagnoses, sidesIn } from "../../src/lib/dx-suggest-joints";
import { levelsOf, suggestDiagnoses, type DxSuggestInput } from "../../src/lib/dx-suggest";
import { JOINT_RULES, EXCLUDES1, excludes1 } from "../../src/lib/dx-suggest-map";
import { docUnits } from "../../src/lib/goat-docs";
import type { GoatFile } from "../../src/lib/goat-docs";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
  } catch (err) {
    console.error(`✗ ${name}`);
    throw err;
  }
}

const asset = JSON.parse(readFileSync(new URL("../../public/icd10/icd10cm-2026.json", import.meta.url), "utf8")) as { codes: Array<[string, string]> };
const billable = new Map(asset.codes.map(([c, d]) => [c, d] as const));
const rawc = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");

const PANEL = readFileSync(new URL("./fixtures/mri-three-regions-panel.txt", import.meta.url), "utf8");
const PAGES = readFileSync(new URL("./fixtures/mri-three-regions-report-pages.txt", import.meta.url), "utf8").split("\n\f\n");
const FILE: GoatFile = { id: "f1", name: "MRI REPORT.pdf", folder: "Imaging", uploaded: "2026-05-12T00:00:00Z", status: "read", pages: PAGES };
const panelSrc = (over: Record<string, unknown> = {}) => ({ text: PANEL, source: "MRI findings (Imaging panel)", regions: ["Cervical", "Lumbar", "Shoulder"], laterality: { Shoulder: "R" }, ...over });
const base = (over: Partial<DxSuggestInput>): DxSuggestInput => ({ imaging: [], files: null, clinical: [], library: [], existing: [], ...over });
const codes = (input: DxSuggestInput) => suggestMriDiagnoses(input).list.map((s) => s.code);

const CERVICAL = ["M50.21", "M50.222", "M50.223", "M50.31", "M50.322"];
const LUMBAR = ["M51.26", "M51.369", "M48.061", "M51.27", "M51.379", "M48.07"];
const SHOULDER = ["M75.111", "M75.41", "M19.011", "M89.8X1"];

test("Imaging panel: cervical, lumbar and right shoulder all get suggestions", () => {
  const out = suggestMriDiagnoses(base({ imaging: [panelSrc()] }));
  const list = out.list.map((s) => s.code);
  for (const c of [...CERVICAL, ...LUMBAR, ...SHOULDER]) assert.ok(list.includes(c), `${c} in ${list.join(",")}`);
  const seg = (c: string) => out.list.find((s) => s.code === c)!.segment;
  assert.equal(seg("M50.222"), "Cervical");
  assert.equal(seg("M51.26"), "Lumbar");
  assert.equal(seg("M51.27"), "Lumbosacral");
  assert.equal(seg("M75.111"), "Right shoulder");
  assert.equal(seg("M89.8X1"), "Shoulder");
  // A range ("C3-C4 through C5-C6") includes the levels in between.
  assert.ok(list.includes("M50.221") && list.includes("M50.321"), "C4-C5 is inside C3-C4 through C5-C6");
  // Spine first, then the shoulder.
  assert.ok(list.indexOf("M50.21") < list.indexOf("M51.26") && list.indexOf("M51.26") < list.indexOf("M75.111"));
  // The left-shoulder "no internal derangement" style negatives never suggest anything.
  assert.ok(!list.some((c) => c === "M75.112" || c === "M75.42"));
});

test("uploaded MRI PDF with one letterhead + FINDINGS/IMPRESSION per study: every study is read", () => {
  // The repeated headings are section headings, never a letterhead.
  const units = docUnits(FILE);
  const findings = units.filter((u) => u.heading && /^FINDINGS:?$/i.test(u.text));
  assert.equal(findings.length, 3);
  assert.ok(findings.every((u) => u.section === "findings"));
  assert.ok(units.filter((u) => /^DIAGNOSTIC IMAGING NETWORK/.test(u.text)).every((u) => u.letterhead), "the real letterhead still is one");
  const out = suggestMriDiagnoses(base({ files: [FILE] }));
  const list = out.list.map((s) => s.code);
  for (const c of [...CERVICAL, "M48.02", ...LUMBAR, ...SHOULDER]) assert.ok(list.includes(c), `${c} in ${list.join(",")}`);
  assert.match(out.list.find((s) => s.code === "M51.26")!.evidence[0].source, /MRI REPORT\.pdf \(p\. 4\)/);
  assert.match(out.list.find((s) => s.code === "M75.41")!.evidence[0].source, /MRI REPORT\.pdf \(p\. 5\)/);
  // The history paragraphs are still not read as findings.
  assert.ok(!out.list.some((s) => s.evidence.some((e) => /Low back pain after|Right shoulder pain\./.test(e.text))));
});

test("Imaging panel + PDF together: one suggestion per code, evidence from both", () => {
  const out = suggestMriDiagnoses(base({ imaging: [panelSrc()], files: [FILE] }));
  const list = out.list.map((s) => s.code);
  assert.equal(new Set(list).size, list.length);
  for (const c of [...CERVICAL, ...LUMBAR, ...SHOULDER]) assert.ok(list.includes(c), c);
  const lumbar = out.list.find((s) => s.code === "M51.26")!;
  assert.ok(lumbar.evidence.some((e) => /Imaging panel/.test(e.source)) && lumbar.evidence.some((e) => /MRI REPORT\.pdf/.test(e.source)));
});

test("codes already on the patient are listed as covered, so a region never looks skipped", () => {
  const existing = "M50.10 M50.20 M54.12 M99.51 M51.16 M51.17 M54.16 M99.53 M75.111".split(" ").map((code) => ({ code }));
  const out = suggestMriDiagnoses(base({ imaging: [panelSrc()], files: [FILE], existing }));
  const list = out.list.map((s) => s.code);
  assert.ok(list.includes("M50.222"), "cervical still suggested");
  assert.ok(list.includes("M75.41") && list.includes("M19.011"), "shoulder findings not on the patient are still suggested");
  assert.ok(!list.includes("M51.26") && !list.includes("M51.27") && !list.includes("M75.111"));
  const covered = out.covered.map((c) => c.code);
  for (const c of ["M51.26", "M51.27", "M75.111"]) assert.ok(covered.includes(c), `${c} covered: ${covered.join(",")}`);
  assert.match(out.covered.find((c) => c.code === "M51.26")!.reason, /M51\.16 is already on this patient/);
  assert.match(out.covered.find((c) => c.code === "M75.111")!.reason, /Already on this patient/);
});

test("shoulder rules: full / partial / unspecified tear, negation, hedging", () => {
  const one = (text: string, laterality: Record<string, string> = { Shoulder: "R" }) =>
    suggestJointDiagnoses({ imaging: [{ text: `Shoulder:\n1. ${text}`, source: "MRI", regions: ["Shoulder"], laterality }], files: null, library: [], existing: [] }).list.map((s) => s.code);
  assert.deepEqual(one("Full-thickness tear of the supraspinatus tendon."), ["M75.121"]);
  assert.deepEqual(one("Partial-thickness articular surface tear of the supraspinatus."), ["M75.111"]);
  assert.deepEqual(one("Supraspinatus tear."), ["M75.101"]);
  assert.deepEqual(one("Supraspinatus tear.", { Shoulder: "L" }), ["M75.102"]);
  assert.deepEqual(one("No full-thickness rotator cuff tear. Mild supraspinatus tendinosis."), ["M75.81"]);
  assert.deepEqual(one("Possible small rotator cuff tear."), []);
  assert.deepEqual(one("Intact rotator cuff. No impingement."), []);
  assert.deepEqual(one("Subacromial-subdeltoid bursal fluid and impingement."), ["M75.41", "M75.51"]);
  assert.deepEqual(one("Biceps tendinitis."), ["M75.21"]);
  assert.deepEqual(one("Superior labral tear."), ["S43.431A"]);
  assert.deepEqual(one("Labral tear."), ["M24.111"]);
  assert.deepEqual(one("Calcific tendinitis of the supraspinatus."), ["M75.31"]);
  assert.deepEqual(one("Glenohumeral joint effusion."), ["M25.411"]);
  assert.deepEqual(one("Adhesive capsulitis."), ["M75.01"]);
  // A full-thickness tear never also suggests the partial or unspecified tear code.
  // Different findings in different sentences are each suggested; the same sentence never doubles up.
  assert.deepEqual(one("Full-thickness supraspinatus tear. Partial-thickness subscapularis tear."), ["M75.121", "M75.111"]);
});

test("shoulder side: heading beats a side word in a sentence; no side at all is held back, not guessed", () => {
  const run = (text: string, over: Record<string, unknown> = {}) =>
    suggestJointDiagnoses({ imaging: [{ text, source: "MRI", regions: ["Shoulder"], ...over }], files: null, library: [], existing: [] });
  assert.deepEqual(run("Right Shoulder:\n1. Impingement, similar to the left.").list.map((s) => s.code), ["M75.41"]);
  assert.deepEqual(run("Shoulder:\n1. Impingement of the left shoulder.").list.map((s) => s.code), ["M75.42"]);
  assert.deepEqual(run("Shoulder:\n1. Impingement.", { laterality: { Shoulder: "BL" } }).list.map((s) => s.code).sort(), ["M75.41", "M75.42"]);
  const none = run("Shoulder:\n1. Impingement.");
  assert.equal(none.list.length, 0);
  assert.match(none.heldBack[0].reason, /side isn't stated/);
  assert.deepEqual(sidesIn("Right shoulder"), ["R"]);
  assert.deepEqual(sidesIn("bilateral"), ["R", "L"]);
  assert.equal(sidesIn("right and left"), null);
});

test("levels: a 'through' range includes the levels in between (cervical and lumbar)", () => {
  const names = (t: string) => levelsOf(t).map((l) => l.name).sort();
  assert.deepEqual(names("C3-C4 through C5-C6"), ["C3-C4", "C4-C5", "C5-C6"]);
  assert.deepEqual(names("L2-3 to L5-S1"), ["L2-L3", "L3-L4", "L4-L5", "L5-S1"]);
  assert.deepEqual(names("C3-4 and C5-6"), ["C3-C4", "C5-C6"], "'and' is not a range");
  assert.deepEqual(names("L4-L5, L5-S1"), ["L4-L5", "L5-S1"]);
});

test("lumbar degeneration wording: 'loss of normal disc signal / height' → M51.36-/M51.37-", () => {
  const list = suggestDiagnoses(base({ imaging: [{ text: "L4-5: There is loss of normal disc height and disc signal.", source: "MRI" }] })).map((s) => s.code);
  assert.deepEqual(list, ["M51.369"]);
});

test("AUDIT: every joint code is billable in FY2026 with the exact official description; Excludes1 still real", () => {
  for (const r of JOINT_RULES) {
    assert.ok(r.why.length > 20, `${r.id} why`);
    for (const map of [r.codes, r.others]) for (const list of Object.values(map ?? {})) for (const x of list ?? []) {
      assert.ok(billable.has(rawc(x.code)), `${x.code} is not billable`);
      assert.equal(x.description, billable.get(rawc(x.code)), `${x.code} description`);
    }
    if (!r.noSide) assert.ok(r.codes.R && r.codes.L, `${r.id} has both sides`);
    for (const id of [...(r.supersededBy ?? []), ...(r.relatedRules ?? [])]) assert.ok(JOINT_RULES.some((x) => x.id === id), `${r.id} → ${id}`);
  }
  assert.ok(excludes1("M75.111", "S46.011A"));
  for (const p of EXCLUDES1) {
    assert.ok([...billable.keys()].some((c) => c.startsWith(p.a)), p.a);
    assert.ok([...billable.keys()].some((c) => c.startsWith(p.b)), p.b);
  }
  // Nothing from any run pairs an Excludes1 code with another suggestion.
  const out = suggestMriDiagnoses(base({ imaging: [panelSrc()], files: [FILE] })).list;
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) assert.equal(excludes1(out[i].code, out[j].code), null, `${out[i].code} + ${out[j].code}`);
  for (const s of out) assert.equal(s.description, billable.get(rawc(s.code)), `${s.code} description`);
});

test("custom rules (the X-ray list) never get shoulder MRI codes", () => {
  const out = suggestMriDiagnoses(base({ imaging: [panelSrc()], rules: [] }));
  assert.equal(out.list.length, 0);
});

console.log(`dx-suggest-all-regions: ${passed} tests passed`);
