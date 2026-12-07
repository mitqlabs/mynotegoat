/**
 * Case card grid on the patient page (Mike: "aligned not this weird ass criss cross").
 * Top: two equal columns — Case # | Attorney, Attorney Phone | Attorney Email,
 *      Initial Exam | Date of Injury.
 * Lower: three equal columns — Lien | Prior Care | Review, then Case Status |
 *      Attorney Update (the one shared Send Update button).
 * Run: npx tsx scripts/tests/case-card-grid.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const topStart = caseFile.indexOf('<div className="grid items-start gap-3 border-b border-[var(--line-soft)] p-4 @min-[21rem]:grid-cols-2');
const lowerStart = caseFile.lastIndexOf('<div', caseFile.indexOf('data-testid="case-card-lower-grid"'));
assert.ok(topStart > -1 && lowerStart > topStart);
const top = caseFile.slice(topStart, lowerStart);
const lower = caseFile.slice(lowerStart, caseFile.indexOf("</section>", lowerStart));

const order = (src: string, needles: string[]) => {
  let at = -1;
  for (const n of needles) {
    const i = src.indexOf(n, at + 1);
    assert.ok(i > at, `expected ${n} after the previous field`);
    at = i;
  }
};

order(top, [">Case #<", ">Attorney<", ">Attorney Phone<", ">Attorney Email<", ">Initial Exam<", 'data-testid="doi-field"']);
assert.ok(!top.includes('data-testid="case-attorney-update"'), "Attorney Update moved out of the top section");
assert.ok(top.includes(">Date of Injury<"), "Date of Injury is Title Case");
assert.ok(top.includes(">+ Add Date of Injury<"), "+ Add Date of Injury is Title Case");

order(lower, [">{lienLabel}<", ">Prior Care<", ">Review<", ">Case Status<", 'data-testid="case-attorney-update"']);
assert.ok(lower.includes("@min-[30rem]:grid-cols-3"), "lower part is a 3-column grid when the card is wide enough");
assert.ok(lower.includes("@min-[30rem]:col-span-2"), "Attorney Update spans the last two columns");
assert.equal((caseFile.match(/<AttorneyUpdateButton/g) ?? []).length, 1, "one shared Send Update button on the case");

console.log("case-card-grid: ok");
