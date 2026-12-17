import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Mock / source checks only. Findings v2 (Mike 12/16 4:55).
const pcf = readFileSync("src/components/patient-case-file.tsx", "utf8");
const ctl = readFileSync("src/components/referral-findings-controls.tsx", "utf8");

// 1. "+ Findings" is the last button on each referral card and uses the shared pill button.
for (const [kind, removeText] of [["xray", "Remove this X-ray referral?"], ["mri", "Remove this MRI referral?"], ["specialist", "Remove this specialist referral?"]] as const) {
  const i = pcf.indexOf(removeText);
  assert.ok(i > 0, kind + " remove button");
  const after = pcf.slice(i, pcf.indexOf("</div>", i));
  assert.match(after, new RegExp("renderAddReferralFindings\\(\"" + kind + "\""), kind + ": + Findings after Remove");
}
assert.equal((pcf.match(/renderAddReferralFindings\("(xray|mri|specialist)", entry\)/g) ?? []).length, 3, "one + Findings per card type");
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
