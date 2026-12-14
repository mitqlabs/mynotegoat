/**
 * Patient List and Case List share matchesPatientListQuery.
 * Run: npx tsx scripts/tests/patient-list-search.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesPatientListQuery, nameSearchMatches } from "../../src/lib/patient-name-match";

const johan = "Gallardo, Johan";
const angelina = "Gallardo, Angelina";
const finds = (query: string, name: string) => matchesPatientListQuery(query, [name]);

for (const query of ["gallardo j", "johan g", "j gallardo", "gallardo, johan", "johan gallardo", "GALLARDO, JOHAN"]) {
  assert.equal(finds(query, johan), true, `${query} finds Johan`);
  assert.equal(finds(query, angelina), false, `${query} does not find Angelina`);
}
assert.equal(finds("gallardo", johan), true);
assert.equal(finds("gallardo", angelina), true, "last name alone still finds both");
assert.equal(finds("gallardo a", angelina), true, "last letter still being typed");

// Every query word must appear; punctuation and order do not matter.
assert.equal(nameSearchMatches("Sample, Armen", "armen "), true);
assert.equal(matchesPatientListQuery("armen sam", ["Sample, Armen"]), true);
assert.equal(matchesPatientListQuery("armen sam", ["Sample, Armenuhi"]), true, "armen and sam both appear in Armenuhi Sample");
assert.equal(finds("j ", johan), true, "j appears in Johan");

// Fields the lists already searched stay searchable.
assert.equal(
  matchesPatientListQuery("555-0199", ["Gallardo, Johan", "11/02/1988", "(323) 555-0199"]),
  true,
  "phone",
);
assert.equal(
  matchesPatientListQuery("11/02/1988", ["Gallardo, Johan", "11/02/1988", "(323) 555-0199"]),
  true,
  "dob",
);
assert.equal(matchesPatientListQuery("#1031", ["Gallardo, Johan", "Benson Legal Group", "#1031"]), true, "case number");
assert.equal(matchesPatientListQuery("benson", ["Gallardo, Johan", "Benson Legal Group"]), true, "attorney");
assert.equal(matchesPatientListQuery("   ", [johan]), true, "blank query matches");
assert.equal(matchesPatientListQuery("nobody", [johan]), false);

const folderList = readFileSync("src/components/patient-folder-views.tsx", "utf8");
const patientsPage = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
const schedule = readFileSync("src/app/(portal)/appointments/page.tsx", "utf8");
assert.match(folderList, /matchesPatientListQuery\(query, \[row\.name, row\.dob, row\.phone\]\)/);
assert.match(folderList, /matchesPatientListQuery\(query, \[row\.name, row\.attorney, row\.caseNumber, row\.phone, row\.address\]\)/);
assert.match(patientsPage, /matchesPatientListQuery\(searchDraft, \[patient\.fullName, patient\.attorney\]\)/);
assert.match(schedule, /matchesPatientListQuery\(schedulePatientSearch, \[(?:appointment\.patientName|livePatientName\(appointment\.patientId, appointment\.patientName, patients\))\]\)/);
assert.match(schedule, /matchesPatientListQuery\(patientSearchDraft, \[patient\.fullName\]\)/);
assert.match(readFileSync("src/components/new-appointment-modal.tsx", "utf8"), /matchesPatientListQuery\(patientSearchDraft, \[patient\.fullName\]\)/);
assert.match(readFileSync("src/components/new-patient-case-popup.tsx", "utf8"), /matchesPatientListQuery\(q, \[person\.name\]\)/);
assert.match(readFileSync("src/components/patient-case-file.tsx", "utf8"), /matchesPatientListQuery\(relatedCaseDraft,/);
assert.doesNotMatch(folderList, /toLowerCase\(\)\.includes\(q\)/);

console.log("patient-list-search ok");

// "martirosyan art": "art" is inside "Martirosyan" but does not start a name word,
// so only Artur matches. Each typed word must start a DIFFERENT name word.
{
  const family = ["Martirosyan, Tatevik", "Martirosyan, Khatun", "Martirosyan, Mihran", "Martirosyan, Lili", "Martirosyan, Artur"];
  const hits = (query: string) => family.filter((name) => matchesPatientListQuery(query, [name]));
  assert.deepEqual(hits("martirosyan art"), ["Martirosyan, Artur"]);
  assert.deepEqual(hits("art martirosyan"), ["Martirosyan, Artur"], "order does not matter");
  assert.deepEqual(hits("Martirosyan, Art"), ["Martirosyan, Artur"], "comma between words");
  assert.deepEqual(hits("MARTIROSYAN AR"), ["Martirosyan, Artur"], "case does not matter");
  assert.deepEqual(hits("martirosyan"), family, "last name alone still finds the whole family");
  assert.deepEqual(hits("art"), ["Martirosyan, Artur"], "a single word matches the start of any name word");
  assert.deepEqual(hits("irosyan"), [], "middle of a name word is not a match");
  assert.deepEqual(hits("martirosyan martirosyan"), [], "the same name word cannot satisfy two typed words");
  assert.deepEqual(hits("tatevik"), ["Martirosyan, Tatevik"]);
}
// Middle names and hyphenated names are separate name words.
assert.equal(matchesPatientListQuery("ann smith", ["Smith-Jones, Mary Ann"]), true);
assert.equal(matchesPatientListQuery("jones mary", ["Smith-Jones, Mary Ann"]), true);
// Phone, DOB and case number keep matching inside the digits / without punctuation.
assert.equal(matchesPatientListQuery("2965447", ["Gevorgyan, Aram", "747-296-5447"]), true, "phone digits inside");
assert.equal(matchesPatientListQuery("7472965447", ["Gevorgyan, Aram", "747-296-5447"]), true, "full phone digits");
assert.equal(matchesPatientListQuery("ts020326", ["Tyler Smith", "TS-020326-3"]), true, "case number without hyphens");
assert.equal(matchesPatientListQuery("martirosyan 10/11/2023", ["Martirosyan, Artur", "2023-10-11", "10/11/2023"]), true, "name + DOI");

for (const f of [
  "src/components/encounter-workspace.tsx",
  "src/app/(portal)/billing/page.tsx",
  "src/lib/goat-slash-flow.ts",
  "src/lib/reminder-automation.ts",
]) {
  const src = readFileSync(f, "utf8");
  assert.match(src, /matchesPatientListQuery\(/, `${f} uses the shared patient matcher`);
}

console.log("patient-list-search martirosyan ok");
