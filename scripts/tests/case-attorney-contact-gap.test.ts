/**
 * After New Patient, + Case / Add Case offers the shared Add to Contacts
 * popup when the attorney is not already in Contacts. Fictional names only.
 * Run: npx tsx scripts/tests/case-attorney-contact-gap.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attorneyContactGap, findContactByName } from "../../src/components/contact-gap-prompt";

const contacts = [
  { id: "c1", name: "Lantern Law Group", category: "Attorney" },
  { id: "c2", name: "Northstar Imaging", category: "Imaging Center" },
];

assert.equal(attorneyContactGap(contacts, "SELF", "8185550100"), null, "SELF is not a contact");
assert.equal(attorneyContactGap(contacts, "pro se"), null, "self-represented aliases skip the popup");
assert.equal(attorneyContactGap(contacts, "  "), null, "blank attorney skips the popup");
assert.equal(attorneyContactGap(contacts, "Lantern Law Group", "8185550199"), null, "known firm skips the popup");

const missing = attorneyContactGap(contacts, "  Cedar  Counsel  ", "8185550144");
assert.ok(missing, "unknown firm offers Add to Contacts");
assert.equal(missing?.name, "Cedar Counsel");
assert.equal(missing?.categoryHint, "Attorney");
assert.equal(missing?.phone, "8185550144");
assert.match(missing?.message ?? "", /isn't in your Contacts yet/);

const noPhone = attorneyContactGap(contacts, "Maple Street Law");
assert.ok(noPhone, "unknown firm still offers the popup when no phone was typed");
assert.equal(noPhone?.phone, undefined);

assert.equal(findContactByName(contacts, "Northstar Imaging", "Attorney")?.id, "c2", "name match still finds a non-attorney contact");
assert.equal(attorneyContactGap(contacts, "Northstar Imaging"), null, "an existing contact name is not offered again");

const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
const folder = readFileSync("src/components/patient-folder-live.tsx", "utf8");
const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const prompt = readFileSync("src/components/contact-gap-prompt.tsx", "utf8");

assert.match(prompt, /export function attorneyContactGap/);
assert.match(prompt, /data-testid="contact-gap-prompt"/);
assert.match(page, /ContactGapPrompt/);
assert.match(page, /attorneyContactGap\(contacts, attorneyName, attorneyPhone\)/, "Create Patient offers the popup for a new attorney");
assert.match(page, /offerAttorneyContact\(attorneyName, draft\.attorneyPhone\)/, "intake + Case offers the popup");
assert.match(page, /offerAttorneyContact\(draft\.attorney, draft\.attorneyPhone\)/, "Add Case offers the popup");
assert.doesNotMatch(page, /rememberAttorney/, "the attorney is no longer saved silently");
assert.match(folder, /attorneyContactGap\(contacts, draft\.attorney, draft\.attorneyPhone\)/, "profile Add Case offers the popup");
assert.match(folder, /<ContactGapPrompt/);
assert.match(caseFile, /onCustomBlur=\{handleAttorneyBlur\}/);
assert.match(caseFile, /setContactGap\(\{\s*name: trimmed,\s*categoryHint: "Attorney"/, "patient page + Case uses the shared popup");
assert.match(caseFile, /isn't in your Contacts yet — add them now\?/);

console.log("case-attorney-contact-gap: ok");
