import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultSmsReminderSettings, normalizeSmsReminderSettings } from "../../src/lib/sms-reminders";
import { isReminderDay, reminderDaysPicked } from "../../src/lib/reminder-automation";
import {
  automationOnceSteps,
  automationSummary,
  daysWords,
  legacyRules,
  reminderChoices,
  withReminderChoices,
  withRules,
} from "../../src/lib/text-rules";

// Default: nothing changes for an office that never opened the checklist.
const base = defaultSmsReminderSettings();
assert.equal(base.reminderDays, null);
assert.equal(normalizeSmsReminderSettings({}).reminderDays, null);
assert.equal(normalizeSmsReminderSettings({ runDays: [1, 2] }).reminderDays, null, "the old runDays field is not the checklist");
assert.deepEqual(reminderDaysPicked(base), [0, 1, 2, 3, 4, 5, 6]);
for (let dow = 0; dow < 7; dow += 1) assert.equal(isReminderDay(base, dow), true);

// Saved days: cleaned up; all seven or none = every day.
assert.deepEqual(normalizeSmsReminderSettings({ reminderDays: [5, 1, 3, 3, 9, "x"] }).reminderDays, [1, 3, 5]);
assert.equal(normalizeSmsReminderSettings({ reminderDays: [0, 1, 2, 3, 4, 5, 6] }).reminderDays, null);
assert.equal(normalizeSmsReminderSettings({ reminderDays: [] }).reminderDays, null);
const weekdays = normalizeSmsReminderSettings({ reminderDays: [1, 2, 3, 4, 5] });
assert.equal(isReminderDay(weekdays, 3), true);
assert.equal(isReminderDay(weekdays, 0), false);
assert.equal(isReminderDay(weekdays, 6), false);

// Days in words.
assert.equal(daysWords(null), "Every day");
assert.equal(daysWords([0, 1, 2, 3, 4, 5, 6]), "Every day");
assert.equal(daysWords([1, 2, 3, 4, 5]), "Mon–Fri");
assert.equal(daysWords([1, 3, 5]), "Mon, Wed, Fri");
assert.equal(daysWords([1, 2]), "Mon, Tue");

// An office with both texts on reads as both ticked, at its own hour, every day.
const both = withRules(base, [
  { id: "a", templateId: "rem", on: true, kind: "day-before", hour: 8 },
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 8 },
]);
assert.deepEqual(reminderChoices(both), { appointments: true, birthdays: true, hour: 8, days: [0, 1, 2, 3, 4, 5, 6] });
// Older offices that never saved rows still read right.
const old = { ...base, enabled: true, templateId: "rem", birthdayTexts: false, sendHour: 9 };
assert.deepEqual(reminderChoices(old), { appointments: true, birthdays: false, hour: 9, days: [0, 1, 2, 3, 4, 5, 6] });
assert.equal(legacyRules(old).length, 1);

// Unticking turns that text off and deletes nothing.
const noBday = withReminderChoices(both, { birthdays: false });
assert.equal(noBday.birthdayTexts, false);
assert.equal(noBday.enabled, true);
assert.equal(noBday.rules?.length, 2);
assert.equal(reminderChoices(noBday).birthdays, false);
assert.equal(reminderChoices(noBday).appointments, true);
// Ticking it again turns the same row back on (no duplicate row).
const again = withReminderChoices(noBday, { birthdays: true });
assert.equal(again.rules?.length, 2);
assert.equal(again.birthdayTexts, true);
assert.equal(again.birthdayTemplateId, "bday");
// Nothing ticked: automatic sending is off.
const none = withReminderChoices(noBday, { appointments: false });
assert.equal(none.enabled, false);
assert.equal(none.birthdayTexts, false);

// Ticking a type the office never had adds a row with the office's current message.
const bdayOnly = withRules({ ...base, templateId: "rem", birthdayTemplateId: "bday" }, [
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 8 },
]);
const added = withReminderChoices(bdayOnly, { appointments: true });
assert.equal(added.enabled, true);
assert.equal(added.rules?.some((rule) => rule.kind === "day-before" && rule.templateId === "rem" && rule.on), true);

// One time for every row.
const nine = withReminderChoices(both, { hour: 9 });
assert.deepEqual(nine.rules?.map((rule) => rule.hour), [9, 9]);
assert.equal(nine.sendHour, 9);
assert.equal(nine.birthdayHour, 9);
assert.equal(reminderChoices(nine).hour, 9);
// Shortcut names follow the new time.
assert.match(nine.rules?.[0].shortcutName ?? "", /9 AM/);
// Days alone leave the rows and hours alone.
const daysOnly = withReminderChoices(both, { days: [1, 2, 3, 4, 5] });
assert.deepEqual(daysOnly.reminderDays, [1, 2, 3, 4, 5]);
assert.deepEqual(daysOnly.rules?.map((rule) => rule.hour), [8, 8]);
assert.equal(withReminderChoices(daysOnly, { days: [0, 1, 2, 3, 4, 5, 6] }).reminderDays, null);

// The steps box shows the chosen time and days.
const picked = withReminderChoices(withReminderChoices(both, { hour: 8 }), { days: [1, 2, 3, 4, 5] });
assert.equal(automationSummary(picked), "Set **Time of Day** to **8:00 AM**, Repeat: **Mon–Fri**, **Run Immediately**");
const steps = automationOnceSteps(picked);
assert.match(steps[2], /Set \*\*Time of Day\*\* to \*\*8:00 AM\*\*\. Repeat: \*\*Mon–Fri\*\*/);
assert.match(steps[2], /Tap \*\*Weekly\*\*, then tick \*\*Mon\*\*, \*\*Tue\*\*, \*\*Wed\*\*, \*\*Thu\*\*, and \*\*Fri\*\*/);
assert.match(steps.join(" "), /Run Immediately/);
const daily = automationOnceSteps(both);
assert.match(daily[2], /Repeat: \*\*Every day\*\*\. Tap \*\*Daily\*\*/);
assert.equal(automationSummary(both), "Set **Time of Day** to **8:00 AM**, Repeat: **Every day**, **Run Immediately**");

// The server honors the days, but not for Send Reminders Now, previews, or office messages.
const queue = readFileSync("src/app/api/reminders/queue/route.ts", "utf8");
assert.match(queue, /const dayNotPicked = !preview && !force && !isReminderDay\(settings, localNow\(now, settings\.timeZone\)\.dow\)/);
assert.match(queue, /if \(dayNotPicked\) \{\s*groups = \[\];\s*reminderRun = false;/);
assert.match(queue, /const birthdayDue = dayNotPicked \? false :/);
assert.doesNotMatch(queue, /dayNotPicked[^\n]*broadcast/i, "office messages are never held back by picked days");
assert.match(queue, /loadBroadcastQueue\(admin, device, todayIso/);

// Saved in the office's cloud settings, never only in this browser.
const panel = readFileSync("src/components/text-reminders-settings-panel.tsx", "utf8");
assert.match(panel, /dualWriteKv\(SMS_REMINDER_SETTINGS_KEY/);
const section = readFileSync("src/components/create-shortcut-section.tsx", "utf8");
assert.doesNotMatch(section, /localStorage/);
assert.doesNotMatch(section, /\b(the|your|this) phone\b/i);
assert.doesNotMatch(section, /bg-blue|bg-white|#fef9e7|bg-amber/);
for (const id of ["pick-appointments", "pick-birthdays", "pick-days", "pick-time", "add-to-device", "automation-summary"]) {
  assert.match(section, new RegExp(`data-testid="${id}"|testId="${id}"`), id);
}
assert.match(section, /Appointment reminders/);
assert.match(section, /Birthday texts/);

console.log("reminder-checklist: all checks passed");
