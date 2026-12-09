/**
 * Settings reorganization: tabs match the Office / Macros / Templates groups, every
 * old ?section= and ?tab= link still lands, and no section keeps its own header copy.
 * Mock data only. Run:  npx tsx scripts/tests/settings-reorg.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { settingsSearchCatalog, type SettingsSectionKey } from "../../src/lib/settings-catalog";
import { EXTRA_SECTIONS, SETTINGS_TABS, settingsTabForSection, settingsTabFromParam } from "../../src/lib/settings-search";
import { settingsOpenPath } from "../../src/lib/settings-collapse";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };
const page = readFileSync("src/app/(portal)/settings/page.tsx", "utf8");
const titleOf = (key: string) => settingsSearchCatalog.find((e) => e.key === key)?.title;

test("tabs match the groups, in order", () => {
  assert.deepEqual(SETTINGS_TABS.map((t) => t.label), ["Office", "Macros", "Templates", "G.O.A.T.", "Account", "Everything"]);
});

test("section titles are the new outline names", () => {
  const want: Record<string, string> = {
    officeSettings: "Office Settings", office: "Office Information", caseStatuses: "Case Statuses", patientPage: "Case Page",
    schedule: "Schedule", scheduleHours: "Office Hours", scheduleTypes: "Appointment Types", scheduleStatuses: "Appointment Statuses", scheduleRooms: "Rooms",
    dashboard: "Reminders", adminAccess: "Roles & Permissions",
    soapMacros: "SOAP", contactCategories: "Contacts", documents: "Document Templates", reports: "Narrative Templates",
    emailSettings: "Email Templates", attorneyUpdate: "Attorney Update Template",
  };
  for (const [key, title] of Object.entries(want)) assert.equal(titleOf(key), title, key);
  assert.deepEqual(
    EXTRA_SECTIONS.filter((s) => ["team", "marketing", "treatmentPlan"].includes(s.id)).map((s) => [s.id, s.title]).sort(),
    [["marketing", "Marketing"], ["team", "Team Members"], ["treatmentPlan", "Treatment Plan"]],
  );
  for (const title of Object.values(want)) assert.ok(page.includes(`title="${title}"`), `page shows ${title}`);
});

test("Office tab: Office Settings, Schedule, Reminders, Team, Roles, Marketing", () => {
  const office = SETTINGS_TABS.find((t) => t.id === "office")!.keys;
  for (const key of ["officeSettings", "office", "caseStatuses", "patientPage", "schedule", "scheduleHours", "scheduleTypes", "scheduleStatuses", "scheduleRooms", "dashboard", "textReminders", "adminAccess"]) {
    assert.ok(office.includes(key as SettingsSectionKey), key);
  }
  for (const id of ["team", "marketing"] as const) assert.equal(EXTRA_SECTIONS.find((s) => s.id === id)!.tab, "office");
  assert.equal(EXTRA_SECTIONS.find((s) => s.id === "treatmentPlan")!.tab, "macros");
});

test("Templates tab: Contacts moved from Office, Narrative split from Documents", () => {
  const templates = SETTINGS_TABS.find((t) => t.id === "templates")!.keys;
  assert.deepEqual(templates.slice(0, 9), ["templates", "contactCategories", "documents", "reports", "smsTemplates", "attorneyEmailTemplates", "patientEmailTemplates", "emailSettings", "attorneyUpdate"]);
  assert.equal(SETTINGS_TABS.find((t) => t.id === "office")!.keys.includes("contactCategories"), false);
  const documents = page.slice(page.indexOf('title="Document Templates"'), page.indexOf('title="Narrative Templates"'));
  assert.equal(documents.includes("ReportTemplateSettingsPanel"), false);
  assert.ok(page.slice(page.indexOf('title="Narrative Templates"'), page.indexOf('title="SMS / Text Templates"')).includes("ReportTemplateSettingsPanel"));
});

test("every catalog section sits on exactly one tab (a wrapper with its children)", () => {
  for (const e of settingsSearchCatalog) {
    const tabs = SETTINGS_TABS.filter((t) => t.id !== "all" && (t.keys as string[]).includes(e.key));
    assert.equal(tabs.length, 1, `${e.key}: ${tabs.map((t) => t.id).join("+") || "none"}`);
  }
});

test("a child sits on the same tab as its parent", () => {
  for (const e of settingsSearchCatalog) {
    if (!e.parent) continue;
    assert.equal(settingsTabForSection(e.key), settingsTabForSection(e.parent), `${e.key} under ${e.parent}`);
  }
});

test("old ?section= links land on the right tab and open the whole path", () => {
  const cases: Array<[string, string, string[]]> = [
    ["schedule", "office", ["schedule"]],
    ["dashboard", "office", ["dashboard"]],
    ["textReminders", "office", ["textReminders", "dashboard"]],
    ["office", "office", ["office", "officeSettings"]],
    ["caseStatuses", "office", ["caseStatuses", "officeSettings"]],
    ["patientPage", "office", ["patientPage", "officeSettings"]],
    ["scheduleRooms", "office", ["scheduleRooms", "schedule"]],
    ["soapMacros", "macros", ["soapMacros", "macros"]],
    ["billingMacros", "macros", ["billingMacros", "macros"]],
    ["packageBuilder", "macros", ["packageBuilder", "macros"]],
    ["treatmentPlan", "macros", ["treatmentPlan", "macros"]],
    ["contactCategories", "templates", ["contactCategories", "templates"]],
    ["documents", "templates", ["documents", "templates"]],
    ["reports", "templates", ["reports", "templates"]],
    ["smsTemplates", "templates", ["smsTemplates", "templates"]],
    ["attorneyEmailTemplates", "templates", ["attorneyEmailTemplates", "templates"]],
    ["patientEmailTemplates", "templates", ["patientEmailTemplates", "templates"]],
    ["forms", "templates", ["forms", "templates"]],
    ["emailSettings", "templates", ["emailSettings", "templates"]],
    ["attorneyUpdate", "templates", ["attorneyUpdate", "templates"]],
    ["adminAccess", "office", ["adminAccess"]],
    ["team", "office", ["team"]],
    ["marketing", "office", ["marketing"]],
    ["modules", "account", ["modules"]],
    ["themes", "office", ["themes"]],
    ["sidebar", "office", ["sidebar"]],
    ["subscription", "account", ["subscription", "admin"]],
    ["backup", "account", ["backup", "admin"]],
    ["diagnostics", "account", ["diagnostics", "admin"]],
  ];
  for (const [key, tab, path] of cases) {
    assert.equal(settingsTabForSection(key), tab, `${key} tab`);
    assert.deepEqual(settingsOpenPath(key as SettingsSectionKey).sort(), [...path].sort(), `${key} path`);
  }
});

test("old ?tab= links still work", () => {
  assert.equal(settingsTabFromParam("schedule"), "office");
  assert.equal(settingsTabFromParam("reminders"), "office");
  assert.equal(settingsTabFromParam("notes"), "macros");
  assert.equal(settingsTabFromParam("forms"), "templates");
  assert.equal(settingsTabFromParam("billing"), "macros");
  assert.equal(settingsTabFromParam("account"), "account");
  assert.equal(settingsTabFromParam("nope"), null);
});

test("every ?section= used by links in the app still resolves", () => {
  const files = ["src/components/onboarding-modal.tsx", "src/components/setup-checklist.tsx", "src/components/patient-case-file.tsx", "src/lib/goat-compliance.ts"];
  for (const f of files) {
    for (const m of readFileSync(f, "utf8").matchAll(/section=([A-Za-z]+)/g)) {
      assert.ok(settingsTabForSection(m[1]), `${f}: ${m[1]}`);
    }
  }
});

test("one shared collapsible header: no section keeps its own copy", () => {
  assert.equal(page.includes("function CollapsibleSection"), false);
  assert.ok(page.includes('from "@/components/settings-section"'));
  for (const f of ["team-settings-section", "module-visibility-section", "marketing-visit-types-section", "treatment-plan-settings-section"]) {
    const src = readFileSync(`src/components/${f}.tsx`, "utf8");
    assert.ok(src.includes("<SettingsSection"), f);
    assert.equal(src.includes("aria-expanded"), false, `${f} has its own header`);
    assert.equal(src.includes("rotate-180"), false, `${f} has its own chevron`);
  }
});

test("Email Templates keeps the one existing file-email template and its storage key", () => {
  const email = page.slice(page.indexOf('title="Email Templates"'), page.indexOf('title="Attorney Update Template"'));
  assert.ok(email.includes("updateEmailSettings") && email.includes("subjectTemplate") && email.includes("bodyTemplate"));
  assert.ok(email.includes("Patient File Email"));
  assert.ok(readFileSync("src/lib/email-settings.ts", "utf8").includes('"casemate.email-settings.v1"'));
});

test("Case Page, Case Statuses and Templates sections carry no explainer subtitle", () => {
  for (const title of ["Office Settings", "Office Information", "Case Statuses", "Case Page", "Schedule", "Office Hours", "Appointment Types", "Appointment Statuses", "Rooms", "Reminders", "Roles & Permissions", "SOAP", "Contacts", "Document Templates", "Narrative Templates", "Email Templates", "Attorney Update Template"]) {
    const at = page.indexOf(`title="${title}"`);
    assert.ok(at > 0, title);
    const block = page.slice(page.lastIndexOf("<SettingsSection", at), at);
    assert.equal(block.includes("description="), false, title);
  }
});

console.log(`\n${passed} passed`);
