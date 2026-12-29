/**
 * TREAT-09 (Mike, 2026-12-27; updated 2026-12-28): there are two separate groups:
 * Shockwave, EMS, and Ultrasound; and LLLT and Infrared. Only one modality from
 * each group is used on the same region on the same visit/day. Modalities from
 * different groups, different regions on the same day, and different days are
 * fine. Left and Right are different regions; a bilateral or unsided region
 * includes both sides.
 *
 * Office macros label them "Shockwave" (charged as Extracorporeal Shockwave
 * Therapy), "EMS" (charged as Electrical Muscle Stimulation), "Ultrasound",
 * "LLLT" (Low Level Laser Therapy), and "Infrared". IST is Inter-Segmental
 * Traction and is outside both groups. Pure.
 */
import type { MacroTemplate } from "@/lib/macro-templates";
import { findLateralityQuestion } from "@/lib/plan-region-lines";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import type { WeekdayRegion } from "@/lib/treatment-plans";

const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SHOCKWAVE = /\bshock ?waves?\b/;
const EMS = /\b(?:ems|e ?stim(?:ulation)?|electric(?:al)? (?:muscle )?stim(?:ulation)?)\b/;

export const isShockwaveName = (name: string) => SHOCKWAVE.test(key(name));
const ULTRASOUND = /\bultra ?sounds?\b/;

export const isEmsName = (name: string) => EMS.test(key(name));
export const isUltrasoundName = (name: string) => ULTRASOUND.test(key(name));

const LLLT = /\b(?:lllt|low ?(?:level|intensity) (?:infra ?red )?laser|low level light|cold laser)\b|^(?:laser|laser therapy)$/;
const INFRARED = /\binfra ?red\b|^ir(?: therapy| lamp| light)?$/;

export const isLlltName = (name: string) => LLLT.test(key(name));
export const isInfraredName = (name: string) =>
  INFRARED.test(key(name).replace(/\blow ?(?:level|intensity) infra ?red laser\b/g, ""));

type Modality = "Shockwave" | "EMS" | "Ultrasound" | "LLLT" | "Infrared";
type ModalityGroup = "A" | "B";
const MODALITIES: Array<[Modality, (name: string) => boolean, ModalityGroup]> = [
  ["Shockwave", isShockwaveName, "A"],
  ["EMS", isEmsName, "A"],
  ["Ultrasound", isUltrasoundName, "A"],
  ["LLLT", isLlltName, "B"],
  ["Infrared", isInfraredName, "B"],
];
const groupOf = (modality: Modality): ModalityGroup =>
  MODALITIES.find(([name]) => name === modality)![2];

export interface ShockwaveEmsConflict {
  modalities: Array<{ modality: Modality; regions: string[] }>;
}

export interface ShockwaveEmsVisitConflict {
  date_us: string;
  conflict: ShockwaveEmsConflict;
}

type RegionMacro = Pick<MacroTemplate, "buttonName" | "questions">;
type Side = "left" | "right" | "both";

interface TreatedRegion {
  modality: Modality;
  macroId: string;
  base: string;
  side: Side;
  label: string;
}

function sideOf(values: unknown): Side {
  const list = Array.isArray(values) ? values : values == null ? [] : [values];
  if (!list.length) return "both";
  const sides = new Set<Side>();
  for (const value of list) {
    const v = key(String(value));
    if (/^(?:left|lt|l)(?: side| only)?$/.test(v)) sides.add("left");
    else if (/^(?:right|rt|r)(?: side| only)?$/.test(v)) sides.add("right");
    else sides.add("both");
  }
  return sides.size === 1 ? [...sides][0] : "both";
}

const SINGULAR: Record<string, string> = {
  shoulders: "shoulder", arms: "arm", forearms: "forearm", elbows: "elbow",
  wrists: "wrist", hands: "hand", hips: "hip", thighs: "thigh", knees: "knee",
  legs: "leg", ankles: "ankle", feet: "foot", heels: "heel", calves: "calf",
};

const ALIASES: Record<string, string> = {
  "cervical spine": "cervical",
  neck: "cervical",
  "thoracic spine": "thoracic",
  "lumbar spine": "lumbar",
};

const SIDE_PREFIX = /^(left and right|left right|both|bilateral|left|right) (.+)$/;
const SIDE_SUFFIX = /^(.+) (left and right|left right|bilateral|left|right)$/;

function namedRegion(name: string): { base: string; side: Side; display: string } {
  let normalized = key(name);
  let side: Side = "both";
  let display = name.trim();
  const prefix = normalized.match(SIDE_PREFIX);
  const suffix = prefix ? null : normalized.match(SIDE_SUFFIX);
  if (prefix || suffix) {
    const marker = prefix ? prefix[1] : suffix![2];
    normalized = prefix ? prefix[2] : suffix![1];
    side = marker === "left" || marker === "right" ? marker : "both";
    display = prefix
      ? display.replace(/^(?:left\s*(?:and|\/)\s*right|both|bilateral|left|right)[\s:-]+/i, "")
      : display.replace(/[\s:(-]+(?:left\s*(?:and|\/)\s*right|bilateral|left|right)\)?$/i, "");
  }
  const singular = normalized.split(" ").map((word) => SINGULAR[word] ?? word).join(" ");
  return { base: ALIASES[singular] ?? singular, side, display };
}

const overlaps = (a: TreatedRegion, b: TreatedRegion) =>
  (a.macroId === b.macroId || (a.base !== "" && a.base === b.base)) &&
  (a.side === "both" || b.side === "both" || a.side === b.side);

/** The conflict on one day of a Treatment Plan, or null when the day is fine. */
export function findShockwaveEmsConflict(
  regions: readonly WeekdayRegion[],
  macroFor: (macroId: string) => RegionMacro | null | undefined,
): ShockwaveEmsConflict | null {
  const treatedRegions: TreatedRegion[] = [];
  for (const region of regions) {
    const macro = macroFor(region.macroId);
    if (!macro) continue;
    const q = macro.questions.find((qq) => qq.linksCharges) ?? macro.questions.find((qq) => (qq.options?.length ?? 0) > 0);
    const named = namedRegion(macro.buttonName);
    const laterality = findLateralityQuestion(macro.questions);
    const picked = laterality ? region.answers?.[laterality.id] : undefined;
    const hasPicked = Array.isArray(picked) ? picked.length > 0 : Boolean(picked);

    // Match the note: separate left/right lists ignore leftover side answers.
    let sharedSide = named.side;
    if (region.sideTreatments) sharedSide = "both";
    else if (hasPicked) sharedSide = sideOf(picked);

    const groups: Array<{ side: Side; picks: string[] }> = [
      { side: sharedSide, picks: region.treatments ?? [] },
      { side: "left", picks: region.sideTreatments?.left ?? [] },
      { side: "right", picks: region.sideTreatments?.right ?? [] },
    ];
    for (const group of groups) {
      const label = group.side === "left" || group.side === "right"
        ? `${group.side === "left" ? "Left" : "Right"} ${named.display}`
        : macro.buttonName;
      for (const pick of group.picks) {
        const charge = q?.optionCharges?.[pick]?.name ?? "";
        for (const [modality, matches] of MODALITIES) {
          if (matches(pick) || matches(charge)) {
            treatedRegions.push({ modality, macroId: region.macroId, base: named.base, side: group.side, label });
          }
        }
      }
    }
  }

  const conflicting = new Set<TreatedRegion>();
  for (let i = 0; i < treatedRegions.length; i++) {
    for (let j = i + 1; j < treatedRegions.length; j++) {
      const a = treatedRegions[i];
      const b = treatedRegions[j];
      if (a.modality !== b.modality && groupOf(a.modality) === groupOf(b.modality) && overlaps(a, b)) {
        conflicting.add(a);
        conflicting.add(b);
      }
    }
  }
  if (!conflicting.size) return null;
  return {
    modalities: MODALITIES.flatMap(([modality]) => {
      const labels = [...new Set([...conflicting].filter((t) => t.modality === modality).map((t) => t.label))];
      return labels.length ? [{ modality, regions: labels }] : [];
    }),
  };
}

const GROUPS: ModalityGroup[] = ["A", "B"];
const GROUP_NAMES: Record<ModalityGroup, string> = {
  A: "Shockwave, EMS, and Ultrasound",
  B: "LLLT and Infrared",
};

const conflictGroups = (conflicts: readonly ShockwaveEmsConflict[]) =>
  GROUPS.filter((g) => conflicts.some((c) => c.modalities.some((m) => groupOf(m.modality) === g)));

const where = (c: ShockwaveEmsConflict) => conflictGroups([c]).map((g) => {
  const parts = c.modalities
    .filter((m) => groupOf(m.modality) === g)
    .map((m) => `${m.modality} on ${m.regions.join(", ")}`);
  return parts.length === 2 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}).join("; and ");

const restriction = (conflicts: readonly ShockwaveEmsConflict[], period: "day" | "visit") =>
  conflictGroups(conflicts)
    .map((g) => `Only one of ${GROUP_NAMES[g]} can be used on the same region on the same ${period} (TREAT-09).`)
    .join(" ");

/** Refusal for a new Treatment Plan day that has two or more restricted modalities on the same region. */
export function shockwaveEmsPlanRefusal(day: string, c: ShockwaveEmsConflict): string {
  noteTitsRule("TREAT-09");
  return `${day} has ${where(c)}. ${restriction([c], "day")} Keep only one of them on that region, or put them on different regions or different days. Nothing was saved.`;
}

/** Refusal for a block fill whose saved Treatment Plan has a TREAT-09 conflict on a visit. */
export function shockwaveEmsBlockRefusal(conflicts: readonly ShockwaveEmsVisitConflict[]): string {
  noteTitsRule("TREAT-09");
  const grouped = new Map<string, string[]>();
  for (const c of conflicts) {
    const label = where(c.conflict);
    grouped.set(label, [...(grouped.get(label) ?? []), c.date_us]);
  }
  const details = [...grouped].map(([label, dates]) => `${label} on the same day (${dates.join(", ")})`).join("; ");
  return `This Treatment Plan has ${details}. ${restriction(conflicts.map((c) => c.conflict), "visit")} Fix the Treatment Plan so they are on different regions or different days, then try again. Nothing was saved.`;
}
