/**
 * Body-region prefill for imaging review macros (X-Ray Review, MRI Review).
 *
 * A macro whose Date prompt has Fill From set to an X-Ray or MRI date also
 * gets its region checkboxes ticked from the SAME referral that supplied the
 * date (the latest one). Regions come from the case's X-Ray / MRI referral
 * entries (`regions` + `lateralityByRegion`, the boxes ticked in the patient
 * file). Each stored region is matched to the macro's own options
 * ("Shoulder" + R → "right shoulder", "Cervical" → "cervical spine"); a
 * region with no matching option goes into the answer as text, so it shows
 * in Other / edit. Nothing is written: these are only starting answers and
 * every box stays editable. No stored regions → nothing is prefilled.
 *
 * Pure (no window, no storage) so it is unit-tested.
 */
import {
  asEntries,
  readStringField,
  referralDateKeys,
  type MacroDateContext,
  type MacroDateSourceId,
} from "@/lib/macro-date-sources";
import { macroCheckboxOptions } from "@/lib/macro-multiselect";
import { toUsDateCanonical } from "@/lib/follow-up-queue";

type Modality = "xray" | "mri";
type Stage = "sent" | "imagingCompleted" | "received" | "reviewed";

const SOURCE_STAGE: Partial<Record<MacroDateSourceId, [Modality, Stage]>> = {
  xraySent: ["xray", "sent"],
  xrayCompleted: ["xray", "imagingCompleted"],
  xrayReceived: ["xray", "received"],
  xrayReviewed: ["xray", "reviewed"],
  mriSent: ["mri", "sent"],
  mriCompleted: ["mri", "imagingCompleted"],
  mriReceived: ["mri", "received"],
  mriReviewed: ["mri", "reviewed"],
};

/** Words a stored region may appear as in a macro's options, most specific first. */
const REGION_WORDS: Record<string, string[]> = {
  brain: ["brain"],
  cervical: ["cervical spine", "cervical"],
  thoracic: ["thoracic spine", "thoracic"],
  lumbar: ["lumbar spine", "lumbar"],
  chest: ["chest"],
  sacrum: ["sacrum", "sacral spine"],
  shoulder: ["shoulder"],
  humerus: ["humerus", "arm"],
  elbow: ["elbow"],
  forearm: ["forearm", "arm"],
  wrist: ["wrist"],
  hand: ["hand"],
  hip: ["hip"],
  femur: ["femur", "leg"],
  "tibula/fibula": ["tibia/fibula", "tibula/fibula", "leg"],
  knee: ["knee"],
  ankle: ["ankle"],
  foot: ["foot"],
};

function usStamp(us: string): number {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  return m ? Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])) : 0;
}

function storedRegions(entry: Record<string, unknown>): string[] {
  const regions = entry.regions;
  return Array.isArray(regions) ? regions.filter((r): r is string => typeof r === "string" && !!r.trim()) : [];
}

/**
 * The referral entry a Fill From date comes from: the one with the latest
 * date for that stage (same rule as the date). Ties → the later entry.
 * The legacy matrix "reviewed" date stands in for the last entry, as it does
 * for the date. No dated entry → the last entry that has regions.
 */
export function imagingEntryForSource(
  source: MacroDateSourceId | undefined,
  ctx: MacroDateContext,
): Record<string, unknown> | null {
  const stage = source ? SOURCE_STAGE[source] : undefined;
  if (!stage) return null;
  const [modality, key] = stage;
  const entries = asEntries(modality === "xray" ? ctx.xrayReferrals : ctx.mriReferrals);
  if (!entries.length) return null;
  const legacy = toUsDateCanonical((modality === "xray" ? ctx.legacyReviewed?.xray : ctx.legacyReviewed?.mri) ?? "");
  let best: Record<string, unknown> | null = null;
  let bestStamp = 0;
  entries.forEach((entry, index) => {
    let date = toUsDateCanonical(readStringField(entry, ...referralDateKeys[key]));
    if (!date && key === "reviewed" && index === entries.length - 1) date = legacy;
    const stamp = date ? usStamp(date) : 0;
    if (stamp && stamp >= bestStamp) {
      best = entry;
      bestStamp = stamp;
    }
  });
  if (best) return best;
  for (let i = entries.length - 1; i >= 0; i--) if (storedRegions(entries[i]).length) return entries[i];
  return null;
}

/**
 * One referral's regions as answers for a macro's checkbox options. Matched
 * options come first in option order; anything that has no option follows
 * as plain text (it shows in Other / edit).
 */
export function regionAnswersForOptions(entry: Record<string, unknown>, options: readonly string[]): string[] {
  const choices = macroCheckboxOptions(options);
  const byLower = new Map(choices.map((option) => [option.toLowerCase().trim(), option]));
  const laterality =
    entry.lateralityByRegion && typeof entry.lateralityByRegion === "object"
      ? (entry.lateralityByRegion as Record<string, unknown>)
      : {};
  const picked = new Set<string>();
  const extras: string[] = [];
  const find = (words: string[], prefix: string) => {
    for (const word of words) {
      const hit = byLower.get(`${prefix}${word}`);
      if (hit) return hit;
    }
    return null;
  };
  for (const region of storedRegions(entry)) {
    const key = region.trim().toLowerCase();
    const words = REGION_WORDS[key] ?? [key];
    const side = String(laterality[region] ?? "").toUpperCase();
    const prefixes = side === "L" ? ["left "] : side === "R" ? ["right "] : side === "BL" ? ["left ", "right "] : [""];
    for (const prefix of prefixes) {
      const hit =
        find(words, prefix) ??
        (side === "BL" ? find(words, "bilateral ") : null) ??
        (prefix ? find(words, "") : null);
      if (hit) picked.add(hit);
      else {
        const text = `${prefix}${key}`;
        if (!extras.includes(text)) extras.push(text);
      }
    }
  }
  return [...choices.filter((option) => picked.has(option)), ...extras];
}

/**
 * The starting answers for region checkboxes in macros that have an X-Ray
 * or MRI Fill From date. Only multi-select questions with at least one
 * option that names a body region are filled, and only when the referral
 * has regions.
 */
export function macroRegionPrefills(
  questions: ReadonlyArray<{ id: string; options: string[]; multiSelect?: boolean; dateInput?: boolean; dateFillFrom?: MacroDateSourceId }>,
  ctx: MacroDateContext,
): Record<string, string[]> {
  const source = questions.find((q) => q.dateInput && q.dateFillFrom && SOURCE_STAGE[q.dateFillFrom])?.dateFillFrom;
  const entry = imagingEntryForSource(source, ctx);
  if (!entry || !storedRegions(entry).length) return {};
  const regionWords = Object.values(REGION_WORDS).flat();
  const out: Record<string, string[]> = {};
  for (const question of questions) {
    if (!question.multiSelect) continue;
    const namesRegion = macroCheckboxOptions(question.options).some((option) => {
      const lower = option.toLowerCase().replace(/^(left|right|bilateral)\s+/, "").trim();
      return regionWords.includes(lower);
    });
    if (!namesRegion) continue;
    const answers = regionAnswersForOptions(entry, question.options);
    if (answers.length) out[question.id] = answers;
  }
  return out;
}
