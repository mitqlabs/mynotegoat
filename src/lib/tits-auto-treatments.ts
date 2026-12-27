/**
 * TREAT-07 and TREAT-08 (Mike, 2026-12-27): automatic Treatment Plan choices.
 *
 * TREAT-07: on a region/day that has an adjustment, "TPT" becomes "TPT w/CMT"
 * and "Manual Traction" becomes "Manual Traction w/CMT". Without an adjustment
 * they stay plain.
 *
 * TREAT-08: a generic "ADJ" / "Adjustment" becomes the office's ADJ choice.
 * Only Cervical, Thoracic, Lumbar and Hip count: 1-2 of them adjusted that day
 * gives "ADJ (1-2)", 3-4 gives "ADJ (3-4)". Every other region gets
 * "ADJ (Extremity)" and never adds to the count.
 *
 * Only choices that exist on the region's live macro are ever written. Pure.
 */
import { ADJUSTMENT_CODE } from "@/lib/tits-adjustment-hold";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import type { WeekdayRegion } from "@/lib/treatment-plans";

export interface TreatmentChoices {
  name: string;
  options: readonly string[];
  optionCharges?: Record<string, { procedureCode?: string } | undefined>;
}

export interface AutoTreatmentChange {
  rule: "TREAT-07" | "TREAT-08";
  region: string;
  from: string;
  to: string;
}

const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Placeholder for a generic adjustment until the whole day is known. Never saved. */
export const AUTO_ADJ = "\u0000auto-adj";

const GENERIC_ADJ = /^(?:(?:chiro|chiropractic) )?(?:adj|adjs|adjust|adjusts|adjusted|adjusting|adjustment|adjustments|cmt)$|^chiropractic (?:manipulative (?:treatment|therapy)|manipulation|manipulations)$/;

/** "ADJ", "Adjustment", "Chiropractic Adjustment", "adjust": an adjustment with no count given. */
export function isGenericAdjustment(value: string): boolean {
  return GENERIC_ADJ.test(key(value));
}

type AdjKind = "1-2" | "3-4" | "extremity";
const ADJ_LABEL: Record<AdjKind, RegExp> = {
  "1-2": /^(?:adj|adjustment|cmt|chiropractic adjustment) 1 (?:to |or )?2(?: regions?)?$/,
  "3-4": /^(?:adj|adjustment|cmt|chiropractic adjustment) 3 (?:to |or )?4(?: regions?)?$/,
  extremity: /^(?:adj|adjustment|cmt|chiropractic adjustment) (?:extremity|extremities|extraspinal)$|^(?:extremity|extraspinal) (?:adj|adjustment|cmt)$/,
};
const ADJ_CODE: Record<AdjKind, string> = { "1-2": "98940", "3-4": "98941", extremity: "98943" };

function adjOption(choices: TreatmentChoices, kind: AdjKind): string | null {
  return (
    choices.options.find((o) => ADJ_LABEL[kind].test(key(o))) ??
    choices.options.find((o) => (choices.optionCharges?.[o]?.procedureCode ?? "").trim().startsWith(ADJ_CODE[kind])) ??
    null
  );
}

/** True when this region's macro offers the ADJ choices TREAT-08 picks from. */
export function offersAdjustmentChoices(choices: TreatmentChoices): boolean {
  return (["1-2", "3-4", "extremity"] as const).some((kind) => adjOption(choices, kind) !== null);
}

const ADJUSTMENT_WORDS = /^\s*(?:adj\b|cmt\b|adjustment|chiropractic (?:adjustment|manipulat))/i;

export function isAdjustmentPick(pick: string, choices: TreatmentChoices): boolean {
  return pick === AUTO_ADJ || ADJUSTMENT_WORDS.test(pick) || ADJUSTMENT_CODE.test(choices.optionCharges?.[pick]?.procedureCode ?? "");
}

/** The only four regions that count toward ADJ (1-2) / ADJ (3-4). */
export const ADJ_COUNT_REGIONS = ["Cervical", "Thoracic", "Lumbar", "Hip"] as const;
const COUNT_WORDS: Record<(typeof ADJ_COUNT_REGIONS)[number], RegExp> = {
  Cervical: /\bcervical\b/i,
  Thoracic: /\bthoracic\b/i,
  Lumbar: /\blumbar\b/i,
  Hip: /\bhips?\b/i,
};

export function adjCountRegion(name: string): (typeof ADJ_COUNT_REGIONS)[number] | null {
  return ADJ_COUNT_REGIONS.find((r) => COUNT_WORDS[r].test(name)) ?? null;
}

const allPicks = (r: WeekdayRegion) => [...r.treatments, ...(r.sideTreatments?.left ?? []), ...(r.sideTreatments?.right ?? [])];

function mapLists(region: WeekdayRegion, fn: (list: string[], side: "both" | "left" | "right") => string[]): WeekdayRegion {
  const next: WeekdayRegion = { ...region, treatments: fn(region.treatments, "both") };
  if (region.sideTreatments) {
    next.sideTreatments = { left: fn(region.sideTreatments.left, "left"), right: fn(region.sideTreatments.right, "right") };
  }
  return next;
}

function replacePicks(list: readonly string[], swap: (pick: string) => string | null): string[] {
  const out: string[] = [];
  for (const pick of list) {
    const next = swap(pick);
    if (next !== null && !out.includes(next)) out.push(next);
  }
  return out;
}

/** TREAT-08: replace every AUTO_ADJ on one day's regions with the right live ADJ choice. */
export function resolveAutoAdjustments(
  regions: readonly WeekdayRegion[],
  choicesFor: (macroId: string) => TreatmentChoices | null,
): { ok: true; regions: WeekdayRegion[]; changes: AutoTreatmentChange[] } | { ok: false; error: string } {
  const counted = new Set<string>();
  for (const region of regions) {
    const choices = choicesFor(region.macroId);
    const countAs = choices && adjCountRegion(choices.name);
    if (!choices || !countAs) continue;
    const extremity = adjOption(choices, "extremity");
    if (allPicks(region).some((p) => p !== extremity && isAdjustmentPick(p, choices))) counted.add(countAs);
  }
  const spinal: AdjKind = counted.size >= 3 ? "3-4" : "1-2";

  const changes: AutoTreatmentChange[] = [];
  const out: WeekdayRegion[] = [];
  for (const region of regions) {
    const choices = choicesFor(region.macroId);
    if (!choices || !allPicks(region).includes(AUTO_ADJ)) {
      out.push(region);
      continue;
    }
    const kind: AdjKind = adjCountRegion(choices.name) ? spinal : "extremity";
    const option = adjOption(choices, kind);
    if (!option) {
      return {
        ok: false,
        error: `Region "${choices.name}" has no ADJ (${kind === "extremity" ? "Extremity" : kind}) choice in this office's macros. Pick one of: ${choices.options.join(", ") || "(none)"}.`,
      };
    }
    let used = false;
    out.push(
      mapLists(region, (list) => {
        // An ADJ choice named outright on the same list wins over the generic one.
        const explicit = list.some((p) => p !== AUTO_ADJ && isAdjustmentPick(p, choices));
        return replacePicks(list, (p) => {
          if (p !== AUTO_ADJ) return p;
          if (explicit) return null;
          used = true;
          return option;
        });
      }),
    );
    if (used) changes.push({ rule: "TREAT-08", region: choices.name, from: "ADJ", to: option });
  }
  if (changes.length) noteTitsRule("TREAT-08");
  return { ok: true, regions: out, changes };
}

const PAIRABLE = new Set(["tpt", "manual traction"]);
const WITH_CMT = /\s*w\/\s*cmt\s*$/i;

function withCmtOption(pick: string, choices: TreatmentChoices): string | null {
  const base = key(pick);
  if (!PAIRABLE.has(base)) return null;
  return choices.options.find((o) => WITH_CMT.test(o) && key(o.replace(WITH_CMT, "")) === base) ?? null;
}

/** TREAT-07: upgrade TPT / Manual Traction to their w/CMT choice where that region has an adjustment. */
export function pairTreatmentsWithCmt(
  region: WeekdayRegion,
  choices: TreatmentChoices,
): { region: WeekdayRegion; changes: AutoTreatmentChange[] } {
  const has = (list: readonly string[] | undefined) => (list ?? []).some((p) => isAdjustmentPick(p, choices));
  const shared = has(region.treatments);
  const left = has(region.sideTreatments?.left);
  const right = has(region.sideTreatments?.right);
  const adjusted = { both: shared || (left && right), left: shared || left, right: shared || right };
  if (!adjusted.both && !adjusted.left && !adjusted.right) return { region, changes: [] };

  const changes: AutoTreatmentChange[] = [];
  const next = mapLists(region, (list, side) => {
    if (!adjusted[side]) return list;
    return replacePicks(list, (p) => {
      const paired = withCmtOption(p, choices);
      if (!paired) return p;
      if (!changes.some((c) => c.from === p)) changes.push({ rule: "TREAT-07", region: choices.name, from: p, to: paired });
      return paired;
    });
  });
  if (!changes.length) return { region, changes };
  noteTitsRule("TREAT-07");
  return { region: next, changes };
}

/** Both rules for one day of a Treatment Plan: ADJ choices first, then w/CMT pairing. */
export function applyAutoTreatmentRules(
  regions: readonly WeekdayRegion[],
  choicesFor: (macroId: string) => TreatmentChoices | null,
): { ok: true; regions: WeekdayRegion[]; changes: AutoTreatmentChange[] } | { ok: false; error: string } {
  const resolved = resolveAutoAdjustments(regions, choicesFor);
  if (!resolved.ok) return resolved;
  const changes = [...resolved.changes];
  const out = resolved.regions.map((region) => {
    const choices = choicesFor(region.macroId);
    if (!choices) return region;
    const paired = pairTreatmentsWithCmt(region, choices);
    changes.push(...paired.changes);
    return paired.region;
  });
  return { ok: true, regions: out, changes };
}
