/**
 * Auto-Notes (Settings → Templates → Auto-Notes).
 *
 * A fixed list of case events (X-Ray Sent, MRI Reviewed, Patient Discharged,
 * R&B Sent, ...). Each row has its own note text, written with the same
 * {{TOKEN}} chips as the Attorney Update Template, and an On / Off switch.
 * Every row starts Off. When a person does that thing on a case, the note is
 * added to the case's Notes log, signed "Auto-Note" and dated with the
 * EVENT's own date ({{EVENT_DATE}}), not the day it was typed in. A discharge
 * on 12/01/2026 entered on 12/13/2026 is a 12/01/2026 note.
 *
 * Rules:
 *  - Only a person's action fires an event (a date typed into a box and left,
 *    a saved X-Ray / MRI / PM entry, a Discharge visit checked out, Send
 *    Update clicked). Never on page load, never for old cases.
 *  - The same event + case + date writes ONE note, ever (see autoKey on
 *    CaseNoteEntry), even if the first one was deleted.
 *  - Settings are one workspace_kv row (casemate.auto-notes.v1); localStorage
 *    is only the cache.
 *
 * Everything in this file is pure (no window, no storage) so it is unit-tested.
 */
import { patientTokenValues, renderTokenTemplate, usDateOf } from "@/lib/attorney-update";
import type { CaseNoteEntry } from "@/lib/case-note-entries";

export const AUTO_NOTES_KEY = "casemate.auto-notes.v1";

/**
 * The events, in the order Settings shows them. `field` names the real date
 * each one reads (for the code and the PR, never shown).
 */
export const autoNoteEvents = [
  { id: "xraySent", label: "X-Ray Sent", field: "xrayReferrals[].sentDate", text: "X-Ray sent to {{DETAILS}} on {{EVENT_DATE}}." },
  { id: "xrayReceived", label: "X-Ray Received", field: "xrayReferrals[].reportReceivedDate", text: "X-Ray report received on {{EVENT_DATE}}." },
  { id: "xrayReviewed", label: "X-Ray Reviewed", field: "xrayReferrals[].reportReviewedDate", text: "X-Ray report reviewed on {{EVENT_DATE}}." },
  { id: "mriSent", label: "MRI Sent", field: "mriReferrals[].sentDate", text: "MRI referral sent to {{DETAILS}} on {{EVENT_DATE}}." },
  { id: "mriReceived", label: "MRI Received", field: "mriReferrals[].reportReceivedDate", text: "MRI report received on {{EVENT_DATE}}." },
  { id: "mriReviewed", label: "MRI Reviewed", field: "mriReferrals[].reportReviewedDate", text: "MRI report reviewed on {{EVENT_DATE}}." },
  { id: "pmSent", label: "PM Sent", field: "specialistReferrals[].sentDate", text: "PM referral sent to {{DETAILS}} on {{EVENT_DATE}}." },
  { id: "pmReceived", label: "PM Received", field: "specialistReferrals[].reportReceivedDate", text: "PM report received from {{DETAILS}} on {{EVENT_DATE}}." },
  { id: "discharged", label: "Patient Discharged", field: "Discharge visit checked out (its date) / matrix.discharge", text: "Patient discharged on {{EVENT_DATE}}." },
  { id: "rbSent", label: "R&B Sent", field: "matrix.rbSent", text: "R&B sent to {{ATTORNEY}} on {{EVENT_DATE}}." },
  { id: "redReqSigned", label: "RedReq Sent", field: "matrix.redReqSigned", text: "RedReq sent on {{EVENT_DATE}}." },
  { id: "paid", label: "Paid", field: "billing paidDate / matrix.paidDate", text: "Case paid on {{EVENT_DATE}}." },
  { id: "attorneyUpdateSent", label: "Send Update Clicked", field: "Send Update button (today)", text: "Case status update emailed to {{ATTORNEY}} on {{EVENT_DATE}}." },
] as const;

export type AutoNoteEventId = (typeof autoNoteEvents)[number]["id"];

export function autoNoteEvent(id: string) {
  return autoNoteEvents.find((e) => e.id === id);
}

/** The chips for the note text. Same component + filler as the Attorney Update Template. */
export const autoNoteFieldLabels = {
  EVENT_DATE: "Event Date",
  EVENT: "Event",
  DETAILS: "Details",
  FULL_NAME: "Patient Full Name",
  FIRST_NAME: "Patient First Name",
  LAST_NAME: "Patient Last Name",
  DOB: "Date of Birth",
  INJURY_DATE: "Date of Injury",
  ATTORNEY: "Attorney / Firm",
  OFFICE_NAME: "Office Name",
  TODAY: "Today's Date",
} as const;
export type AutoNoteField = keyof typeof autoNoteFieldLabels;
export const autoNoteFields = Object.keys(autoNoteFieldLabels) as AutoNoteField[];

export interface AutoNoteRow {
  on: boolean;
  text: string;
}

export interface AutoNoteSettings {
  events: Record<AutoNoteEventId, AutoNoteRow>;
}

/** Every row Off, with its starting text. */
export function getDefaultAutoNoteSettings(): AutoNoteSettings {
  const events = {} as Record<AutoNoteEventId, AutoNoteRow>;
  for (const e of autoNoteEvents) events[e.id] = { on: false, text: e.text };
  return { events };
}

/** The starting text before the "RedReq Sent" rename. */
const LEGACY_REDREQ_SIGNED_TEXT = "RedReq signed on {{EVENT_DATE}}.";

/** The MRI Sent default before it became "MRI referral sent ...". */
const LEGACY_MRI_SENT_TEXT = "MRI sent to {{DETAILS}} on {{EVENT_DATE}}.";

export function normalizeAutoNoteSettings(value: unknown): AutoNoteSettings {
  const out = getDefaultAutoNoteSettings();
  const raw = value && typeof value === "object" ? (value as { events?: unknown }).events : null;
  if (!raw || typeof raw !== "object") return out;
  for (const e of autoNoteEvents) {
    const row = (raw as Record<string, unknown>)[e.id];
    if (!row || typeof row !== "object") continue;
    const r = row as Partial<AutoNoteRow>;
    let text = typeof r.text === "string" ? r.text : e.text;
    // Renamed "RedReq Signed" -> "RedReq Sent": a saved copy of the old
    // starting text follows the new wording; custom text is left as saved.
    if (e.id === "redReqSigned" && text === LEGACY_REDREQ_SIGNED_TEXT) text = e.text;

    // Saved settings that still hold the old MRI Sent default get the new wording.
    // Any text the office edited itself is left exactly as saved.
    if (e.id === "mriSent" && text === LEGACY_MRI_SENT_TEXT) text = e.text;
    out.events[e.id] = { on: r.on === true, text };
  }
  return out;
}

/** Something a person just did on a case. */
export interface AutoNoteEventInput {
  event: AutoNoteEventId;
  patient: { id: string; fullName: string; dob?: string; dateOfLoss?: string; attorney?: string };
  /** The event's own date (MM/DD/YYYY or YYYY-MM-DD). */
  date: string;
  /** Imaging center / PM doctor, etc. */
  details?: string;
  /** Extra part of the "same value" key, e.g. which X-Ray entry. */
  ref?: string;
  officeName?: string;
  /** YYYY-MM-DD */
  today: string;
}

export interface PendingAutoNote {
  event: AutoNoteEventId;
  autoKey: string;
  text: string;
  /** YYYY-MM-DD: the note's date in Notes (the event's date). */
  date: string;
}

/** MM/DD/YYYY that is a real, complete date (what a finished date box holds). */
export function isCompleteUsDate(value: string): boolean {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((value ?? "").trim());
  if (!m) return false;
  const d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return d.getFullYear() === Number(m[3]) && d.getMonth() === Number(m[1]) - 1 && d.getDate() === Number(m[2]);
}

/** MM/DD/YYYY or YYYY-MM-DD → YYYY-MM-DD ("" when not a real date). */
export function eventIsoDate(value: string): string {
  const us = usDateOf(value);
  if (!isCompleteUsDate(us)) return "";
  return `${us.slice(6, 10)}-${us.slice(0, 2)}-${us.slice(3, 5)}`;
}

export function autoNoteKey(input: Pick<AutoNoteEventInput, "event" | "patient" | "date" | "ref">): string {
  const value = eventIsoDate(input.date) || (input.date ?? "").trim();
  return [input.event, input.patient.id.trim(), input.ref ? `${input.ref}:${value}` : value].join("|");
}

export function isAutoNoteOn(settings: AutoNoteSettings, event: AutoNoteEventId): boolean {
  const row = settings.events[event];
  return !!row && row.on && !!row.text.trim();
}

export function autoNoteValues(input: AutoNoteEventInput): Record<AutoNoteField, string> {
  return {
    EVENT_DATE: usDateOf(input.date),
    EVENT: autoNoteEvent(input.event)?.label ?? "",
    DETAILS: (input.details ?? "").trim(),
    ...patientTokenValues(input.patient, input.officeName, input.today),
  };
}

/**
 * The note this event should write (or null). `existing` is every Notes entry
 * (deleted ones too): an event that already wrote a note for this case and
 * date is skipped.
 */
export function buildAutoNote(settings: AutoNoteSettings, input: AutoNoteEventInput, existing: Pick<CaseNoteEntry, "autoKey">[]): PendingAutoNote | null {
  if (!input.patient.id.trim() || !isAutoNoteOn(settings, input.event)) return null;
  const date = eventIsoDate(input.date);
  if (!date) return null;
  const autoKey = autoNoteKey(input);
  if (existing.some((e) => e.autoKey === autoKey)) return null;
  const text = renderTokenTemplate(settings.events[input.event].text, autoNoteValues(input)).trim();
  if (!text) return null;
  return { event: input.event, autoKey, text, date };
}

/** Which dates on an X-Ray / MRI / PM entry were just filled in or changed. */
export function referralDateChanges<T extends Record<string, unknown>>(
  prev: T | undefined | null,
  next: T,
  fields: Array<[AutoNoteEventId, keyof T]>,
): Array<{ event: AutoNoteEventId; date: string }> {
  const out: Array<{ event: AutoNoteEventId; date: string }> = [];
  for (const [event, key] of fields) {
    const now = String(next[key] ?? "").trim();
    const before = String(prev?.[key] ?? "").trim();
    if (now && now !== before && eventIsoDate(now)) out.push({ event, date: usDateOf(now) });
  }
  return out;
}

/** A Discharge visit that was just checked out (not one that already was). */
export function isDischargeCheckOut(
  before: { status: string; appointmentType: string } | undefined | null,
  after: { status: string; appointmentType: string },
): boolean {
  const out = (s: string | undefined) => /^check(ed)? out$/i.test((s ?? "").trim());
  return /discharg/i.test(after.appointmentType ?? "") && out(after.status) && !out(before?.status);
}
