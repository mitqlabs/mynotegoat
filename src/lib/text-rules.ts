/**
 * Which automatic texts exist, when the phone should run, and what the
 * queue is allowed to hand out. Pure: no network, no saved data.
 *
 * Older offices stored one send hour plus a birthday on/off. Those become
 * rows here the first time someone opens Text Reminders, and the same rows
 * are written back onto the old fields so the phone keeps sending.
 */
import { localNow, type OfficeHoursDay } from "@/lib/reminder-automation";
import { fmtDateTime } from "@/lib/reminder-format";
import type { SmsReminderSettings, TextRule, TextWhenKind } from "@/lib/sms-reminders";

export function newRuleId(): string {
  return `r${Date.now().toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
}

export function clockWords(hour: number, minute = 0): string {
  const h = ((hour % 24) + 24) % 24;
  const shown = h % 12 === 0 ? 12 : h % 12;
  return `${shown}:${String(minute).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

export function ruleWhen(rule: TextRule): string {
  const time = clockWords(rule.hour);
  if (rule.kind === "birthday") return `Birthdays, ${time}`;
  if (rule.kind === "open-day") return `Days the office is open, ${time}`;
  if (rule.kind === "hours-before") return `24 hours before the visit, ${time}`;
  return `Day before the visit, ${time}`;
}

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Picked days in plain words: "Every day", "Mon–Fri", or "Mon, Wed, Fri". */
export function daysWords(days: number[] | null | undefined): string {
  const picked = Array.from(new Set(days ?? [])).filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  if (picked.length === 0 || picked.length === 7) return "Every day";
  // A run of three or more days in a row reads as Mon–Fri. Sunday stays at the start of the week.
  const first = picked[0];
  const last = picked[picked.length - 1];
  if (picked.length >= 3 && last - first === picked.length - 1) return `${WEEKDAY_SHORT[first]}–${WEEKDAY_SHORT[last]}`;
  return picked.map((d) => WEEKDAY_SHORT[d]).join(", ");
}

function joinPlain(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

/** Quiet hours in plain words. Same start and end means they are off. */
export function quietHoursWords(startHour: number, endHour: number): string {
  if (startHour === endHour) return "Quiet hours are off.";
  return `Nothing sends during quiet hours, ${clockWords(startHour)} to ${clockWords(endHour)}.`;
}

/** The saved send times, from each on rule, or the older send/birthday hours. */
export function chosenSendTimes(settings: SmsReminderSettings): string {
  const rules = settings.rules ?? legacyRules(settings);
  const on = rules.filter((rule) => rule.on);
  const list = on.length ? on : rules;
  if (!list.length) return clockWords(settings.sendHour);
  return joinPlain(
    list.map((rule) => {
      const time = clockWords(rule.hour);
      if (rule.kind === "birthday") return `${time} for birthdays`;
      if (rule.kind === "open-day") return `${time} on days the office is open`;
      if (rule.kind === "hours-before") return `${time} for 24 hours before the visit`;
      return `${time} for the day-before reminder`;
    }),
  );
}

/** One short How it works line. Times always come from the saved rules. */
export function howItWorksLine(settings: SmsReminderSettings): string {
  return `How it works: choose a template and when it sends, add the Appt. & Bday shortcut to your Device, then set a Shortcuts automation to run it at those times. Right now that is ${chosenSendTimes(settings)}. ${quietHoursWords(settings.quietStartHour, settings.quietEndHour)}`;
}

/** One line for the top of the steps box: the time, days and mode to set once in Shortcuts. */
export function automationSummary(settings: SmsReminderSettings): string {
  const { hour, days } = reminderChoices(settings);
  return `Set **Time of Day** to **${clockWords(hour)}**, Repeat: **${daysWords(days)}**, **Run Immediately**`;
}

/**
 * Short iOS steps for the one Time of Day automation.
 * Times come from the saved rules, plus the catch-up hour when there is one.
 */
export function automationOnceSteps(settings: SmsReminderSettings): string[] {
  const rules = (settings.rules ?? legacyRules(settings)).filter((rule) => rule.on);
  const sendHours = [...new Set(rules.map((rule) => rule.hour))].sort((a, b) => a - b);
  const sendTimes = (sendHours.length ? sendHours : [settings.sendHour]).map((hour) => clockWords(hour));
  const first = sendTimes[0];
  const more = sendTimes.slice(1);
  const catchUp = automationClocks(
    rules.length
      ? rules
      : [{ id: "send", templateId: "", on: true, kind: "day-before", hour: settings.sendHour }],
  )
    .map((clock) => clockWords(clock.hour, clock.minute))
    .filter((time) => !sendTimes.includes(time));
  const last = [
    more.length ? `For ${joinPlain(more)}, make another Time of Day automation the same way and pick **NoteGoat** again. ` : "",
    catchUp.length
      ? `Also add one at ${joinPlain(catchUp)}, an hour after the last send, so anything still waiting can go out.`
      : "",
  ].join("");
  return [
    "Open **Shortcuts**. Tap **Automation** at the bottom. You're in the right place when you see your automations list, or a blank list if this is the first one.",
    "Tap **+** at the top right, then tap **Time of Day**. You're done with this step when the time screen opens.",
    `Set **Time of Day** to **${first}**. Repeat: **${daysWords(settings.reminderDays)}**. ${
      settings.reminderDays && settings.reminderDays.length < 7
        ? `Tap **Weekly**, then tick ${joinPlain(settings.reminderDays.map((d) => `**${WEEKDAY_SHORT[d]}**`))} and untick the rest.`
        : "Tap **Daily**."
    } Tap **Next**. You're done when you see the actions screen.`,
    "Tap **Run Shortcut**, then pick **NoteGoat** (the Appt. & Bday shortcut). If you don't see Run Shortcut, tap **Search** at the bottom, type Run Shortcut, and pick it. You're done when NoteGoat is in the list.",
    "Tap the **Run Shortcut** menu at the top. Choose **Run Immediately** (not Ask Before Running). Tap **Done**, or the back arrow at the top right, to save. You're finished when this automation is in your list.",
    ...(last ? [last] : []),
  ];
}

/** One line under the automation steps. iOS cannot pin an automation to the Home Screen. */
export const HOME_SCREEN_TIP =
  "Helpful tip: add the NoteGoat shortcut to the Home Screen so you can tap it if the automation didn't run. In **Shortcuts**, press and hold **NoteGoat**, tap **Share**, then **Add to Home Screen**, then **Add**. iOS can't put the automation itself on the Home Screen, which is why this uses the shortcut.";

/** Rows for an office that has not saved the new list yet. Nothing is turned on that was off. */
export function legacyRules(settings: SmsReminderSettings): TextRule[] {
  const rules: TextRule[] = [];
  if (settings.enabled || settings.templateId) {
    rules.push({
      id: "reminder",
      templateId: settings.templateId,
      on: settings.enabled,
      kind: "day-before",
      hour: settings.sendHour,
    });
  }
  if (settings.birthdayTexts || settings.birthdayTemplateId) {
    rules.push({
      id: "birthday",
      templateId: settings.birthdayTemplateId,
      on: settings.birthdayTexts,
      kind: "birthday",
      hour: settings.birthdayHour || settings.sendHour,
    });
  }
  return rules;
}

/**
 * Write the rows back onto the fields the queue already reads.
 * The visit message is the day-before row when there is one.
 * Birthday texts wait until their own hour.
 */
export function withRules(settings: SmsReminderSettings, rules: TextRule[]): SmsReminderSettings {
  const on = rules.filter((rule) => rule.on);
  const visits = on.filter((rule) => rule.kind !== "birthday");
  const dayBefore = visits.filter((rule) => rule.kind === "day-before");
  const birthdays = on.filter((rule) => rule.kind === "birthday");
  const sendHour = visits.length ? Math.min(...visits.map((rule) => rule.hour)) : settings.sendHour;
  const birthdayHour = birthdays.length ? Math.min(...birthdays.map((rule) => rule.hour)) : settings.birthdayHour;
  return {
    ...settings,
    rules,
    enabled: visits.length > 0,
    sendHour,
    birthdayHour,
    templateId: (dayBefore[0] ?? visits[0])?.templateId ?? settings.templateId,
    birthdayTexts: birthdays.length > 0,
    birthdayTemplateId: birthdays[0]?.templateId ?? settings.birthdayTemplateId,
    daysAhead: dayBefore.length ? 1 : settings.daysAhead,
  };
}

/**
 * One alarm per send time, plus one shared catch-up an hour after the last.
 * 8:00 and 9:00 become 8:00, 9:00, and 10:00. Never more than three.
 * The catch-up run is the same shortcut, so anything still unsent that day
 * is offered again once its claim expires.
 */
export function automationClocks(rules: TextRule[]): { hour: number; minute: number }[] {
  const hours = [...new Set(rules.filter((rule) => rule.on).map((rule) => rule.hour))].sort((a, b) => a - b);
  if (!hours.length) return [];
  const catchUp = (hours[hours.length - 1] + 1) % 24;
  const extra = hours.includes(catchUp) ? 0 : 1;
  const send = hours.length + extra > 3 ? [hours[0], hours[hours.length - 1]].filter((hour, index, list) => list.indexOf(hour) === index) : hours;
  const start = send[0];
  const ordered = [...new Set([...send, catchUp])].sort((a, b) => ((a - start + 24) % 24) - ((b - start + 24) % 24));
  return ordered.slice(0, 3).map((hour) => ({ hour, minute: 0 }));
}

export interface DueScope {
  today: boolean;
  tomorrow: boolean;
  /** Tomorrow's visits only count when they are inside the next 24 hours. */
  limitTomorrowToNow: boolean;
  birthday: boolean;
}

/**
 * Which visits and birthdays may go out now.
 * A row waits until its own hour. Friday is not assumed closed or open:
 * "days the office is open" follows office hours and full-day Key Dates.
 */
export function dueScope(input: {
  rules: TextRule[];
  now: Date;
  timeZone: string;
  officeHours: OfficeHoursDay[];
  closedIsoDates: Set<string>;
  /** One morning run. After the earliest saved hour, every saved text is due. */
  allDay?: boolean;
}): DueScope {
  const local = localNow(input.now, input.timeZone);
  const enabled = input.rules.filter((rule) => rule.on);
  const earliest = enabled.reduce((min, rule) => Math.min(min, rule.hour), 24);
  const on = input.allDay
    ? enabled.length > 0 && local.hour >= earliest
      ? enabled
      : []
    : enabled.filter((rule) => local.hour >= rule.hour);
  const has = (kind: TextWhenKind) => on.some((rule) => rule.kind === kind);
  const officeOpen =
    !input.closedIsoDates.has(local.iso) &&
    input.officeHours.some((day) => day.dayOfWeek === local.dow && day.enabled);
  const dayBefore = has("day-before");
  const within = has("hours-before");
  return {
    today: dayBefore || within || (has("open-day") && officeOpen),
    tomorrow: dayBefore || within,
    limitTomorrowToNow: within && !dayBefore,
    birthday: has("birthday"),
  };
}

const SHORTCUT_KIND: Record<TextWhenKind, string> = {
  birthday: "Birthdays",
  "open-day": "Open Days",
  "hours-before": "24 Hours Before",
  "day-before": "Day Before",
};

/** "9 AM" for a shortcut name. Steps still say "9:00 AM". */
export function shortcutClock(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const shown = h % 12 === 0 ? 12 : h % 12;
  return `${shown} ${h >= 12 ? "PM" : "AM"}`;
}

/** The shortcut the Device runs. Example: NoteGoat – Birthdays 9 AM. */
export function shortcutName(rule: Pick<TextRule, "kind" | "hour">): string {
  return `NoteGoat – ${SHORTCUT_KIND[rule.kind]} ${shortcutClock(rule.hour)}`;
}

/** Give every saved row the shortcut name for its when and time. Does not turn anything on or off. */
export function ensureShortcutNames(settings: SmsReminderSettings): SmsReminderSettings {
  if (!settings.rules) return settings;
  let changed = false;
  const rules = settings.rules.map((rule) => {
    const name = shortcutName(rule);
    if (rule.shortcutName === name) return rule;
    changed = true;
    return { ...rule, shortcutName: name };
  });
  return changed ? { ...settings, rules } : settings;
}

export interface ReminderChoices {
  /** Visit reminders (day before, 24 hours before, open days) are on. */
  appointments: boolean;
  /** Birthday texts are on. */
  birthdays: boolean;
  /** Hour of day (0-23) the automation sends. */
  hour: number;
  /** Days (0 = Sun) the automation sends. All seven when none were picked. */
  days: number[];
}

/** What the Text Reminders checklist shows, read from the saved rows. */
export function reminderChoices(settings: SmsReminderSettings): ReminderChoices {
  const rules = settings.rules ?? legacyRules(settings);
  const on = rules.filter((rule) => rule.on);
  return {
    appointments: on.some((rule) => rule.kind !== "birthday"),
    birthdays: on.some((rule) => rule.kind === "birthday"),
    hour: on.length ? Math.min(...on.map((rule) => rule.hour)) : settings.sendHour,
    days: settings.reminderDays && settings.reminderDays.length ? settings.reminderDays : [0, 1, 2, 3, 4, 5, 6],
  };
}

/**
 * Apply one checklist change to the saved rows. Only what was changed moves:
 * unticking turns that kind of text off (nothing is deleted), ticking turns the
 * first saved row on, or adds a row that uses the office's current message.
 * Every row sends at the one time shown on the checklist, so one automation covers them all.
 */
export function withReminderChoices(
  settings: SmsReminderSettings,
  change: Partial<Pick<ReminderChoices, "appointments" | "birthdays" | "hour" | "days">>,
): SmsReminderSettings {
  let rules = (settings.rules ?? legacyRules(settings)).map((rule) => ({ ...rule }));
  const current = reminderChoices(settings);
  const hour = change.hour ?? current.hour;
  const toggle = (isKind: (rule: TextRule) => boolean, want: boolean, make: () => TextRule, preferred: (rule: TextRule) => boolean) => {
    const own = rules.filter(isKind);
    if (!want) {
      rules = rules.map((rule) => (isKind(rule) ? { ...rule, on: false } : rule));
    } else if (!own.some((rule) => rule.on)) {
      const pick = own.find(preferred) ?? own[0];
      rules = pick ? rules.map((rule) => (rule === pick || rule.id === pick.id ? { ...rule, on: true } : rule)) : [...rules, make()];
    }
  };
  if (change.appointments !== undefined) {
    toggle(
      (rule) => rule.kind !== "birthday",
      change.appointments,
      () => ({ id: newRuleId(), templateId: settings.templateId, on: true, kind: "day-before", hour }),
      (rule) => rule.kind === "day-before",
    );
  }
  if (change.birthdays !== undefined) {
    toggle(
      (rule) => rule.kind === "birthday",
      change.birthdays,
      () => ({ id: newRuleId(), templateId: settings.birthdayTemplateId, on: true, kind: "birthday", hour }),
      () => true,
    );
  }
  // One time on the checklist, so every row sends at it.
  if (change.hour !== undefined || change.appointments !== undefined || change.birthdays !== undefined) {
    rules = rules.map((rule) => ({ ...rule, hour }));
  }
  let next = withRules(settings, rules);
  if (change.days) {
    const days = Array.from(new Set(change.days)).filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
    next = { ...next, reminderDays: days.length > 0 && days.length < 7 ? days : null };
  }
  return ensureShortcutNames(next);
}

export const SHORTCUT_RUNS_KEY = "casemate.shortcut-runs.v1";
export const SHORTCUT_SEAL_PREFIX = "casemate.reminder-shortcut-seal.";
export const SHORTCUT_HASH_PREFIX = "casemate.reminder-shortcut-hash.";

export interface ShortcutRun {
  at: string;
  status: "ok" | "error";
  summary: string;
}

/** Plain words for a failed shortcut run: what went wrong, then what to do. */
export function shortcutErrorText(summary: string): string {
  const text = summary.trim();
  if (/tap add to this device again/i.test(text)) return text;
  if (/closed|key date/i.test(text)) return "The office is closed that day. Nothing goes out.";
  return "Didn't connect. Tap Add to this Device again.";
}

export function shortcutStatusText(rule: Pick<TextRule, "on">, run: ShortcutRun | undefined, timeZone: string): string {
  if (!rule.on) return "Off";
  if (!run) return "Not run yet";
  const when = fmtDateTime(run.at, timeZone);
  if (run.status === "error") return `Last run ${when}. ${shortcutErrorText(run.summary)}`;
  return `Last run ${when}. OK`;
}

export function normalizeShortcutRuns(value: unknown): Record<string, ShortcutRun> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, ShortcutRun> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (row.status !== "ok" && row.status !== "error") continue;
    if (typeof row.at !== "string" || !row.at) continue;
    out[id.slice(0, 40)] = {
      at: row.at,
      status: row.status,
      summary: typeof row.summary === "string" ? row.summary.slice(0, 200) : "",
    };
  }
  return out;
}

export interface RuleQueuePick {
  rule: TextRule | null;
  scope: DueScope;
  /** Visit wording for this rule. Empty means keep the office default. */
  templateBody: string;
  /** Birthday wording for this rule. Empty means keep the office default. */
  birthdayBody: string;
}

/**
 * One named shortcut asks for one rule.
 * Closed days and Key Dates stay in dueScope. Other rules are left out.
 * An unknown or off rule sends none of its texts.
 */
export function pickRuleQueue(input: {
  ruleId: string;
  settings: SmsReminderSettings;
  templates: { id: string; body: string; deleted?: boolean }[];
  now: Date;
  officeHours: OfficeHoursDay[];
  closedIsoDates: Set<string>;
}): RuleQueuePick {
  const rules = input.settings.rules ?? legacyRules(input.settings);
  const rule = rules.find((item) => item.id === input.ruleId && item.on) ?? null;
  const scope = dueScope({
    rules: rule ? [rule] : [],
    now: input.now,
    timeZone: input.settings.timeZone,
    officeHours: input.officeHours,
    closedIsoDates: input.closedIsoDates,
  });
  const template = rule
    ? input.templates.find((item) => item.id === rule.templateId && !item.deleted && item.body.trim())
    : undefined;
  const body = template?.body ?? "";
  return {
    rule,
    scope,
    templateBody: rule && rule.kind !== "birthday" ? body : "",
    birthdayBody: rule && rule.kind === "birthday" ? body : "",
  };
}
