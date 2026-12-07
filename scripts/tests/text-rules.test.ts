/**
 * Saved texts: old settings become rows, phone times don't repeat,
 * and a 9 AM birthday does not go out at 8 AM.
 * Run: npx tsx scripts/tests/text-rules.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APPLE_SHORTCUT_DEVICE_NOTE, canImportAppleShortcut, macSetupSteps, phoneStepsForClocks, pickedIphoneAllowed, readSetupPlatform } from "../../src/lib/iphone-setup";
import { defaultSmsReminderSettings, normalizeSmsReminderSettings } from "../../src/lib/sms-reminders";
import { automationClocks, automationOnceSteps, chosenSendTimes, clockWords, dueScope, HOME_SCREEN_TIP, howItWorksLine, legacyRules, quietHoursWords, ruleWhen, withRules } from "../../src/lib/text-rules";

const base = defaultSmsReminderSettings();

// Nothing configured yet stays an empty list. Nothing turns on by itself.
assert.deepEqual(legacyRules(base), []);
assert.equal(normalizeSmsReminderSettings({ enabled: true }).rules, null, "old settings stay on the old path until saved");

const moved = legacyRules({ ...base, enabled: true, templateId: "rem", sendHour: 8, birthdayTexts: true, birthdayTemplateId: "bday", birthdayHour: 8 });
assert.equal(moved.length, 2);
assert.equal(moved[0].on, true);
assert.equal(moved[1].kind, "birthday");
const off = legacyRules({ ...base, templateId: "rem", birthdayTemplateId: "bday" });
assert.equal(off.every((rule) => rule.on === false), true, "attached but off stays off");

const saved = withRules(base, [
  { id: "a", templateId: "rem", on: true, kind: "day-before", hour: 8 },
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 9 },
]);
assert.equal(saved.enabled, true);
assert.equal(saved.sendHour, 8);
assert.equal(saved.templateId, "rem");
assert.equal(saved.birthdayTexts, true);
assert.equal(saved.birthdayHour, 9);
assert.equal(saved.birthdayTemplateId, "bday");
assert.equal(ruleWhen(saved.rules![1]), "Birthdays, 9:00 AM");

const roundTrip = normalizeSmsReminderSettings(saved);
assert.equal(roundTrip.rules?.length, 2);
assert.equal(roundTrip.birthdayHour, 9);

// 8:00 and 9:00, plus one catch-up an hour after the last. No half hours.
const clocks = automationClocks(saved.rules!);
assert.deepEqual(clocks.map((c) => clockWords(c.hour, c.minute)), ["8:00 AM", "9:00 AM", "10:00 AM"]);
assert.equal(clocks.length <= 3, true);
const same = automationClocks([
  { id: "a", templateId: "rem", on: true, kind: "day-before", hour: 8 },
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 8 },
]);
assert.deepEqual(same.map((c) => clockWords(c.hour, c.minute)), ["8:00 AM", "9:00 AM"]);
const many = automationClocks([
  { id: "a", templateId: "rem", on: true, kind: "day-before", hour: 7 },
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 9 },
  { id: "c", templateId: "rem", on: true, kind: "open-day", hour: 11 },
  { id: "d", templateId: "rem", on: true, kind: "hours-before", hour: 15 },
]);
assert.deepEqual(many.map((c) => clockWords(c.hour, c.minute)), ["7:00 AM", "3:00 PM", "4:00 PM"]);
assert.equal(many.length, 3, "never more than 3 time automations");

const built = phoneStepsForClocks(clocks);
const steps = built.map((step) => step.text.replace(/\*\*/g, ""));
assert.ok(steps[0].includes("Safari"));
assert.ok(steps[1].includes("Add Shortcut"));
assert.ok(steps[2].includes("Copy code"));
assert.ok(built[3].lines?.includes("Set **8:00 AM**."));
assert.ok(built[3].lines?.includes("Pick **NoteGoat**."));
assert.ok(built[3].lines?.includes("Tap the **Run Shortcut** menu at the top."));
assert.equal(steps[4], "For 9:00 AM, make another automation the same way and pick NoteGoat again. Or open this automation, tap Search at the bottom, type Run Shortcut, and pick NoteGoat.");
assert.equal(steps[5], "For 10:00 AM, make another automation the same way and pick NoteGoat again. Or open this automation, tap Search at the bottom, type Run Shortcut, and pick NoteGoat.");
assert.ok(steps[6].includes("NoteGoat –"));
assert.ok(built[7].lines?.includes("Type **STOP**."));
assert.equal(steps[8], "Tap Test.");
assert.equal(steps.length, 9);
assert.equal(steps.some((step) => step.includes("8:30")), false);

assert.equal(readSetupPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 0), "iphone");
assert.equal(readSetupPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0), "mac");
assert.equal(readSetupPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), "iphone", "iPadOS reports as a Mac with touch");

const crios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const criosDesktop = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Safari/604.1";
const desktopSite = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const androidFold = "Mozilla/5.0 (Linux; Android 14; Pixel Fold) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
assert.equal(pickedIphoneAllowed(crios, 5), true, "Chrome on iOS");
assert.equal(pickedIphoneAllowed(criosDesktop, 0), true, "Chrome iOS desktop site still says CriOS");
assert.equal(readSetupPlatform(criosDesktop, 0), "mac", "old check treats that desktop site as a Mac");
assert.equal(pickedIphoneAllowed(desktopSite, 5), true, "Request Desktop Website with touch");
assert.equal(pickedIphoneAllowed(desktopSite, 0), false, "a desktop Mac stays blocked");
assert.equal(readSetupPlatform(androidFold, 5), "other");
assert.equal(canImportAppleShortcut(androidFold, 5), false, "Android Chrome cannot open Shortcuts");
assert.equal(canImportAppleShortcut(crios, 5), true);
assert.equal(canImportAppleShortcut("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)", 5), true);
assert.equal(canImportAppleShortcut("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0), true);
assert.equal(/\bphone\b/i.test(APPLE_SHORTCUT_DEVICE_NOTE), false);
assert.match(APPLE_SHORTCUT_DEVICE_NOTE, /iPhone or iPad/);
assert.match(APPLE_SHORTCUT_DEVICE_NOTE, /Mac/);
assert.match(APPLE_SHORTCUT_DEVICE_NOTE, /Safari/);
assert.equal(pickedIphoneAllowed(androidFold, 5), true, "a touch Device the office called an iPhone");
assert.equal(pickedIphoneAllowed(androidFold, 0), false);
assert.equal(pickedIphoneAllowed(windows, 0), false, "a Windows desktop stays blocked");
assert.equal(pickedIphoneAllowed(windows, 5), true, "touch still counts when they picked iPhone");
const mac = macSetupSteps(clocks);
const macLines = mac.flatMap((step) => step.lines ?? [step.text]);
assert.equal(macLines[0], "Click **Add to this Device**.");
assert.ok(macLines.includes("Click **Time of Day**."));
assert.ok(macLines.includes("Click **Daily**."));
assert.ok(macLines.some((line) => line.includes("If you do not see **Message**")));
assert.equal(macLines[macLines.length - 1], "Click **Test**.");
assert.equal(macLines.some((line) => line.includes("Tap ")), false, "Mac steps use the words on a Mac");

// Friday 8:00 AM Pacific, office closed Fridays, not a Key Date.
const friday8 = new Date("2026-11-20T16:00:00Z");
const hours = [
  { dayOfWeek: 1, enabled: true },
  { dayOfWeek: 2, enabled: true },
  { dayOfWeek: 3, enabled: true },
  { dayOfWeek: 4, enabled: true },
  { dayOfWeek: 5, enabled: false },
];
const openOnly = dueScope({
  rules: [{ id: "o", templateId: "rem", on: true, kind: "open-day", hour: 8 }],
  now: friday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(openOnly.today, false, "a closed Friday is not an open day");
assert.equal(openOnly.tomorrow, false);

const monday8 = new Date("2026-11-16T16:00:00Z");
const monday = dueScope({
  rules: [{ id: "o", templateId: "rem", on: true, kind: "open-day", hour: 8 }],
  now: monday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(monday.today, true);
assert.equal(monday.tomorrow, false);

const closedMonday = dueScope({
  rules: [{ id: "o", templateId: "rem", on: true, kind: "open-day", hour: 8 }],
  now: monday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(["2026-11-16"]),
});
assert.equal(closedMonday.today, false, "a Key Date closure wins");

const noHours = dueScope({
  rules: [{ id: "o", templateId: "rem", on: true, kind: "open-day", hour: 8 }],
  now: monday8,
  timeZone: "America/Los_Angeles",
  officeHours: [],
  closedIsoDates: new Set(),
});
assert.equal(noHours.today, false, "no office hours means not open");

const at8 = dueScope({
  rules: saved.rules!,
  now: friday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(at8.today, true);
assert.equal(at8.tomorrow, true);
assert.equal(at8.birthday, false, "9 AM birthdays wait until their hour");
const morning = dueScope({
  rules: saved.rules!,
  now: friday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
  allDay: true,
});
assert.equal(morning.birthday, true, "one morning run includes the later birthday");
assert.equal(morning.today, true);
const beforeMorning = dueScope({
  rules: saved.rules!,
  now: new Date("2026-11-20T15:00:00Z"),
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
  allDay: true,
});
assert.equal(beforeMorning.today, false, "before the earliest hour, one run still waits");
assert.equal(at8.limitTomorrowToNow, false);

const at9 = dueScope({
  rules: saved.rules!,
  now: new Date("2026-11-20T17:00:00Z"),
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(at9.birthday, true);

const within = dueScope({
  rules: [{ id: "h", templateId: "rem", on: true, kind: "hours-before", hour: 8 }],
  now: friday8,
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(within.today, true);
assert.equal(within.tomorrow, true);
assert.equal(within.limitTomorrowToNow, true);

const early = dueScope({
  rules: saved.rules!,
  now: new Date("2026-11-20T15:00:00Z"),
  timeZone: "America/Los_Angeles",
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(early.today, false, "before 8 AM nothing is due");
assert.equal(early.birthday, false);

const queue = readFileSync("src/app/api/reminders/queue/route.ts", "utf8");
assert.match(queue, /dueScope/);
assert.match(queue, /notAfter/);
assert.match(readFileSync("src/lib/reminder-automation.ts", "utf8"), /notAfter/);


assert.equal(quietHoursWords(21, 8), "Nothing sends during quiet hours, 9:00 PM to 8:00 AM.");
assert.equal(quietHoursWords(8, 8), "Quiet hours are off.");
assert.equal(chosenSendTimes(saved), "8:00 AM for the day-before reminder and 9:00 AM for birthdays");
const eight = withRules(base, [
  { id: "a", templateId: "rem", on: true, kind: "day-before", hour: 8 },
  { id: "b", templateId: "bday", on: true, kind: "birthday", hour: 8 },
]);
assert.equal(chosenSendTimes(eight), "8:00 AM for the day-before reminder and 8:00 AM for birthdays");
const how = howItWorksLine(saved);
assert.match(how, /^How it works: choose a template and when it sends, add the Appt. & Bday shortcut to your Device, then set a Shortcuts automation/);
assert.match(how, /Right now that is 8:00 AM for the day-before reminder and 9:00 AM for birthdays/);
assert.match(how, /Nothing sends during quiet hours, 9:00 PM to 8:00 AM/);
assert.match(howItWorksLine(eight), /Right now that is 8:00 AM for the day-before reminder and 8:00 AM for birthdays/);
assert.doesNotMatch(howItWorksLine(eight), /9:00 AM/);
assert.match(howItWorksLine({ ...eight, quietStartHour: 22, quietEndHour: 7 }), /10:00 PM to 7:00 AM/);


const once = automationOnceSteps(saved);
assert.equal(once.length, 6);
assert.match(once[0], /Open \*\*Shortcuts\*\*/);
assert.match(once[2], /Set \*\*Time of Day\*\* to \*\*8:00 AM\*\*/);
assert.doesNotMatch(once.join(" "), /Add every new shortcut/, "one shortcut, nothing new to add");
assert.match(once[5], /9:00 AM/);
assert.match(once[5], /10:00 AM/, "catch-up hour is included");
const onlyEight = automationOnceSteps(eight);
assert.match(onlyEight[2], /Set \*\*Time of Day\*\* to \*\*8:00 AM\*\*/);
assert.doesNotMatch(onlyEight[2], /9:00 AM/);
assert.match(onlyEight[5], /9:00 AM/, "catch-up after a single 8:00 AM send");

assert.match(HOME_SCREEN_TIP, /Helpful tip/);
assert.match(HOME_SCREEN_TIP, /Add to Home Screen/);
assert.match(HOME_SCREEN_TIP, /can't put the automation itself on the Home Screen/);

console.log("text-rules: all checks passed");
