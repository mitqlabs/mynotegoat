import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Mock / source checks only. Findings v2 (Mike 12/16 4:55).
const pcf = readFileSync("src/components/patient-case-file.tsx", "utf8");
const ctl = readFileSync("src/components/referral-findings-controls.tsx", "utf8");

// 1. "+ Findings" is the last button on each referral card and uses the shared pill button.
for (const [kind, removeText] of [["xray", "Remove this X-ray referral?"], ["mri", "Remove this MRI referral?"]] as const) {
  const i = pcf.indexOf(removeText);
  assert.ok(i > 0, kind + " remove button");
  const after = pcf.slice(i, pcf.indexOf("</div>", i));
  assert.match(after, new RegExp("renderAddReferralFindings\\(\"" + kind + "\""), kind + ": + Findings after Remove");
}
assert.equal((pcf.match(/renderAddReferralFindings\("(xray|mri)", entry\)/g) ?? []).length, 2, "one + Findings per X-Ray / MRI card type");
// Mike 12/17: take findings off Specialist cards (only recommendations matter). Data is kept.
assert.doesNotMatch(pcf, /render(Add|Edit)?ReferralFindings\("specialist"/, "no + Findings / Edit Findings / findings text on Specialist cards");
assert.match(ctl, /asButton\s*\?\s*"btn btn-secondary btn-sm/, "pill style reuses shared btn classes");
assert.match(pcf, /<AddFindingsLink\s+asButton\s+onClick=\{\(event\) => openReferralFindingsEditor/, "card + Findings uses the pill");

// 2. Referral Edit form has no Findings box; prior / outside editor keeps it.
assert.match(pcf, /\{editingImagingReferral\.isPrior && \(<>\s*<label className="grid gap-1 min-w-0">\s*<div className="flex flex-wrap items-center justify-between gap-2">\s*<span className="text-sm font-semibold text-\[var\(--text-muted\)\]">Findings<\/span>/, "Findings box only for prior / outside");

// 3. Section-level + Findings saves a Prior / outside study (isPrior), excluded from referral stats.
assert.match(pcf, /testId="section-xray-add-findings"/);
assert.match(pcf, /testId="section-mri-add-findings"/);
assert.equal((pcf.match(/onClick=\{\(event\) => openPriorImagingEditor\("(xray|mri)", event\)\}/g) ?? []).length, 2, "section buttons reuse the prior / outside editor");
assert.match(pcf, /data-testid="prior-mri-type"/, "Type MRI / CT on outside MRI studies");
const dash = readFileSync("src/app/(portal)/dashboard/page.tsx", "utf8");
assert.equal((dash.match(/if \(ref\.isPrior === true\) continue;/g) ?? []).length, 2, "dashboard skips outside studies");
console.log("PASS findings-v2 (mock data)");

// 4. No "Remove Findings" button anywhere (Mike 12/17: accidental clicks). Only Edit Findings stays.
assert.doesNotMatch(ctl, /Remove Findings/, "shared findings line has no Remove Findings button");
assert.doesNotMatch(pcf, /Remove Findings|removeReferralFindings|onRemove=/, "case page has no Remove Findings handler");
assert.doesNotMatch(ctl, /onRemove/, "onRemove prop removed");
const line = ctl.slice(ctl.indexOf("export function ReferralFindingsLine"), ctl.indexOf("export function EditFindingsButton"));
assert.equal((line.match(/<button/g) ?? []).length, 0, "saved findings line is text only");
// Mike 12/17: Edit Findings sits inline right after Remove (same spot as + Findings).
assert.match(ctl, /export function EditFindingsButton[\s\S]*Edit Findings/, "Edit Findings stays");
for (const kind of ["xray", "mri"]) {
  const add = pcf.indexOf(`renderAddReferralFindings("${kind}", entry)}`);
  const edit = pcf.indexOf(`renderEditReferralFindings("${kind}", entry)}`);
  assert.ok(add > 0 && edit > add && edit - add < 120, kind + ": Edit Findings right after Remove / + Findings");
}
assert.equal((pcf.match(/renderEditReferralFindings\("(xray|mri)", entry\)/g) ?? []).length, 2, "one Edit Findings per X-Ray / MRI card type");

// 5. Clearing findings via Edit Findings: Save Findings is not blocked for empty text,
//    the editor opens prefilled with the saved findings, and saving writes the trimmed text
//    (empty -> "" clears it, and the card goes back to showing + Findings).
const editor = pcf.slice(pcf.indexOf('data-testid="referral-findings-editor"'));
const editorForm = editor.slice(0, editor.indexOf("</form>"));
assert.match(editorForm, /onSubmit=\{\(e\) => \{\s*e\.preventDefault\(\);\s*saveReferralFindingsEditor\(\);/, "editor submits to save");
assert.match(editorForm, /<button className="btn btn-primary btn-sm" type="submit">\s*Save Findings/, "Save Findings enabled even when empty");
assert.doesNotMatch(editorForm, /disabled/, "no disabled Save");
assert.match(pcf, /text: entry\.findings \?\? ""/, "editor opens with existing findings");
assert.match(pcf, /const saveReferralFindingsEditor = \(\) => \{\s*if \(!referralFindingsEditor\) return;\s*writeReferralFindings\(referralFindingsEditor\.kind, referralFindingsEditor\.id, referralFindingsEditor\.text\);/);
const write = pcf.slice(pcf.indexOf("const writeReferralFindings"), pcf.indexOf("const saveReferralFindingsEditor"));
assert.match(write, /const findings = text\.trim\(\);/, "whitespace-only counts as cleared");
assert.equal((write.match(/entry\.id === id \? \{ \.\.\.entry, findings \}/g) ?? []).length, 2, "specialist + imaging write findings (incl. empty)");
assert.match(pcf, /entry\.findings\?\.trim\(\) \? \(\s*<ReferralFindingsLine/, "cleared findings hide the findings line");
assert.match(pcf, /entry\.findings\?\.trim\(\) \? null : \(/, "cleared findings bring back + Findings");
console.log("PASS findings-v2: no Remove Findings; clear via Edit Findings");
