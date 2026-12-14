/**
 * Shared search matching used by every search box.
 * Run: npx tsx scripts/tests/search-match.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesSearchQuery } from "../../src/lib/search-match";
import { matchesPatientListQuery } from "../../src/lib/patient-name-match";

const folder = "113026GEAR Gevorgyan, Aram";

for (const query of ["gevorgyan aram", "aram gevorgyan", "Gevorgyan, Aram", "gevorgyan, aram", "GEVORGYAN ARAM"]) {
  assert.equal(matchesSearchQuery(query, [folder]), true, `${query} finds ${folder}`);
  assert.equal(matchesPatientListQuery(query, [folder]), true, `alias ${query}`);
}
assert.equal(matchesSearchQuery("gevorgyan", [folder]), true);
assert.equal(matchesSearchQuery("nobody", [folder]), false);
assert.equal(matchesSearchQuery("   ", [folder]), true, "blank query matches");

assert.equal(
  matchesSearchQuery("7472965447", ["Gevorgyan, Aram", "747-296-5447"]),
  true,
  "digits find a hyphenated phone",
);
assert.equal(
  matchesSearchQuery("747-296-5447", ["Gevorgyan, Aram", "7472965447"]),
  true,
  "hyphenated query finds plain digits",
);
assert.equal(matchesSearchQuery("(747) 296-5447", ["747.296.5447"]), true, "mixed phone formatting");

assert.equal(matchesSearchQuery("11/02/1988", ["Gallardo, Johan", "11/02/1988"]), true, "date with slashes");
assert.equal(matchesSearchQuery("#1031", ["Gallardo, Johan", "#1031"]), true, "case number punctuation");

const sources: Array<[string, RegExp]> = [
  ["src/app/(portal)/my-files/page.tsx", /matchesSearchQuery\(searchQuery, \[f\.name\]\)/],
  ["src/app/(portal)/contacts/page.tsx", /matchesSearchQuery\(contactSearch,/],
  ["src/components/encounter-workspace.tsx", /matchesPatientListQuery\(encounterSearch,/],
  ["src/app/(portal)/billing/page.tsx", /matchesPatientListQuery\(patientSearch,/],
  ["src/app/(portal)/appointments/page.tsx", /matchesSearchQuery\(newPtDraft\.attorney, \[c\.name\]\)/],
  ["src/components/messages-workspace.tsx", /matchesSearchQuery\(/],
  ["src/app/(portal)/marketing/page.tsx", /matchesSearchQuery\(/],
  ["src/components/activity-log-panel.tsx", /matchesSearchQuery\(/],
  ["src/app/(portal)/handbook/page.tsx", /matchesSearchQuery\(/],
  ["src/lib/goat-slash-flow.ts", /matchesPatientListQuery\(query, \[p\.fullName, p\.caseNumber, p\.phone\]\)/],
  ["src/app/(portal)/patients/page.tsx", /matchesPatientListQuery\(searchDraft,/],
  ["src/components/patient-folder-views.tsx", /matchesPatientListQuery\(/],
];
for (const [path, pattern] of sources) {
  assert.match(readFileSync(path, "utf8"), pattern, path);
}

console.log("search-match ok");
