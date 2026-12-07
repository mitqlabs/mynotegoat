/**
 * Named shortcuts: one template, one send time, one Time of Day automation.
 * The old NoteGoat shortcut (no rule id) still sends every due rule.
 * Run: npx tsx scripts/tests/shortcut-rules.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { oneShortcutLines, stopCatcherLines } from "../../src/lib/iphone-setup";
import { buildNamedShortcut } from "../../src/lib/shortcut-plist";
import { defaultSmsReminderSettings, normalizeSmsReminderSettings } from "../../src/lib/sms-reminders";
import {
  clockWords,
  ensureShortcutNames,
  legacyRules,
  normalizeShortcutRuns,
  pickRuleQueue,
  shortcutName,
  shortcutStatusText,
  withRules,
} from "../../src/lib/text-rules";

const base = defaultSmsReminderSettings();
const hours = [
  { dayOfWeek: 1, enabled: true },
  { dayOfWeek: 2, enabled: true },
  { dayOfWeek: 3, enabled: true },
  { dayOfWeek: 4, enabled: true },
  { dayOfWeek: 5, enabled: false },
];
const friday8 = new Date("2026-11-20T16:00:00Z");
const monday8 = new Date("2026-11-16T16:00:00Z");

const birthday = { id: "birthday", templateId: "bday", on: true, kind: "birthday" as const, hour: 9 };
const dayBefore = { id: "reminder", templateId: "rem", on: true, kind: "day-before" as const, hour: 8 };
const openDay = { id: "open", templateId: "rem", on: true, kind: "open-day" as const, hour: 8 };
const within = { id: "soon", templateId: "rem", on: true, kind: "hours-before" as const, hour: 8 };

assert.equal(shortcutName(birthday), "NoteGoat – Birthdays 9 AM");
assert.equal(shortcutName(dayBefore), "NoteGoat – Day Before 8 AM");
assert.equal(shortcutName(openDay), "NoteGoat – Open Days 8 AM");
assert.equal(shortcutName(within), "NoteGoat – 24 Hours Before 8 AM");

const moved = ensureShortcutNames(withRules(base, legacyRules({ ...base, enabled: true, templateId: "rem", sendHour: 8, birthdayTexts: false, birthdayTemplateId: "bday" })));
assert.equal(moved.rules?.[0].on, true);
assert.equal(moved.rules?.[0].shortcutName, "NoteGoat – Day Before 8 AM");
const off = ensureShortcutNames(withRules(base, legacyRules({ ...base, templateId: "rem", birthdayTemplateId: "bday" })));
assert.equal(off.rules?.every((rule) => rule.on === false), true, "migration does not turn a rule on");
assert.equal(off.rules?.find((rule) => rule.kind === "birthday")?.shortcutName, "NoteGoat – Birthdays 8 AM");
assert.equal(ensureShortcutNames(moved), moved, "naming twice does not rewrite settings");

const roundTrip = normalizeSmsReminderSettings(moved);
assert.equal(roundTrip.rules?.[0].shortcutName, "NoteGoat – Day Before 8 AM");
assert.equal(normalizeSmsReminderSettings({ rules: [{ id: "x", kind: "birthday", hour: 9, on: true, templateId: "b", shortcutName: "NoteGoat – Birthdays 9 AM" }] }).rules?.[0].shortcutName, "NoteGoat – Birthdays 9 AM");

const runs = normalizeShortcutRuns({
  birthday: { at: "2026-11-18T17:05:00Z", status: "ok", summary: "2 birthday text(s)" },
  soon: { at: "2026-11-18T16:00:00Z", status: "error", summary: "Did not send" },
  bad: { status: "maybe" },
});
assert.equal(Object.keys(runs).join(","), "birthday,soon");
assert.equal(shortcutStatusText({ on: true }, runs.birthday, "America/Los_Angeles"), "Last run 11/18/26 9:05 AM. OK");
assert.equal(shortcutStatusText({ on: true }, runs.soon, "America/Los_Angeles"), "Last run 11/18/26 8:00 AM. Didn't connect. Tap Add to this Device again.");
assert.equal(shortcutStatusText({ on: true }, undefined, "America/Los_Angeles"), "Not run yet");
assert.equal(shortcutStatusText({ on: false }, runs.birthday, "America/Los_Angeles"), "Off");

const templates = [
  { id: "bday", body: "Happy birthday {first name}" },
  { id: "rem", body: "See you {appt time}" },
];
const saved = withRules(base, [birthday, dayBefore, openDay, within]);

const at9 = pickRuleQueue({ ruleId: "birthday", settings: saved, templates, now: new Date("2026-11-20T17:00:00Z"), officeHours: hours, closedIsoDates: new Set() });
assert.equal(at9.rule?.id, "birthday");
assert.equal(at9.scope.birthday, true);
assert.equal(at9.scope.today, false, "a birthday shortcut does not send visit texts");
assert.equal(at9.birthdayBody, "Happy birthday {first name}");
assert.equal(at9.templateBody, "");

const tooEarly = pickRuleQueue({ ruleId: "birthday", settings: saved, templates, now: friday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(tooEarly.scope.birthday, false, "9 AM birthdays wait");

const visits = pickRuleQueue({ ruleId: "reminder", settings: saved, templates, now: friday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(visits.scope.today, true);
assert.equal(visits.scope.tomorrow, true);
assert.equal(visits.scope.birthday, false);
assert.equal(visits.scope.limitTomorrowToNow, false);
assert.equal(visits.templateBody, "See you {appt time}");

const closedFriday = pickRuleQueue({ ruleId: "open", settings: saved, templates, now: friday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(closedFriday.scope.today, false, "Friday is not an open business day");
const closedKeyDate = pickRuleQueue({ ruleId: "open", settings: saved, templates, now: monday8, officeHours: hours, closedIsoDates: new Set(["2026-11-16"]) });
assert.equal(closedKeyDate.scope.today, false, "a Key Date closure wins");
const openMonday = pickRuleQueue({ ruleId: "open", settings: saved, templates, now: monday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(openMonday.scope.today, true);

const soon = pickRuleQueue({ ruleId: "soon", settings: saved, templates, now: friday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(soon.scope.limitTomorrowToNow, true, "24 hours before stays inside the next day");
assert.equal(soon.scope.birthday, false);

const missing = pickRuleQueue({ ruleId: "gone", settings: saved, templates, now: friday8, officeHours: hours, closedIsoDates: new Set() });
assert.equal(missing.rule, null);
assert.equal(missing.scope.today, false);
assert.equal(missing.scope.tomorrow, false);
assert.equal(missing.scope.birthday, false);

const turnedOff = pickRuleQueue({
  ruleId: "birthday",
  settings: withRules(base, [{ ...birthday, on: false }]),
  templates,
  now: new Date("2026-11-20T17:00:00Z"),
  officeHours: hours,
  closedIsoDates: new Set(),
});
assert.equal(turnedOff.scope.birthday, false, "an off shortcut sends nothing");

const lines = oneShortcutLines("iphone", clockWords(9));
assert.ok(lines.some((line) => line.includes("Tap **Time of Day**.")));
assert.ok(lines.some((line) => line.includes("Set **9:00 AM**. Tap **Daily**.")));
assert.ok(lines.some((line) => line.includes("Pick **NoteGoat**.")));
assert.ok(lines.some((line) => line.includes("Run Shortcut** menu at the top")));
assert.equal(lines.some((line) => /Birthdays 9 AM|Run Immediately|Notify When Run/.test(line)), false);
assert.equal(lines.filter((line) => line.includes("9:00 AM")).length, 1, "only one time");
assert.equal(lines.some((line) => /STOP|Test|8:30|catch/i.test(line)), false, "no STOP and no second time");
const mac = oneShortcutLines("mac", "9:00 AM");
assert.ok(mac[0].startsWith("Open "));
assert.ok(mac.some((line) => line.includes("Click **Daily**.")));
assert.ok(mac.some((line) => line.includes("Click **NoteGoat**.")));
const stop = stopCatcherLines("iphone");
assert.ok(stop.some((line) => line.includes("Type **STOP**.")));
assert.ok(stop.some((line) => line.includes("Pick **NoteGoat**.")));
assert.equal(stopCatcherLines("mac").some((line) => line.includes("Message")), true);

const token = `ngr_${"ab".repeat(32)}`;
const file = buildNamedShortcut({ token, name: "NoteGoat – Birthdays 9 AM", ruleId: "birthday", origin: "https://www.mynotegoat.com" });
assert.match(file, /NoteGoat – Birthdays 9 AM/);
assert.match(file, /format=shortcut&amp;force=1&amp;batch=1&amp;rule=birthday/);
assert.ok(file.includes(token));
assert.equal(file.includes("STOP TEST"), false, "the named shortcut does not catch STOP");
assert.match(file, /\/api\/reminders\/ack/);
const parsed = spawnSync("python3", ["-c", "import plistlib,sys; plistlib.loads(sys.stdin.buffer.read())"], { input: file });
assert.equal(parsed.status, 0, parsed.stderr.toString());

const queue = readFileSync("src/app/api/reminders/queue/route.ts", "utf8");
assert.match(queue, /params\.get\("rule"\)/);
assert.match(queue, /pickRuleQueue/);
assert.match(queue, /dueScope\(\{\s*rules: settings\.rules/);
assert.match(queue, /loadBroadcastQueue/);
assert.match(queue, /recordShortcutRun/);
const panel = readFileSync("src/components/text-reminders-settings-panel.tsx", "utf8");
assert.match(panel, /ensureShortcutNames/);
assert.doesNotMatch(panel, /mode="stop"/);
assert.match(readFileSync("src/components/messaging-setup-flow.tsx", "utf8"), /Optional: auto-handle STOP replies/);
const templateUi = readFileSync("src/components/sms-templates-section.tsx", "utf8");
assert.match(templateUi, /title="SMS Templates"/);
assert.match(templateUi, /Create Template/);
assert.doesNotMatch(templateUi, /Create Shortcut|Add to iPhone|ngr_\*\*\*|Copy Code/);
const createShortcut = readFileSync("src/components/create-shortcut-section.tsx", "utf8");
assert.match(createShortcut, /title="Shortcuts"/);
assert.doesNotMatch(createShortcut, /Create Shortcut/, "one prebuilt shortcut, no per-text builder");
assert.match(createShortcut, /PRESET_SHORTCUT_NAME = "Appt\. & Bday"/);
assert.match(createShortcut, /Add to iPhone\/iMac/);
assert.match(createShortcut, /SIGNED_SHORTCUT_HREF = "\/api\/shortcuts\/NoteGoat\.shortcut"/);
assert.match(createShortcut, /Get a new code/);
assert.match(createShortcut, /payload\.deviceCode/);
assert.match(createShortcut, /Older shortcuts on this Device must be re-added/);
assert.match(createShortcut, /replaceCode: true/);
assert.doesNotMatch(createShortcut, /response\.status === 409/);
assert.doesNotMatch(createShortcut, /setDeviceCode\(token\)/);
assert.doesNotMatch(createShortcut, /setDeviceCode\(posted\)/);
assert.doesNotMatch(createShortcut, /setCode\(token\)/);
assert.match(createShortcut, /data-testid="reminder-checklist"/);
assert.match(createShortcut, /withReminderChoices\(settings, change\)/);
assert.match(createShortcut, /data-testid="automation-once"/);
assert.doesNotMatch(createShortcut, /already on this Device/);
assert.match(createShortcut, /automationOnceSteps\(settings\)/);
assert.match(createShortcut, /HOME_SCREEN_TIP/);
assert.match(createShortcut, /data-testid="home-screen-tip"/);
assert.doesNotMatch(createShortcut, /Send now from this device/);
assert.match(createShortcut, /MASKED_DEVICE_CODE = "ngr_\*\*\*"/);
assert.match(createShortcut, /\{MASKED_DEVICE_CODE\}/);
assert.match(createShortcut, /Copy Code/);
assert.match(createShortcut, /copyStatus === "copied" \? "Copied"/);
assert.match(createShortcut, /Couldn't copy/);
assert.doesNotMatch(createShortcut, /data-testid="device-code"[\s\S]{0,80}\{code\}/);
assert.match(createShortcut, /copyTextNow\(code\.code\)/);
assert.match(createShortcut, /setCopyStatus\("idle"\)/);
assert.doesNotMatch(createShortcut, /navigator\.clipboard/);
assert.match(panel, /<ShortcutsSection/);
assert.match(createShortcut, /APPLE_SHORTCUT_DEVICE_NOTE/);
assert.doesNotMatch(templateUi, /\b(the|your|this) phone\b/i);
assert.doesNotMatch(createShortcut, /\b(the|your|this) phone\b/i);
assert.doesNotMatch(createShortcut, /bg-blue|bg-white|#fef9e7|bg-amber|One daily automation/);

console.log("shortcut-rules: all checks passed");
