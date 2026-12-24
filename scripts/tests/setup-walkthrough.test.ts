/**
 * Setup Walkthrough (new offices) + sign-up names / Pending Approval wording.
 * Run:  npx tsx scripts/tests/setup-walkthrough.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SKIP_NOTE,
  WALKTHROUGH_SECTIONS,
  answeredCount,
  emptyProgress,
  itemHref,
  nextPosition,
  normalizeProgress,
  previousPosition,
  shouldAutoOpen,
  showResumeCard,
} from "../../src/lib/setup-walkthrough";
import { cleanSignupName, pendingCopy, signupProfileFromMetadata, APPROVAL_EMAIL_EXISTS } from "../../src/lib/signup-profile";
import { settingsTabForSection } from "../../src/lib/settings-search";

let failed = 0;
const test = (name: string, fn: () => void) => {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL - ${name}`);
    console.error(err);
  }
};

test("sections: Office Info always, then a Yes/No question for each major area", () => {
  const ids = WALKTHROUGH_SECTIONS.map((s) => s.id);
  assert.equal(ids[0], "office");
  assert.equal(WALKTHROUGH_SECTIONS[0].question, null);
  for (const id of ["scheduling", "soap", "billing", "texts", "letters", "contacts", "team", "marketing"]) {
    const s = WALKTHROUGH_SECTIONS.find((x) => x.id === id);
    assert.ok(s, id);
    assert.ok(s!.question && s!.question.endsWith("?"), `${id} asks a question`);
    assert.ok(s!.items.length > 0);
  }
  assert.equal(SKIP_NOTE, "You can set this up later in Settings.");
});

test("Mike's new-office spec: questions, Forms after Macros, SALT explained with examples", () => {
  const q = (id: string) => WALKTHROUGH_SECTIONS.find((s) => s.id === id)!.question;
  assert.equal(q("team"), "Do you wish to add team members?");
  assert.equal(q("soap"), "Will you be using macros for notes?");
  assert.equal(q("packages"), "Do you want to set up Packages?");
  const ids = WALKTHROUGH_SECTIONS.map((s) => s.id);
  assert.ok(ids.indexOf("soap") < ids.indexOf("letters"), "forms come after macros");
  const items = WALKTHROUGH_SECTIONS.flatMap((s) => s.items);
  const forms = items.find((i) => i.id === "forms")!;
  assert.match(forms.what, /after your macros/i);
  for (const id of ["salt-defaults", "next-objective", "soap-macros"]) assert.ok(items.find((i) => i.id === id)?.example, id);
  for (const id of ["themes", "sidebar", "treatment-plan", "fixed-templates", "diagnostics", "backup", "recovery", "features"]) assert.ok(items.find((i) => i.id === id), id);
  assert.ok(!items.some((i) => i.section === "security"), "Security Baseline is not part of setup");
});

test("every item explains what and why, and links to a real Settings section", () => {
  for (const s of WALKTHROUGH_SECTIONS) {
    for (const item of s.items) {
      assert.ok(item.what.length > 20 && item.why.length > 20, item.id);
      const href = itemHref(item);
      const m = href.match(/section=([A-Za-z]+)/);
      if (m) assert.ok(settingsTabForSection(m[1]), `${item.id}: ${m[1]}`);
      else assert.ok(href.startsWith("/"), href);
    }
  }
});

test("wording: G.O.A.T. never GOAT, no 'add at least one'", () => {
  const src = readFileSync("src/lib/setup-walkthrough.ts", "utf8") + readFileSync("src/components/setup-walkthrough.tsx", "utf8");
  assert.doesNotMatch(src, /\bGOAT\b/);
  assert.doesNotMatch(src, /at least one/i);
  assert.doesNotMatch(src, /bg-white|bg-amber|bg-yellow|#fef9e7|bg-blue-50|cream/);
  assert.doesNotMatch(src, /Skip<\/button>/);
});

test("Yes walks every item; No jumps to the next section", () => {
  const scheduling = WALKTHROUGH_SECTIONS.find((s) => s.id === "scheduling")!;
  let pos = nextPosition({ sectionId: "scheduling", step: -1, answers: { scheduling: "yes" } });
  assert.deepEqual(pos, { sectionId: "scheduling", step: 0 });
  for (let i = 0; i < scheduling.items.length - 1; i++) {
    pos = nextPosition({ sectionId: "scheduling", step: i, answers: { scheduling: "yes" } });
    assert.deepEqual(pos, { sectionId: "scheduling", step: i + 1 });
  }
  const after = WALKTHROUGH_SECTIONS[WALKTHROUGH_SECTIONS.indexOf(scheduling) + 1];
  assert.deepEqual(nextPosition({ sectionId: "scheduling", step: scheduling.items.length - 1, answers: { scheduling: "yes" } }), { sectionId: after.id, step: -1 });
  assert.deepEqual(nextPosition({ sectionId: "scheduling", step: -1, answers: { scheduling: "no" } }), { sectionId: after.id, step: -1 });
  assert.deepEqual(nextPosition({ sectionId: "letters", step: -1, answers: { letters: "no" } }), { sectionId: "account", step: 0 });
  const last = WALKTHROUGH_SECTIONS[WALKTHROUGH_SECTIONS.length - 1];
  assert.equal(last.question, null);
  assert.equal(nextPosition({ sectionId: last.id, step: last.items.length - 1, answers: {} }), "done");
  assert.equal(previousPosition({ sectionId: "office", step: 0, answers: {} }), null);
  assert.deepEqual(previousPosition({ sectionId: after.id, step: -1, answers: { scheduling: "no" } }), { sectionId: "scheduling", step: -1 });
});

test("progress survives junk and counts answers", () => {
  assert.deepEqual(normalizeProgress("not json"), emptyProgress());
  assert.deepEqual(normalizeProgress(null), emptyProgress());
  const p = normalizeProgress({ ...emptyProgress(), started: true, sectionId: "billing", step: -1, answers: { scheduling: "yes", soap: "no", bogus: "maybe" } });
  assert.equal(p.answers.bogus, undefined);
  assert.equal(answeredCount(p), 4); // office + treatment passed, scheduling + soap answered
});

test("auto-open: owner of a new office only; never team members or the Demo Office", () => {
  const base = { isTeamMember: false, isDemo: false, blankOffice: true, cloudSaysEmpty: false, progress: emptyProgress() };
  assert.equal(shouldAutoOpen(base), true);
  assert.equal(shouldAutoOpen({ ...base, isTeamMember: true }), false);
  assert.equal(shouldAutoOpen({ ...base, isDemo: true }), false);
  assert.equal(shouldAutoOpen({ ...base, blankOffice: false }), false, "existing office");
  assert.equal(shouldAutoOpen({ ...base, progress: { ...emptyProgress(), laterAt: "2026-12-10T00:00:00Z" } }), false);
  assert.equal(shouldAutoOpen({ ...base, progress: { ...emptyProgress(), finishedAt: "2026-12-10T00:00:00Z" } }), false);
  assert.equal(showResumeCard({ ...base }), true);
  assert.equal(showResumeCard({ ...base, blankOffice: false }), false, "existing office sees no card");
  assert.equal(showResumeCard({ ...base, isTeamMember: true }), false);
});

test("progress is saved to the cloud (workspace_kv), not only this browser", () => {
  const hook = readFileSync("src/hooks/use-setup-walkthrough.ts", "utf8");
  assert.match(hook, /dualWriteKv\(SETUP_WALKTHROUGH_KEY/);
  assert.match(readFileSync("src/lib/cloud-key-registry.ts", "utf8"), /"casemate\.setup-walkthrough\.v1": "workspace"/);
  const layout = readFileSync("src/app/(portal)/layout.tsx", "utf8");
  assert.match(layout, /!membership\?\.isMember && <SetupWalkthrough/);
  assert.doesNotMatch(layout, /OnboardingModal/);
});

test("sign-up names are cleaned; Pending page only promises an email if one exists", () => {
  assert.equal(cleanSignupName("  Jane \n  Doe "), "Jane Doe");
  assert.equal(cleanSignupName(42), "");
  assert.equal(cleanSignupName("x".repeat(200)).length, 80);
  assert.deepEqual(signupProfileFromMetadata({ full_name: "Jane Doe", practice_name: "Sunset Chiro" }), { fullName: "Jane Doe", practiceName: "Sunset Chiro" });
  assert.deepEqual(signupProfileFromMetadata(null), { fullName: "", practiceName: "" });
  assert.equal(APPROVAL_EMAIL_EXISTS, false);
  assert.doesNotMatch(pendingCopy("pending").body, /email you/i);
  assert.match(pendingCopy("pending", true).body, /We'll email you once/);
  assert.equal(pendingCopy("pending").heading, "Pending Approval");
  assert.equal(pendingCopy("rejected").heading, "Account Not Approved");
  assert.equal(pendingCopy("suspended").heading, "Account Suspended");
  const signup = readFileSync("src/app/auth/signup/page.tsx", "utf8");
  assert.match(signup, /Full Name/);
  assert.match(signup, /Practice Name/);
  assert.match(signup, /full_name/);
  assert.match(signup, /practice_name/);
});

test("team member password minimum is 8", () => {
  assert.match(readFileSync("src/app/api/team/create-member/route.ts", "utf8"), /length < 8/);
  assert.match(readFileSync("src/components/team-settings-section.tsx", "utf8"), /min\. 8 characters/);
});

test("admin names API is admin-only", () => {
  const api = readFileSync("src/app/api/admin/account-names/route.ts", "utf8");
  assert.match(api, /is_admin|isAdmin|admin/);
  assert.match(api, /401|403/);
});

if (failed) {
  console.error(`${failed} test(s) failed`);
  process.exit(1);
}
console.log("all setup-walkthrough tests passed");
