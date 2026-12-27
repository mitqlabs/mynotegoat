/**
 * TREAT-09 (Mike, 2026-12-27): Shockwave and EMS are never used together on the
 * same region or on the same visit/day. Different days are fine.
 *
 * Office macros label them "Shockwave" (charged as Extracorporeal Shockwave
 * Therapy) and "EMS" (charged as Electrical Muscle Stimulation). IST is
 * Inter-Segmental Traction and is not EMS. Pure.
 */
import type { MacroTemplate } from "@/lib/macro-templates";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import type { WeekdayRegion } from "@/lib/treatment-plans";

const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SHOCKWAVE = /\bshock ?waves?\b/;
const EMS = /\b(?:ems|e ?stim(?:ulation)?|electric(?:al)? (?:muscle )?stim(?:ulation)?)\b/;

export const isShockwaveName = (name: string) => SHOCKWAVE.test(key(name));
export const isEmsName = (name: string) => EMS.test(key(name));

export interface ShockwaveEmsConflict {
  shockwave_regions: string[];
  ems_regions: string[];
}

export interface ShockwaveEmsVisitConflict {
  date_us: string;
  conflict: ShockwaveEmsConflict;
}

type RegionMacro = Pick<MacroTemplate, "buttonName" | "questions">;

/** The conflict on one day of a Treatment Plan, or null when the day is fine. */
export function findShockwaveEmsConflict(
  regions: readonly WeekdayRegion[],
  macroFor: (macroId: string) => RegionMacro | null | undefined,
): ShockwaveEmsConflict | null {
  const shockwave: string[] = [];
  const ems: string[] = [];
  for (const region of regions) {
    const macro = macroFor(region.macroId);
    if (!macro) continue;
    const q = macro.questions.find((qq) => qq.linksCharges) ?? macro.questions.find((qq) => (qq.options?.length ?? 0) > 0);
    const picks = [...(region.treatments ?? []), ...(region.sideTreatments?.left ?? []), ...(region.sideTreatments?.right ?? [])];
    for (const pick of picks) {
      const charge = q?.optionCharges?.[pick]?.name ?? "";
      if ((isShockwaveName(pick) || isShockwaveName(charge)) && !shockwave.includes(macro.buttonName)) shockwave.push(macro.buttonName);
      if ((isEmsName(pick) || isEmsName(charge)) && !ems.includes(macro.buttonName)) ems.push(macro.buttonName);
    }
  }
  return shockwave.length && ems.length ? { shockwave_regions: shockwave, ems_regions: ems } : null;
}

const where = (c: ShockwaveEmsConflict) => `Shockwave on ${c.shockwave_regions.join(", ")} and EMS on ${c.ems_regions.join(", ")}`;

/** Refusal for a new Treatment Plan day that has both. */
export function shockwaveEmsPlanRefusal(day: string, c: ShockwaveEmsConflict): string {
  noteTitsRule("TREAT-09");
  return `${day} has both ${where(c)}. Shockwave and EMS can never be used on the same region or the same day (TREAT-09). Remove one of them, or put them on different days. Nothing was saved.`;
}

/** Refusal for a block fill whose saved Treatment Plan has both on a visit's day. */
export function shockwaveEmsBlockRefusal(conflicts: readonly ShockwaveEmsVisitConflict[]): string {
  noteTitsRule("TREAT-09");
  const dates = conflicts.map((c) => c.date_us).join(", ");
  return `This Treatment Plan has both ${where(conflicts[0].conflict)} on the same day (${dates}). Shockwave and EMS can never be used on the same visit (TREAT-09). Fix the Treatment Plan so they are on different days, then try again. Nothing was saved.`;
}
