/**
 * Blank start for NEW offices only. Existing offices (no marker) keep exactly
 * today's built-in defaults: Prime Spine texts, Dr. Mike, macros, charges…
 * Mock data only; no network.
 * Run:  npx tsx scripts/tests/office-starter.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
  clear: () => store.clear(),
};
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.dispatchEvent = () => true;

const ACTIVE = "casemate.active-workspace-id.v1";
const WS = "owner-1:main-office";

async function main() {
  const starter = await import("../../src/lib/office-starter");
  const sms = await import("../../src/lib/sms-template-core");
  const reminders = await import("../../src/lib/sms-reminders");
  const library = await import("../../src/lib/message-library");
  const reps = await import("../../src/lib/marketing-reps");
  const appt = await import("../../src/lib/schedule-appointment-types");
  const soap = await import("../../src/lib/soap-macros");
  const macros = await import("../../src/lib/macro-templates");
  const billing = await import("../../src/lib/billing-macros");
  const statuses = await import("../../src/lib/case-statuses");
  const compliance = await import("../../src/lib/compliance");
  const contacts = await import("../../src/lib/contact-categories");
  const email = await import("../../src/lib/email-template-core");
  const reports = await import("../../src/lib/report-templates");
  const smsTemplates = await import("../../src/lib/sms-templates");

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

  const snapshot = () => ({
    reminder: sms.defaultReminderBody(),
    birthday: reminders.defaultBirthdayMessage(),
    birthdaySettings: reminders.defaultSmsReminderSettings().birthdayMessage,
    reps: reps.getDefaultMarketingReps().map((r) => r.name),
    apptTypes: appt.getDefaultAppointmentTypes().length,
    soap: soap.getDefaultSoapMacros(),
    macroCount: macros.getDefaultMacroLibrary().templates.length,
    treatments: billing.getDefaultBillingMacroLibrary().treatments.length,
    diagnoses: billing.getDefaultBillingMacroLibrary().diagnoses.length,
    statuses: statuses.getDefaultCaseStatuses().map((s) => s.name),
    lien: statuses.getDefaultCaseStatusSettings().lienOptions,
    lienNormalized: statuses.normalizeCaseStatusSettings({ lienOptions: [] }).lienOptions,
    prices: billing.getDefaultBillingMacroLibrary().treatments.map((t) => t.unitPrice),
    codes: billing.getDefaultBillingMacroLibrary().treatments.map((t) => `${t.name} ${t.procedureCode}`),
    bundles: billing.getDefaultBillingMacroLibrary().bundles.length,
    compliance: compliance.getDefaultComplianceOptions().length,
    subCats: Object.values(contacts.getDefaultContactSubCategories()).flat().length,
    emails: email.getDefaultEmailTemplates().length,
    reports: reports.getDefaultNarrativeReportLibrary().templates.length,
    smsTemplates: smsTemplates.getDefaultSmsTemplates().length,
    birthdayResolved: library.resolveBirthdayMessage({ templateId: "", birthdayTemplateId: "", birthdayMessage: "" } as never, []).body,
  });

  const setLegacy = () => {
    store.clear();
    store.set(ACTIVE, WS);
  };
  const setBlank = () => {
    store.clear();
    store.set(ACTIVE, WS);
    store.set(starter.OFFICE_STARTER_KEY, JSON.stringify(starter.makeBlankStarterMarker(WS)));
  };

  setLegacy();
  const legacy = snapshot();

  test("existing office (no marker) keeps today's Prime Spine reminder and birthday text", () => {
    assert.equal(starter.isBlankOffice(), false);
    assert.equal(legacy.reminder, sms.DEFAULT_REMINDER_BODY);
    assert.match(legacy.reminder, /Prime Spine & Wellness/);
    assert.equal(legacy.birthday, "Happy birthday, {first name}! From all of us at Prime Spine.");
    assert.equal(legacy.birthdaySettings, reminders.DEFAULT_BIRTHDAY_MESSAGE);
    assert.equal(legacy.birthdayResolved, reminders.DEFAULT_BIRTHDAY_MESSAGE);
  });

  test("existing office keeps Dr. Mike, appointment types, macros, charges, statuses, templates", () => {
    assert.deepEqual(legacy.reps, ["Dr. Mike"]);
    assert.ok(legacy.apptTypes >= 8, `appointment types ${legacy.apptTypes}`);
    assert.ok(legacy.macroCount > 0);
    assert.ok(legacy.treatments > 0);
    assert.ok(legacy.diagnoses > 0);
    assert.ok(legacy.statuses.length > 2);
    assert.ok(legacy.prices.some((p) => p > 0), "existing offices keep prices");
    assert.ok(legacy.bundles > 0);
    assert.ok(legacy.lien.length > 0);
    assert.ok(legacy.lienNormalized.length > 0, "existing offices: empty saved list still falls back to today's options");
    assert.ok(legacy.compliance > 0);
    assert.ok(legacy.subCats > 0);
    assert.equal(legacy.emails, 5);
    assert.ok(legacy.reports > 0);
    assert.ok(legacy.smsTemplates > 0);
    assert.ok(Object.values(legacy.soap).some((v) => Array.isArray(v) && v.length > 0));
  });

  test("no window at all (server) is an existing office", () => {
    const w = g.window;
    delete g.window;
    try {
      assert.equal(starter.getOfficeStarter(), "legacy");
    } finally {
      g.window = w;
    }
  });

  test("new office (marker for this workspace) starts blank, no Prime Spine / Dr. Mike anywhere", () => {
    setBlank();
    assert.equal(starter.isBlankOffice(), true);
    const s = snapshot();
    assert.equal(s.reminder, sms.NEW_OFFICE_REMINDER_BODY);
    assert.equal(s.birthday, "Happy birthday, {first name}! From all of us at {office name}.");
    assert.equal(s.birthdayResolved, s.birthday);
    assert.deepEqual(s.reps, []);
    assert.equal(s.apptTypes, 0);
    assert.equal(s.macroCount, 0);
    // Mike's new-office spec: treatment names + codes with no prices, every dx code, no bundles.
    assert.equal(s.treatments, legacy.treatments);
    assert.deepEqual(s.codes, legacy.codes);
    assert.ok(s.prices.every((p) => p === 0), "no prices");
    assert.equal(s.diagnoses, legacy.diagnoses);
    assert.equal(s.bundles, 0);
    assert.deepEqual(s.statuses, ["Active", "Discharged", "Submitted", "Dropped", "Paid"]);
    assert.deepEqual(s.lien, []);
    assert.deepEqual(s.lienNormalized, []);
    // Contact category structure kept as is (no contacts are seeded anywhere).
    assert.equal(s.subCats, legacy.subCats);
    assert.equal(s.compliance, 0);
    assert.equal(s.emails, 0);
    assert.equal(s.reports, 0);
    assert.equal(s.smsTemplates, 0);
    assert.ok(Object.values(s.soap).every((v) => !Array.isArray(v) || v.length === 0));
    const text = JSON.stringify(s);
    assert.doesNotMatch(text, /Prime Spine|Dr\. Mike|Glendale/);
  });

  test("a marker from ANOTHER workspace is ignored (legacy)", () => {
    setBlank();
    store.set(ACTIVE, "someone-else:main-office");
    assert.equal(starter.isBlankOffice(), false);
    assert.equal(sms.defaultReminderBody(), sms.DEFAULT_REMINDER_BODY);
    assert.deepEqual(reps.getDefaultMarketingReps().map((r) => r.name), ["Dr. Mike"]);
  });

  test("junk marker values are legacy", () => {
    for (const v of ["x", "{}", JSON.stringify({ starter: "legacy", workspaceId: WS }), JSON.stringify({ starter: "blank" })]) {
      store.clear();
      store.set(ACTIVE, WS);
      store.set(starter.OFFICE_STARTER_KEY, v);
      assert.equal(starter.isBlankOffice(), false, v);
    }
  });

  test("only a flagged, non-demo owner with a readable cloud and no marker gets marked", () => {
    const base = { isOwner: true, isDemo: false, creationFlag: true, workspaceId: WS, cloudKeys: [] as string[] | null };
    assert.equal(starter.shouldMarkBlankStarter(base), true);
    assert.equal(starter.shouldMarkBlankStarter({ ...base, isOwner: false }), false, "team member");
    assert.equal(starter.shouldMarkBlankStarter({ ...base, isDemo: true }), false, "demo");
    assert.equal(starter.shouldMarkBlankStarter({ ...base, creationFlag: false }), false, "existing account");
    assert.equal(starter.shouldMarkBlankStarter({ ...base, cloudKeys: null }), false, "cloud unknown");
    assert.equal(starter.shouldMarkBlankStarter({ ...base, workspaceId: "" }), false);
    assert.equal(starter.shouldMarkBlankStarter({ ...base, cloudKeys: [starter.OFFICE_STARTER_KEY] }), false, "already marked");
    assert.equal(starter.creationFlagFromMetadata({ office_starter: "blank" }), true);
    assert.equal(starter.creationFlagFromMetadata({ created_by_owner: "x", team_label: "Front Desk" }), false);
    assert.equal(starter.creationFlagFromMetadata(undefined), false);
  });

  test("server: birthday text follows the office's marker row", () => {
    store.clear();
    const marker = starter.makeBlankStarterMarker(WS);
    assert.equal(starter.isBlankOfficeMarker(marker, WS), true);
    assert.equal(starter.isBlankOfficeMarker(marker, "other:main-office"), false);
    assert.equal(starter.isBlankOfficeMarker(undefined, WS), false);
    const settings = { templateId: "", birthdayTemplateId: "", birthdayMessage: "" } as never;
    assert.equal(library.resolveBirthdayMessage(settings, [], false).body, reminders.DEFAULT_BIRTHDAY_MESSAGE);
    assert.equal(library.resolveBirthdayMessage(settings, [], true).body, reminders.NEW_OFFICE_BIRTHDAY_MESSAGE);
    const src = readFileSync("src/lib/reminder-server.ts", "utf8");
    assert.match(src, /isBlankOfficeMarker\(/);
  });

  test("existing office's custom birthday wording is untouched", () => {
    setLegacy();
    const custom = { templateId: "", birthdayTemplateId: "", birthdayMessage: "Happy bday from Glendale!" } as never;
    assert.equal(library.resolveBirthdayMessage(custom, []).body, "Happy bday from Glendale!");
  });

  test("sign-up sets the flag; team-member creation does not", () => {
    const signup = readFileSync("src/app/auth/signup/page.tsx", "utf8");
    assert.match(signup, /OFFICE_STARTER_METADATA_KEY|office_starter/);
    const member = readFileSync("src/app/api/team/create-member/route.ts", "utf8");
    assert.doesNotMatch(member, /office_starter|OFFICE_STARTER/);
    const registry = readFileSync("src/lib/cloud-key-registry.ts", "utf8");
    assert.match(registry, /"casemate\.office-starter\.v1": "workspace"/);
  });

  if (failed) {
    console.error(`${failed} test(s) failed`);
    process.exit(1);
  }
  console.log("all office-starter tests passed");
}

void main();
