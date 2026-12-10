/**
 * Appointment text reminders — deciding WHO gets a reminder and WHAT it says.
 *
 * Deliberately has no idea how a text is sent. Everything here is pure:
 * give it a day's appointments and it returns the queue, each entry either
 * ready to send or carrying the reason it was held back. That means the
 * same code drives the on-screen list the front desk works by hand today
 * and the automatic send once a provider is connected — and it can be
 * tested without an account, a phone number, or sending anything.
 *
 * What it will NOT do, on purpose:
 *   * no diagnosis, no case detail — a reminder says who, when and where;
 *   * nothing to a patient who asked not to be texted;
 *   * nothing for a visit that is canceled, no-showed or already seen;
 *   * one text per patient per day, however many visits they have.
 */

import type { PatientRecord } from "@/lib/mock-data";
import { isBlankOffice } from "@/lib/office-starter";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";

export const SMS_REMINDER_SETTINGS_KEY = "casemate.sms-reminders.v1";

export interface SmsReminderSettings {
  /** Master switch for AUTOMATIC sending. The preview list works either way. */
  enabled: boolean;
  /** How many days before the visit the reminder goes out. 1 = the day before. */
  daysAhead: number;
  /** Hour of day (0-23) the batch is sent. */
  sendHour: number;
  /** Nothing sends outside these hours, whatever else is configured. */
  quietStartHour: number;
  quietEndHour: number;
  /** Which saved SMS template to use. Empty = the first one. */
  templateId: string;
  /** Appointment types that never get a reminder (exam types, say). */
  skipTypes: string[];
  /** Weekdays (0 = Sun) the batch runs. null = automatic: the day before
   *  every open office day (from Schedule Settings office hours). */
  runDays: number[] | null;
  /** Days (0 = Sun) the automation may send visit reminders and birthday texts. Picked in the
   *  Text Reminders checklist. null = every day (how every office worked before). Office
   *  messages ("Message patients") ignore it and always send. */
  reminderDays: number[] | null;
  /** Sending device logs what it WOULD send and sends nothing. */
  dryRun: boolean;
  /** IANA time zone the office runs in (decides "today" and "tomorrow"). */
  timeZone: string;
  /** Append an opt-out line ("Reply STOP to opt out.") to every text. */
  optOutLine: boolean;
  /** Wording of that line. */
  optOutText: string;
  /** Staff ticked "I created the 8 AM automation" (the iPhone's Shortcuts
   *  automation iOS won't let a shortcut ship with). Saved to cloud settings. */
  automationConfirmed: boolean;
  /** ISO time the box was ticked ("" when not). */
  automationConfirmedAt: string;
  /** Text every patient (any case status) whose birthday is today, during the same daily
   *  run. Off until the office turns it on. Saved to cloud settings. */
  birthdayTexts: boolean;
  /** Birthday text wording. `{first name}` becomes the patient's first name. */
  birthdayMessage: string;
  /** The library message birthday texts send ("" = not attached yet; the server then falls back). */
  birthdayTemplateId: string;
  /** Earliest hour a birthday text may go out. Falls back to sendHour for older settings. */
  birthdayHour: number;
  /**
   * Saved "which message, when" rows. null means this office has not opened the new
   * screen yet — the queue keeps the old send-hour behavior until they do.
   */
  rules: TextRule[] | null;
  /** Which Text Reminders sections staff opened / closed. Saved to cloud settings so every
   *  computer shows the same layout. A section that is not listed uses its default. */
  sections: Partial<Record<"setup" | "texts" | "messages" | "sends" | "steps" | "devices" | "how" | "optout" | "optedout" | "iphone" | "imac" | "birthday" | "autotexts" | "library" | "more" | "templates" | "shortcuts" | "stop", boolean>>;
  /** Guided Reminders and Messaging setup. Saved with the office's text settings. */
  messagingSetup: MessagingSetupState;
}

/** Where the office is in the guided setup. Kept in cloud settings, per office. */
export interface MessagingSetupState {
  platform: "" | "iphone" | "mac";
  /** Step id, so leaving the page and coming back opens the same step. */
  step: string;
  /** Text rules they chose to set up. */
  ruleIds: string[];
  /** When the test saw this Device check in. Empty until then. */
  checkedInAt: string;
  /** When they tapped Test it now. Empty until then. */
  testSince: string;
  /** They opened Redo setup, so the start-over step is included. */
  redo: boolean;
}

export function emptyMessagingSetup(): MessagingSetupState {
  return { platform: "", step: "", ruleIds: [], checkedInAt: "", testSince: "", redo: false };
}

export type TextWhenKind = "day-before" | "birthday" | "open-day" | "hours-before";

/** One automatic text: a saved message, when it goes out, and on or off. */
export interface TextRule {
  id: string;
  templateId: string;
  on: boolean;
  kind: TextWhenKind;
  hour: number;
  /** Shortcut the Device runs for this row, for example "NoteGoat – Birthdays 9 AM". */
  shortcutName?: string;
}

export const DEFAULT_OPT_OUT_TEXT = "Reply STOP to opt out.";
/** Built-in birthday text (offices that existed before blank sign-ups). Never change it: those offices rely on it. */
export const DEFAULT_BIRTHDAY_MESSAGE = "Happy birthday, {first name}! From all of us at Prime Spine.";
/** The same text for a new office: signed with the office's own name. */
export const NEW_OFFICE_BIRTHDAY_MESSAGE = "Happy birthday, {first name}! From all of us at {office name}.";

/** The built-in birthday wording for this office (see office-starter.ts). */
export function defaultBirthdayMessage(blank: boolean = isBlankOffice()): string {
  return blank ? NEW_OFFICE_BIRTHDAY_MESSAGE : DEFAULT_BIRTHDAY_MESSAGE;
}

/** Either built-in birthday wording (so neither counts as an office's own custom text). */
export function isBuiltInBirthdayMessage(text: string): boolean {
  const t = text.trim();
  return t === DEFAULT_BIRTHDAY_MESSAGE.trim() || t === NEW_OFFICE_BIRTHDAY_MESSAGE.trim();
}
export const BIRTHDAY_MESSAGE_MAX = 320;

export function defaultSmsReminderSettings(): SmsReminderSettings {
  return {
    // Off until a provider is connected AND the office has watched a few
    // days of the preview. Turning this on is a deliberate act.
    enabled: false,
    daysAhead: 1,
    sendHour: 8,
    quietStartHour: 21,
    quietEndHour: 8,
    templateId: "",
    skipTypes: [],
    runDays: null,
    reminderDays: null,
    // New setups start in dry run: the Mac logs, sends nothing, until the
    // office turns this off on purpose.
    dryRun: true,
    timeZone: "America/Los_Angeles",
    optOutLine: true,
    optOutText: DEFAULT_OPT_OUT_TEXT,
    automationConfirmed: false,
    automationConfirmedAt: "",
    birthdayTexts: false,
    birthdayMessage: defaultBirthdayMessage(),
    birthdayTemplateId: "",
    birthdayHour: 8,
    rules: null,
    sections: {},
    messagingSetup: emptyMessagingSetup(),
  };
}

function normalizeMessagingSetup(value: unknown): MessagingSetupState {
  const base = emptyMessagingSetup();
  if (!value || typeof value !== "object") return base;
  const raw = value as Record<string, unknown>;
  if (raw.platform === "iphone" || raw.platform === "mac") base.platform = raw.platform;
  if (typeof raw.step === "string") base.step = raw.step.slice(0, 80);
  if (Array.isArray(raw.ruleIds)) {
    base.ruleIds = raw.ruleIds.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id));
  }
  if (typeof raw.checkedInAt === "string" && raw.checkedInAt.trim()) base.checkedInAt = raw.checkedInAt.trim().slice(0, 40);
  if (typeof raw.testSince === "string" && raw.testSince.trim()) base.testSince = raw.testSince.trim().slice(0, 40);
  if (raw.redo === true) base.redo = true;
  return base;
}

const TEXT_WHEN: ReadonlySet<string> = new Set(["day-before", "birthday", "open-day", "hours-before"]);

function normalizeTextRules(value: unknown): TextRule[] | null {
  if (!Array.isArray(value)) return null;
  const rules: TextRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== "string" || !TEXT_WHEN.has(String(raw.kind))) continue;
    const hour = Number(raw.hour);
    const shortcutName = typeof raw.shortcutName === "string" ? raw.shortcutName.trim().slice(0, 80) : "";
    rules.push({
      id: raw.id.slice(0, 40),
      templateId: typeof raw.templateId === "string" ? raw.templateId : "",
      on: raw.on === true,
      kind: raw.kind as TextWhenKind,
      hour: Number.isFinite(hour) ? Math.min(23, Math.max(0, Math.round(hour))) : 8,
      ...(shortcutName ? { shortcutName } : {}),
    });
  }
  return rules;
}

export function normalizeSmsReminderSettings(value: unknown): SmsReminderSettings {
  const base = defaultSmsReminderSettings();
  if (!value || typeof value !== "object") return base;
  const raw = value as Record<string, unknown>;
  const num = (key: keyof SmsReminderSettings, min: number, max: number) => {
    const candidate = Number(raw[key]);
    return Number.isFinite(candidate) ? Math.min(max, Math.max(min, Math.round(candidate))) : null;
  };
  if (raw.enabled === true) base.enabled = true;
  base.daysAhead = num("daysAhead", 0, 14) ?? base.daysAhead;
  base.sendHour = num("sendHour", 0, 23) ?? base.sendHour;
  base.quietStartHour = num("quietStartHour", 0, 23) ?? base.quietStartHour;
  base.quietEndHour = num("quietEndHour", 0, 23) ?? base.quietEndHour;
  if (typeof raw.templateId === "string") base.templateId = raw.templateId;
  if (Array.isArray(raw.skipTypes)) {
    base.skipTypes = raw.skipTypes.filter((entry): entry is string => typeof entry === "string");
  }
  if (Array.isArray(raw.runDays)) {
    const days = Array.from(
      new Set(
        raw.runDays
          .map((entry) => Number(entry))
          .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 6),
      ),
    ).sort((a, b) => a - b);
    base.runDays = days;
  }
  if (Array.isArray(raw.reminderDays)) {
    const picked = Array.from(
      new Set(
        raw.reminderDays
          .map((entry) => Number(entry))
          .filter((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 6),
      ),
    ).sort((a, b) => a - b);
    // Every day is the same as not choosing. An empty list is not a choice either.
    base.reminderDays = picked.length > 0 && picked.length < 7 ? picked : null;
  }
  if (raw.dryRun === false) base.dryRun = false;
  if (typeof raw.timeZone === "string" && raw.timeZone.trim()) base.timeZone = raw.timeZone.trim();
  if (raw.optOutLine === false) base.optOutLine = false;
  if (typeof raw.optOutText === "string" && raw.optOutText.trim()) base.optOutText = raw.optOutText.trim().slice(0, 120);
  if (raw.automationConfirmed === true) {
    base.automationConfirmed = true;
    if (typeof raw.automationConfirmedAt === "string") base.automationConfirmedAt = raw.automationConfirmedAt;
  }
  if (raw.birthdayTexts === true) base.birthdayTexts = true;
  if (typeof raw.birthdayMessage === "string" && raw.birthdayMessage.trim()) {
    base.birthdayMessage = raw.birthdayMessage.trim().slice(0, BIRTHDAY_MESSAGE_MAX);
  }
  if (typeof raw.birthdayTemplateId === "string") base.birthdayTemplateId = raw.birthdayTemplateId;
  base.birthdayHour = num("birthdayHour", 0, 23) ?? base.sendHour;
  base.rules = normalizeTextRules(raw.rules);
  base.messagingSetup = normalizeMessagingSetup(raw.messagingSetup);
  if (raw.sections && typeof raw.sections === "object") {
    const sec = raw.sections as Record<string, unknown>;
    for (const key of ["setup", "texts", "messages", "sends", "steps", "devices", "how", "optout", "optedout", "iphone", "imac", "birthday", "autotexts", "library", "more", "templates", "shortcuts", "stop"] as const) {
      if (typeof sec[key] === "boolean") base.sections[key] = sec[key] as boolean;
    }
  }
  return base;
}

/** Why a visit on the list is not getting a text. */
export type ReminderHold =
  | "opted-out"
  | "no-mobile"
  | "not-scheduled"
  | "skipped-type"
  | "duplicate-day";

export interface ReminderQueueEntry {
  appointmentId: string;
  patientId: string;
  patientName: string;
  /** Digits only, as stored on the patient. Empty when there's no number. */
  phone: string;
  date: string;
  time: string;
  appointmentType: string;
  /** Absent when the entry is ready to send. */
  hold?: ReminderHold;
}

const HOLD_LABELS: Record<ReminderHold, string> = {
  "opted-out": "Asked not to be texted",
  "no-mobile": "No phone number on file",
  "not-scheduled": "Not a scheduled visit",
  "skipped-type": "This visit type is excluded",
  "duplicate-day": "Already texted about an earlier visit that day",
};

export function reminderHoldLabel(hold: ReminderHold): string {
  return HOLD_LABELS[hold];
}

/** Digits only — what a texting provider actually wants. */
export function reminderPhoneDigits(phone: string | undefined): string {
  return (phone ?? "").replace(/\D/g, "");
}

/**
 * The reminder queue for one visit date, in time order.
 *
 * Every appointment that day comes back, including the ones being held, so
 * the screen can explain itself rather than silently dropping people —
 * "why didn't Mrs Garcia get a text?" should be answerable from the list.
 */
export function buildReminderQueue(
  appointments: ScheduleAppointmentRecord[],
  patientsById: Map<string, PatientRecord>,
  settings: SmsReminderSettings,
  visitDateIso: string,
): ReminderQueueEntry[] {
  const skipTypes = new Set(settings.skipTypes.map((type) => type.trim().toLowerCase()));
  const textedPatients = new Set<string>();

  return appointments
    .filter((appointment) => appointment.date === visitDateIso)
    .slice()
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
    .map((appointment) => {
      const patient = patientsById.get(appointment.patientId);
      const phone = reminderPhoneDigits(patient?.phone);
      const entry: ReminderQueueEntry = {
        appointmentId: appointment.id,
        patientId: appointment.patientId,
        patientName: appointment.patientName || patient?.fullName || "",
        phone,
        date: appointment.date,
        time: appointment.startTime,
        appointmentType: appointment.appointmentType,
      };

      // A visit that isn't going to happen as booked gets no reminder.
      if (appointment.status !== "Scheduled" && appointment.status !== "Reschedule") {
        return { ...entry, hold: "not-scheduled" as const };
      }
      if (skipTypes.has(appointment.appointmentType.trim().toLowerCase())) {
        return { ...entry, hold: "skipped-type" as const };
      }
      if (patient?.textRemindersOff) {
        return { ...entry, hold: "opted-out" as const };
      }
      if (!phone) {
        return { ...entry, hold: "no-mobile" as const };
      }
      // Two visits in a day is one text, about the first.
      if (textedPatients.has(appointment.patientId)) {
        return { ...entry, hold: "duplicate-day" as const };
      }
      textedPatients.add(appointment.patientId);
      return entry;
    });
}

/** Just the ones that would actually be sent. */
export function sendableReminders(queue: ReminderQueueEntry[]): ReminderQueueEntry[] {
  return queue.filter((entry) => !entry.hold);
}

/**
 * Is `hour` inside the quiet window? Windows that cross midnight (21 → 8)
 * are the normal case, so this handles the wrap rather than assuming
 * start < end.
 */
export function isQuietHour(hour: number, settings: SmsReminderSettings): boolean {
  const { quietStartHour: start, quietEndHour: end } = settings;
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** "2026-09-28" minus `daysAhead` — the day the batch for that visit goes out. */
export function reminderSendDate(visitDateIso: string, daysAhead: number): string {
  const [year, month, day] = visitDateIso.split("-").map(Number);
  if (!year || !month || !day) return visitDateIso;
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - Math.max(0, Math.round(daysAhead)));
  return date.toISOString().slice(0, 10);
}

/** The saved reminder settings on this computer (browser only; empty defaults on the server). */
export function loadSmsReminderSettings(): SmsReminderSettings {
  if (typeof window === "undefined") return defaultSmsReminderSettings();
  try {
    const raw = window.localStorage.getItem(SMS_REMINDER_SETTINGS_KEY);
    return normalizeSmsReminderSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultSmsReminderSettings();
  }
}
