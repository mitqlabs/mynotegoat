/**
 * Email templates: the starter lists, filling in names and dates, the picker's
 * choices, the mailto link it opens, saving (cloud-backed, not browser-only),
 * and one shared Email menu for the attorney and the patient. Mock data only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAttorneyUpdateEmail, getDefaultAttorneyUpdateSettings } from "../../src/lib/attorney-update";
import { mailtoHref } from "../../src/lib/contact-email";
import {
  ATTORNEY_EMAIL_FIELDS,
  EMAIL_TEMPLATES_STORAGE_KEY,
  PATIENT_EMAIL_FIELDS,
  applyEmailLiveEdit,
  composeEmail,
  createEmailTemplate,
  emailChoices,
  fillEmailTemplate,
  getDefaultEmailTemplates,
  liveEmailTemplates,
  normalizeEmailTemplates,
  resolveEmailTemplates,
  type AttorneyEmailInput,
  type EmailTemplate,
} from "../../src/lib/email-template-core";
import { UNION_MERGE_KEYS } from "../../src/lib/cloud-state";
import { EmailIcon } from "../../src/components/email-template-menu";
import { EmailTemplatesPanel } from "../../src/components/email-templates-panel";

const TODAY = "2026-12-09";
const office = { officeName: "Mock Spine Clinic", doctorName: "Dr. Sample", phone: "(555) 555-0100" };
const settings = getDefaultAttorneyUpdateSettings();
const attorney: AttorneyEmailInput = {
  patient: { id: "p1", fullName: "Mock, Pat", dob: "1990-05-12", dateOfLoss: "09/01/2026", attorney: "Mock Law Group" },
  appointments: [
    { patientId: "p1", date: "2026-12-01", status: "Check Out" },
    { patientId: "p1", date: "2026-12-14", status: "Scheduled" },
  ],
  settings,
};

// 1. Two separate lists, with starters in each.
const defaults = getDefaultEmailTemplates();
const names = (kind: "attorney" | "patient", list: EmailTemplate[] = defaults) => liveEmailTemplates(list, kind).map((t) => t.name);
assert.deepEqual(names("attorney"), ["Records Request", "Bill / Records Sent", "Case Check-In"]);
assert.deepEqual(names("patient"), ["Welcome", "Follow-Up"]);
assert.equal(new Set(defaults.map((t) => t.id)).size, defaults.length, "ids are unique");
assert.deepEqual(defaults.map((t) => t.id), getDefaultEmailTemplates().map((t) => t.id), "two computers start from the same ids");
for (const t of defaults) assert.ok(t.name && t.subject && t.body, `${t.name} is filled in`);
assert.equal(EMAIL_TEMPLATES_STORAGE_KEY, "casemate.email-templates.v1");

// 2. Nothing saved means starters. A saved empty list stays empty. Junk rows are dropped.
assert.equal(resolveEmailTemplates(null).length, defaults.length);
assert.deepEqual(resolveEmailTemplates([]), []);
assert.deepEqual(normalizeEmailTemplates([{ id: "", name: "x" }, { id: "a", name: " " }, 5, null]), []);
assert.equal(normalizeEmailTemplates([{ id: "a", name: "A", kind: "patient", subject: "S", body: "B" }])[0].kind, "patient");
assert.equal(normalizeEmailTemplates([{ id: "a", name: "A" }])[0].kind, "attorney", "old/unknown kind falls back to attorney");

// 3. Delete keeps a marker (so it syncs); the picker never shows it; a new one is added.
{
  const gone = defaults.find((t) => t.name === "Welcome")!;
  const live = liveEmailTemplates(defaults).filter((t) => t.id !== gone.id);
  const saved = applyEmailLiveEdit(defaults, [...live, createEmailTemplate("patient", "Thanks")], "2026-12-09T10:00:00.000Z");
  assert.equal(saved.find((t) => t.id === gone.id)?.deleted, true, "delete is kept as a marker");
  assert.deepEqual(names("patient", saved), ["Follow-Up", "Thanks"]);
  assert.equal(names("attorney", saved).length, 3, "the other list is untouched");
  const revived = applyEmailLiveEdit(saved, [...liveEmailTemplates(saved), { ...gone }], "2026-12-09T11:00:00.000Z");
  assert.equal(revived.find((t) => t.id === gone.id)?.deleted, undefined);
}

// 4. The picker's rows: only the list's own templates. Send Update is its own one-click button.
// Blank Email is added by the menu.
assert.deepEqual(emailChoices("attorney", defaults).map((c) => c.name), ["Records Request", "Bill / Records Sent", "Case Check-In"]);
assert.deepEqual(emailChoices("patient", defaults).map((c) => c.name), ["Welcome", "Follow-Up"]);
assert.deepEqual(emailChoices("patient", []), [], "no patient templates: the menu says so and still offers Blank Email");

// 5. Attorney email: names, DOB, DOI and the office fill in; a saved template is plain wording.
{
  const records = defaults.find((t) => t.name === "Records Request")!;
  const mail = composeEmail({ choiceId: records.id, templates: defaults, source: { kind: "attorney", attorney }, office, today: TODAY });
  assert.equal(mail.subject, "Records Request: Pat Mock (DOI 09/01/2026)");
  assert.ok(mail.body.includes("Pat Mock (DOB 05/12/1990, DOI 09/01/2026)"), mail.body);
  assert.ok(mail.body.endsWith("Mock Spine Clinic"));
  assert.ok(!/\{\{|\}\}/.test(mail.subject + mail.body), "no braces left behind");
  assert.equal(mail.isCaseUpdate, false);
}

// 6. Send Update: the one-click attorney button opens the case update email directly (no picker).
{
  const update = readFileSync("src/components/attorney-update-button.tsx", "utf8");
  assert.doesNotMatch(update, /EmailTemplateMenu/, "Send Update has no template picker");
  assert.match(update, /href=\{href\}/);
  assert.match(update, /buildAttorneyUpdateEmail\(/);
  assert.match(update, /recordAttorneyUpdateSent\(patient\.id\)/);
  assert.match(update, /fireAutoNote\(\{ event: "attorneyUpdateSent"/);
  const mail = buildAttorneyUpdateEmail({ ...attorney, officeName: office.officeName, today: TODAY });
  assert.equal(mail.subject, "Case Status Update: Pat Mock (DOI 09/01/2026)");
  assert.ok(mail.body.includes("Last Appointment: 12/01/2026") && mail.body.includes("Next Appointment: 12/14/2026"), mail.body);
  // The menu's choices never stamp Last Sent or write the Auto-Note.
  const menu = readFileSync("src/components/email-template-menu.tsx", "utf8");
  assert.doesNotMatch(menu, /recordAttorneyUpdateSent|fireAutoNote/);
}

// 7. A template of your own can use {{CASE_UPDATE}} and fills it in.
{
  const own: EmailTemplate = { ...createEmailTemplate("attorney", "Own"), subject: "Hi {{ATTORNEY}}", body: "{{CASE_UPDATE}}\n{{DOCTOR_NAME}} {{OFFICE_PHONE}}" };
  const mail = composeEmail({ choiceId: own.id, templates: [own], source: { kind: "attorney", attorney }, office, today: TODAY });
  assert.equal(mail.subject, "Hi Mock Law Group");
  assert.ok(mail.body.includes("Last Appointment") && mail.body.includes("Dr. Sample (555) 555-0100"), mail.body);
  assert.equal(mail.isCaseUpdate, true);
}

// 8. Patient email.
{
  const welcome = defaults.find((t) => t.name === "Welcome")!;
  const mail = composeEmail({ choiceId: welcome.id, templates: defaults, source: { kind: "patient", patient: { firstName: "Pat", lastName: "Mock", dob: "05/12/1990" } }, office, today: TODAY });
  assert.equal(mail.subject, "Welcome To Mock Spine Clinic");
  assert.ok(mail.body.startsWith("Hello Pat,") && mail.body.endsWith("Dr. Sample"), mail.body);
  // An attorney template is never offered on the patient side, and the other way round.
  const wrongSide = composeEmail({ choiceId: defaults.find((t) => t.name === "Records Request")!.id, templates: defaults, source: { kind: "patient", patient: { firstName: "Pat" } }, office, today: TODAY });
  assert.deepEqual({ subject: wrongSide.subject, body: wrongSide.body }, { subject: "", body: "" });
}

// 9. Blank Email: nothing filled in. Missing words never print braces.
assert.deepEqual(composeEmail({ choiceId: null, templates: defaults, source: { kind: "patient", patient: { firstName: "Pat" } }, office, today: TODAY }), { subject: "", body: "", isCaseUpdate: false });
assert.equal(fillEmailTemplate({ subject: "Records (DOI {{INJURY_DATE}}) {{NOPE}}", body: "Hi {{FIRST_NAME}}" }, { INJURY_DATE: "", FIRST_NAME: "" }).subject, "Records");

// 10. What the mail app is handed: address, subject and body, line breaks kept. Nothing else.
{
  const mail = composeEmail({ choiceId: defaults.find((t) => t.name === "Bill / Records Sent")!.id, templates: defaults, source: { kind: "attorney", attorney }, office, today: TODAY });
  const href = mailtoHref("atty@example.com", mail);
  assert.ok(href.startsWith("mailto:atty@example.com?subject="));
  const url = new URL(href);
  assert.equal(url.searchParams.get("subject"), "Report & Bill: Pat Mock (DOI 09/01/2026)");
  assert.equal(url.searchParams.get("body")?.replace(/\r\n/g, "\n"), mail.body);
  assert.equal(mailtoHref("atty@example.com", { subject: "", body: "" }), "mailto:atty@example.com", "Blank Email is just the address");
}

// 11. The word buttons: attorney words are the Attorney Update words plus doctor and phone; patient words are short.
assert.ok(["CASE_UPDATE", "FULL_NAME", "DOB", "INJURY_DATE", "ATTORNEY", "OFFICE_NAME", "DOCTOR_NAME", "OFFICE_PHONE"].every((f) => (ATTORNEY_EMAIL_FIELDS as string[]).includes(f)));
assert.deepEqual([...PATIENT_EMAIL_FIELDS], ["FIRST_NAME", "LAST_NAME", "FULL_NAME", "DOB", "OFFICE_NAME", "DOCTOR_NAME", "OFFICE_PHONE", "TODAY"]);

// 12. Settings panel shows the right list and Title Case buttons. Attorney Email Templates holds two separate cards.
{
  const a = renderToStaticMarkup(createElement(EmailTemplatesPanel, { kind: "attorney" }));
  assert.ok(a.includes("Add Template"));
  assert.ok(a.includes("Records Request") && a.includes("Bill / Records Sent") && !a.includes("Welcome"));
  assert.ok(!a.includes("Edit In Attorney Update Template") && !a.includes("Update / Status"));
  const p = renderToStaticMarkup(createElement(EmailTemplatesPanel, { kind: "patient" }));
  assert.ok(p.includes("Add Template") && p.includes("Welcome") && p.includes("Follow-Up"));
  assert.ok(!p.includes("Records Request") && !p.includes("Send Update Template"));
  const open = renderToStaticMarkup(createElement(EmailTemplatesPanel, { kind: "attorney", initialOpenId: "EMAIL-attorney-records-request" }));
  for (const label of ["Name", "Subject", "Body", "Example", "Delete"]) assert.ok(open.includes(`>${label}<`) || open.includes(`${label}</span>`), `${label} is on the template`);
  // One place to edit the Send Update Template: inside Attorney Email Templates. Same stored data.
  const page = readFileSync("src/app/(portal)/settings/page.tsx", "utf8");
  assert.equal((page.match(/<AttorneyUpdateSettingsPanel/g) ?? []).length, 1, "one Send Update Template editor");
  assert.ok(!page.includes('title="Attorney Update Template"'), "old separate section removed");
  const attorneySection = page.slice(page.indexOf('title="Attorney Email Templates"'), page.indexOf('title="Patient Email Templates"'));
  assert.ok(attorneySection.includes("<AttorneyUpdateSettingsPanel") && attorneySection.includes('title="Send Update Template"'));
  // Two clearly separate cards: Send Update Template (Update), then Attorney Emails (the A picker list).
  assert.ok(attorneySection.includes('title="Attorney Emails"'), "Attorney Emails card");
  assert.ok(attorneySection.indexOf('title="Send Update Template"') < attorneySection.indexOf('title="Attorney Emails"'), "Send Update Template card is first");
  const updateCard = attorneySection.slice(attorneySection.indexOf('data-testid="send-update-template"'), attorneySection.indexOf('data-testid="attorney-emails-section"'));
  const emailsCard = attorneySection.slice(attorneySection.indexOf('data-testid="attorney-emails-section"'));
  assert.ok(updateCard.includes("<AttorneyUpdateSettingsPanel") && !updateCard.includes("<EmailTemplatesPanel"));
  assert.ok(emailsCard.includes('<EmailTemplatesPanel') && emailsCard.includes('kind="attorney"') && !emailsCard.includes("<AttorneyUpdateSettingsPanel"));
  // Active Cases in the Send Update Template card folds open and closed with the shared Settings card.
  const update = readFileSync("src/components/attorney-update-settings-panel.tsx", "utf8");
  assert.match(update, /<SettingsSection[\s\S]{0,200}title=\{`Active Cases/);
  assert.match(update, /const \[activeCasesOpen, setActiveCasesOpen\] = useState\(false\)/, "Active Cases starts collapsed");
  assert.match(readFileSync("src/lib/attorney-update.ts", "utf8"), /ATTORNEY_UPDATE_SETTINGS_KEY = "casemate\.attorney-update-settings\.v1"/);
}

// 13. Saved in the cloud (a workspace_kv row), merged by id, never browser-only.
{
  const reg = readFileSync("src/lib/cloud-key-registry.ts", "utf8");
  assert.match(reg, /"casemate\.email-templates\.v1": "workspace"/);
  assert.ok(UNION_MERGE_KEYS.has("casemate.email-templates.v1"), "merged by id on boot, not overwritten");
  const state = readFileSync("src/lib/cloud-state.ts", "utf8");
  assert.ok((state.match(/"casemate\.email-templates\.v1"/g) ?? []).length >= 2, "pulled back from the cloud on boot");
  const store = readFileSync("src/lib/email-templates.ts", "utf8");
  assert.match(store, /dualWriteKv\(EMAIL_TEMPLATES_STORAGE_KEY/);
  const hook = readFileSync("src/hooks/use-email-templates.ts", "utf8");
  assert.match(hook, /markLocalWrite\(EMAIL_TEMPLATES_STORAGE_KEY\)/);
}

// 14. ONE Email menu everywhere. No second hand-built mailto button for the attorney or the patient.
{
  const menu = readFileSync("src/components/email-template-menu.tsx", "utf8");
  assert.match(menu, /Blank Email/);
  assert.match(menu, /registerOpenMenu/);
  assert.ok(!/fetch\(|XMLHttpRequest|api\.openai|anthropic/i.test(menu), "opens the mail app only; sends nothing, calls nothing");
  const update = readFileSync("src/components/attorney-update-button.tsx", "utf8");
  const copy = readFileSync("src/components/attorney-email-copy.tsx", "utf8");
  const person = readFileSync("src/components/patient-person-fields.tsx", "utf8");
  for (const [name, src] of [["Attorney Email", copy], ["Patient Email", person]] as const) {
    assert.match(src, /<EmailTemplateMenu/, `${name} uses the shared Email menu`);
    assert.doesNotMatch(src, /mailto:|mailtoHref\(/, `${name} builds no mailto of its own`);
  }
  assert.match(copy, /variant="A"/);
  assert.match(person, /variant="P"/);
  assert.doesNotMatch(copy, /variant="P"/, "the attorney area never has the patient button");
  assert.doesNotMatch(person, /variant="A"/, "the patient area never has the attorney button");
  for (const [name, src] of [["attorney email", copy], ["patient email", person]] as const) {
    assert.match(src, /<CopyEmailButton/, `${name} uses the one shared Copy button`);
    assert.doesNotMatch(src, /navigator\.clipboard/, `${name} has no copy code of its own`);
  }
  assert.match(menu, /"Email Attorney"/);
  assert.match(menu, /"Email Patient"/);
  // The envelope carries its letter.
  const A = renderToStaticMarkup(createElement(EmailIcon, { variant: "A" }));
  const P = renderToStaticMarkup(createElement(EmailIcon, { variant: "P" }));
  assert.ok(A.includes(">A<") && !A.includes(">P<"));
  assert.ok(P.includes(">P<") && !P.includes(">A<"));
  const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.equal((caseFile.match(/<AttorneyUpdateButton/g) ?? []).length, 1, "still one Send Update button on the case");
  assert.match(caseFile, /<AttorneyEmailCopy[\s\S]{0,300}update=\{/, "the case page hands the case to the attorney email menu");
}

// 15. Settings has both sections; Handbook explains them.
{
  const page = readFileSync("src/app/(portal)/settings/page.tsx", "utf8");
  assert.match(page, /title="Attorney Email Templates"/);
  assert.match(page, /title="Patient Email Templates"/);
  assert.match(page, /<EmailTemplatesPanel\s+kind="attorney"/);
  assert.match(page, /<EmailTemplatesPanel kind="patient"/);
  const handbook = readFileSync("src/lib/handbook-content.ts", "utf8");
  assert.match(handbook, /Email an attorney or a patient from a template/);
}

console.log("email-templates: ok");
