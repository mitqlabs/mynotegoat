/**
 * TREAT-06: Adjustment Hold / Delay (Mike, 2026-12-26). Even when Adjustments
 * are checked in the Treatment Plan, a treatment visit can leave them out:
 *  - every visit strictly before a date (or before the X-Ray review date), or
 *  - the first N treatment visits of the case.
 * A held visit has no adjustment wording in the Plan and no 98940-98943 charge.
 * Every other therapy and charge stays. Pure, zero I/O.
 */
import { z } from "zod";
import { classifyVisitKind } from "@/lib/encounter-copy-forward";
import { noteTitsRule } from "@/lib/tits-rule-hits";

export const ADJUSTMENT_CODE = /^\s*9894[0-3]\b/;
/** "ADJ (1-2)", "ADJ (3-4)", "ADJ (Extremity)" and spelled-out adjustment options. */
const ADJUSTMENT_WORDS = /^\s*(?:adj\b|cmt\b|adjustment|chiropractic (?:adjustment|manipulat))/i;
const WITH_CMT = /\s*w\/\s*cmt\s*$/i;
const ADJUSTMENT_TEXT = /\bADJ\s*\(|\bw\/\s*CMT\b|chiropractic (?:adjustment|manipulat)/i;

export const adjustmentHoldShape = {
  no_adjustments_before_date: z.string().trim().min(1).max(40).optional()
    .describe("Leave adjustments (Plan text and 98940-98943 charges) out of every treatment visit dated strictly BEFORE this date (MM/DD/YYYY or YYYY-MM-DD). Adjustments start on this date."),
  no_adjustments_until_xray_review: z.boolean().optional()
    .describe("Same, using the X-Ray review date (xray_review_date, else this block's xray_reviews, else the chart's X-Ray Reviewed date). Adjustments start on the review date."),
  xray_review_date: z.string().trim().min(1).max(40).optional().describe("X-Ray review date to use with no_adjustments_until_xray_review."),
  no_adjustments_first_n_visits: z.number().int().min(1).max(60).optional()
    .describe("Leave adjustments out of the first N treatment visits of the case (chronological); they start on visit N+1."),
};

export interface AdjustmentHoldRequest {
  no_adjustments_before_date?: string;
  no_adjustments_until_xray_review?: boolean;
  xray_review_date?: string;
  no_adjustments_first_n_visits?: number;
}

/** Resolved at preview and carried in the confirm token so confirm matches it exactly. */
export interface AdjustmentHold {
  before_iso: string | null;
  held_dates_iso: string[];
}

export function dateToIso(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(s);
  if (!us) return "";
  return `${us[3].length === 2 ? "20" + us[3] : us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
}

export function resolveAdjustmentHold(input: {
  request: AdjustmentHoldRequest;
  /** Every treatment (regular) visit date of the case, any format; duplicates fine. */
  treatmentVisitDates: readonly string[];
  /** Candidate X-Ray review dates, best source first. */
  xrayReviewDates: ReadonlyArray<readonly string[]>;
}): { ok: true; hold: AdjustmentHold | null } | { ok: false; refusal: string } {
  const r = input.request;
  let before = "";
  if (r.no_adjustments_before_date) {
    before = dateToIso(r.no_adjustments_before_date);
    if (!before) return { ok: false, refusal: "I couldn't read no_adjustments_before_date. Use MM/DD/YYYY. Nothing was saved." };
  }
  if (r.no_adjustments_until_xray_review) {
    let review = dateToIso(r.xray_review_date);
    for (const source of input.xrayReviewDates) {
      if (review) break;
      review = source.map(dateToIso).filter(Boolean).sort()[0] ?? "";
    }
    if (!review) return { ok: false, refusal: "No X-Ray review date was found, so adjustments can't be held until then. Give xray_review_date or no_adjustments_before_date. Nothing was saved." };
    before = before > review ? before : review;
  }
  const n = r.no_adjustments_first_n_visits ?? 0;
  const held = n > 0 ? [...new Set(input.treatmentVisitDates.map(dateToIso).filter(Boolean))].sort().slice(0, n) : [];
  if (!before && !held.length) return { ok: true, hold: null };
  return { ok: true, hold: { before_iso: before || null, held_dates_iso: held } };
}

const DROPPED_STATUS = /cancel|no[ _-]?show|reschedul/i;

/** The case's treatment (regular) visit dates: notes on the chart plus booked, not-dropped appointments. */
export function treatmentVisitDatesOf(
  encounters: ReadonlyArray<{ appointment_type: string; encounter_date: string }>,
  appointments: ReadonlyArray<{ appointment_type: string; date: string; status: string }>,
): string[] {
  return [
    ...encounters.filter((e) => classifyVisitKind(e.appointment_type) === "regular_visit").map((e) => e.encounter_date),
    ...appointments
      .filter((a) => !DROPPED_STATUS.test(a.status) && classifyVisitKind(a.appointment_type) === "regular_visit")
      .map((a) => a.date),
  ];
}

export function isAdjustmentHeld(hold: AdjustmentHold | null | undefined, visitDate: string): boolean {
  if (!hold) return false;
  const iso = dateToIso(visitDate);
  if (!iso) return false;
  return Boolean(hold.before_iso && iso < hold.before_iso) || hold.held_dates_iso.includes(iso);
}

/**
 * The picks for one macro question with adjustments taken out. "TPT w/CMT"
 * becomes "TPT" (same therapy, same 97140 charge) when the macro offers it.
 */
export function withoutAdjustmentPicks(
  picks: readonly string[],
  question: { options?: readonly string[]; optionCharges?: Record<string, { procedureCode?: string } | undefined> },
): string[] {
  const options = question.options ?? [];
  const out: string[] = [];
  for (const pick of picks) {
    if (ADJUSTMENT_WORDS.test(pick) || ADJUSTMENT_CODE.test(question.optionCharges?.[pick]?.procedureCode ?? "")) continue;
    let next = pick;
    if (WITH_CMT.test(pick)) next = options.find((o) => o.toLowerCase() === pick.replace(WITH_CMT, "").toLowerCase()) ?? pick;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

export function stripAdjustmentCharges<T extends { procedureCode?: string }>(charges: readonly T[]): T[] {
  return charges.filter((c) => !ADJUSTMENT_CODE.test(c.procedureCode ?? ""));
}

/** True when a visit already on file still carries an adjustment (its Plan must be rebuilt). */
export function hasAdjustment(visit: { soap: { plan?: string }; charges: ReadonlyArray<{ procedureCode?: string }> }): boolean {
  return ADJUSTMENT_TEXT.test(visit.soap.plan ?? "") || visit.charges.some((c) => ADJUSTMENT_CODE.test(c.procedureCode ?? ""));
}

export function noteAdjustmentHeld(): void {
  noteTitsRule("TREAT-06");
}
