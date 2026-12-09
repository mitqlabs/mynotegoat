/**
 * "Fill From" for macro Date fields.
 *
 * In Settings → Macros, a prompt marked Date can name a case date it fills
 * itself from ("X-Ray Completed", "Date of Injury", ...). When the macro opens
 * in an encounter the box starts with that date, and the person can still
 * change it. Nothing here writes anything: it only reads dates the case
 * already has, with the same reading rules Quick Glance uses (same field
 * names, same MM/DD/YYYY cleanup, same legacy "reviewed" fallback).
 *
 * Several referrals of the same type (two X-Rays, say): the MOST RECENT date
 * wins. A source the case has no date for gives "" and the box stays empty.
 *
 * Pure (no window, no storage) so it is unit-tested.
 */
import { toUsDateCanonical } from "@/lib/follow-up-queue";

export type MacroDateSourceId =
  | "today"
  | "dateOfInjury"
  | "initialExam"
  | "discharge"
  | "xraySent"
  | "xrayCompleted"
  | "xrayReceived"
  | "xrayReviewed"
  | "mriSent"
  | "mriCompleted"
  | "mriReceived"
  | "mriReviewed"
  | "pmSent"
  | "pmCompleted"
  | "pmReceived"
  | "pmReviewed"
  | "rbSent"
  | "redReqSigned";

/** The Fill From choices, in the order Settings shows them (None comes first, not listed). */
export const macroDateSources: ReadonlyArray<{ id: MacroDateSourceId; label: string }> = [
  { id: "today", label: "Today (Visit Date)" },
  { id: "dateOfInjury", label: "Date of Injury" },
  { id: "initialExam", label: "Initial Exam" },
  { id: "discharge", label: "Discharge" },
  { id: "xraySent", label: "X-Ray Sent" },
  { id: "xrayCompleted", label: "X-Ray Completed" },
  { id: "xrayReceived", label: "X-Ray Received" },
  { id: "xrayReviewed", label: "X-Ray Reviewed" },
  { id: "mriSent", label: "MRI Sent" },
  { id: "mriCompleted", label: "MRI Completed" },
  { id: "mriReceived", label: "MRI Received" },
  { id: "mriReviewed", label: "MRI Reviewed" },
  { id: "pmSent", label: "PM Sent" },
  { id: "pmCompleted", label: "PM Completed" },
  { id: "pmReceived", label: "PM Received" },
  { id: "pmReviewed", label: "PM Reviewed" },
  { id: "rbSent", label: "R&B Sent" },
  { id: "redReqSigned", label: "RedReq Signed" },
];

const sourceIds = new Set<string>(macroDateSources.map((entry) => entry.id));

/** A saved Fill From id, or undefined for None / anything unknown. */
export function readMacroDateSource(value: unknown): MacroDateSourceId | undefined {
  return typeof value === "string" && sourceIds.has(value) ? (value as MacroDateSourceId) : undefined;
}

type ReferralEntry = Record<string, unknown>;

/** First non-blank string among these keys (shared with Quick Glance). */
export function readStringField(entry: ReferralEntry, ...keys: string[]): string {
  for (const key of keys) {
    const value = entry[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** Keep only real objects: a null or malformed referral row never crashes the page (shared with Quick Glance). */
export function asEntries(entries: unknown[] | undefined | null): ReferralEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is ReferralEntry => !!entry && typeof entry === "object" && !Array.isArray(entry));
}

/** The field names each Quick Glance date is read from. */
export const referralDateKeys = {
  sent: ["sentDate", "sent"],
  imagingCompleted: ["doneDate", "completedDate"],
  pmCompleted: ["completedDate"],
  received: ["reportReceivedDate"],
  reviewed: ["reportReviewedDate", "reviewedDate", "reviewed"],
} as const;

export interface MacroDateContext {
  /** The visit's own date (MM/DD/YYYY, or YYYY-MM-DD). */
  visitDate: string;
  dateOfInjury?: string;
  /** The Initial Exam box date, already resolved (saved, else first New Patient visit). */
  initialExam?: string;
  /** The Discharge date, already resolved (saved, else the attended Discharge visit). */
  discharge?: string;
  rbSent?: string;
  redReqSigned?: string;
  xrayReferrals?: unknown[];
  mriReferrals?: unknown[];
  specialistReferrals?: unknown[];
  /** Older charts kept only a reviewed date on the patient matrix. */
  legacyReviewed?: { xray?: string; mri?: string };
}

function usToStamp(us: string): number {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  return m ? Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])) : 0;
}

/** The latest of several dates (MM/DD/YYYY), or "". */
export function latestUsDate(dates: string[]): string {
  let best = "";
  for (const date of dates) {
    if (date && (!best || usToStamp(date) > usToStamp(best))) best = date;
  }
  return best;
}

function referralDates(entries: unknown[] | undefined, keys: readonly string[]): string[] {
  return asEntries(entries)
    .map((entry) => toUsDateCanonical(readStringField(entry, ...keys)))
    .filter(Boolean);
}

/**
 * Reviewed dates the way Quick Glance shows them: an older chart's matrix
 * "reviewed" date stands in for the LAST referral when that referral has none.
 */
function reviewedDates(entries: unknown[] | undefined, legacy: string | undefined): string[] {
  const rows = asEntries(entries).map((entry) => toUsDateCanonical(readStringField(entry, ...referralDateKeys.reviewed)));
  const fallback = toUsDateCanonical(legacy ?? "");
  if (fallback && rows.length > 0 && !rows[rows.length - 1]) rows[rows.length - 1] = fallback;
  return rows.filter(Boolean);
}

/** The date for one Fill From choice as MM/DD/YYYY, or "" when the case has none. */
export function resolveMacroDate(source: MacroDateSourceId | undefined, ctx: MacroDateContext): string {
  if (!source) return "";
  const us = (value: string | undefined) => toUsDateCanonical(value ?? "");
  switch (source) {
    case "today":
      return us(ctx.visitDate);
    case "dateOfInjury":
      return us(ctx.dateOfInjury);
    case "initialExam":
      return us(ctx.initialExam);
    case "discharge":
      return us(ctx.discharge);
    case "rbSent":
      return us(ctx.rbSent);
    case "redReqSigned":
      return us(ctx.redReqSigned);
    case "xraySent":
      return latestUsDate(referralDates(ctx.xrayReferrals, referralDateKeys.sent));
    case "xrayCompleted":
      return latestUsDate(referralDates(ctx.xrayReferrals, referralDateKeys.imagingCompleted));
    case "xrayReceived":
      return latestUsDate(referralDates(ctx.xrayReferrals, referralDateKeys.received));
    case "xrayReviewed":
      return latestUsDate(reviewedDates(ctx.xrayReferrals, ctx.legacyReviewed?.xray));
    case "mriSent":
      return latestUsDate(referralDates(ctx.mriReferrals, referralDateKeys.sent));
    case "mriCompleted":
      return latestUsDate(referralDates(ctx.mriReferrals, referralDateKeys.imagingCompleted));
    case "mriReceived":
      return latestUsDate(referralDates(ctx.mriReferrals, referralDateKeys.received));
    case "mriReviewed":
      return latestUsDate(reviewedDates(ctx.mriReferrals, ctx.legacyReviewed?.mri));
    case "pmSent":
      return latestUsDate(referralDates(ctx.specialistReferrals, referralDateKeys.sent));
    case "pmCompleted":
      return latestUsDate(referralDates(ctx.specialistReferrals, referralDateKeys.pmCompleted));
    case "pmReceived":
      return latestUsDate(referralDates(ctx.specialistReferrals, referralDateKeys.received));
    case "pmReviewed":
      return latestUsDate(reviewedDates(ctx.specialistReferrals, undefined));
    default:
      return "";
  }
}

/**
 * The starting answers for the Date prompts that have a Fill From. Only plain
 * date boxes (no choice list) are filled, and only when the case has the date.
 */
export function macroDatePrefills(
  questions: ReadonlyArray<{ id: string; options: string[]; dateInput?: boolean; dateFillFrom?: MacroDateSourceId }>,
  ctx: MacroDateContext,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const question of questions) {
    if (!question.dateInput || !question.dateFillFrom || question.options.some((option) => option.trim())) continue;
    const date = resolveMacroDate(question.dateFillFrom, ctx);
    if (date) out[question.id] = date;
  }
  return out;
}
