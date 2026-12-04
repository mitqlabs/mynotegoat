/**
 * How a treatment-plan region becomes Plan-section lines on an encounter.
 *
 * Same treatments on both sides → one "Bilateral Shoulders: …" line.
 * Different left/right lists → two singular lines ("Left Shoulder:",
 * "Right Shoulder:"). A single-side pick stays "Right Shoulder:".
 *
 * A leftover Left/Right answer from before the region was switched to
 * separately mode must never be written onto a both-sides or plural line.
 */
import {
  formatMacroAnswerValue,
  renderMacroTemplateWithPromptSpans,
  type MacroAnswerMap,
  type MacroQuestion,
} from "@/lib/macro-templates";
import type { WeekdayRegion } from "@/lib/treatment-plans";

export type PlanRegionSide = "both" | "left" | "right";

export type PlanRegionFillGroup = {
  side: PlanRegionSide;
  treatments: string[];
  /** Answers ready to render, with laterality already corrected. */
  answers: MacroAnswerMap;
  /** Pluralise the region name (Shoulder → Shoulders). */
  isBilateral: boolean;
  /** The laterality pill should read "Bilateral" (do not strip it). */
  writeBilateralWord: boolean;
  lateralityQuestionId?: string;
};

/** True for the macro question that asks which side (LEFT/RIGHT, Side…). */
export function isLateralityQuestionLabel(label: string): boolean {
  const text = label.toLowerCase();
  return (
    /\blateral/.test(text) ||
    /\bside\b/.test(text) ||
    (/\bleft\b/.test(text) && /\bright\b/.test(text))
  );
}

export function findLateralityQuestion<T extends { label: string; options?: string[] }>(
  questions: T[],
): T | undefined {
  return questions.find((question) => isLateralityQuestionLabel(question.label));
}

const LATERALITY_VALUE =
  /^(left|right|lt\.?|rt\.?|l|r|bilateral|bl|b\/l|left\s*\/\s*right(?:\s+separately)?)$/i;

export function isLateralityAnswerValue(value: string): boolean {
  return LATERALITY_VALUE.test(value.trim());
}

export function isBilateralLateralityValue(value: string): boolean {
  return /^(bilateral|bl|b\/l)$/i.test(value.trim());
}

/**
 * The wording to answer the side question with. Prefers an option the office
 * actually configured ("Bilateral", "BL", "Left"), so the note reads in
 * their own words; falls back to plain text when they never added one.
 */
export function lateralityAnswerFor(side: PlanRegionSide, options: string[]): string {
  const match = (test: RegExp) => options.find((option) => test.test(option.trim()));
  if (side === "left") return match(/^left\b|^l$|^\(l\)$/i) ?? "Left";
  if (side === "right") return match(/^right\b|^r$|^\(r\)$/i) ?? "Right";
  return match(/^bilateral\b|^bl$|^\(bl\)$|^b\/l$/i) ?? "Bilateral";
}

/**
 * Drop laterality-only answers (Left, Right, Bilateral, …) from a region's
 * saved answers. Used when the region is in left/right separately mode, so a
 * leftover single-mode pick is not copied onto the next day or into the note.
 */
export function withoutLateralityAnswers(
  answers: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!answers) return undefined;
  const out: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(answers)) {
    const meaningful = values.filter((value) => !isLateralityAnswerValue(value));
    if (meaningful.length) out[key] = [...meaningful];
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Drop an unanswered prompt pill from rendered macro text.
 *
 * Used when a bilateral line has no side word to state (the older
 * "leave unpicked" path). Left in place, the empty pill renders as a
 * stray blank the user has to delete by hand.
 */
export function removeEmptyPromptSpan(html: string, promptId: string): string {
  if (!promptId) return html;
  const id = promptId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html
    .replace(
      new RegExp(
        `<span class="macro-prompt"[^>]*data-prompt-id="${id}"[^>]*>(?:&nbsp;|\\s)*</span>`,
        "g",
      ),
      "",
    )
    .replace(/ {2,}/g, " ")
    .replace(/(<p>|<div>|^)\s+/g, "$1")
    .replace(/\s+:/g, ":");
}

/** Nouns whose plural isn't just "+s". Small on purpose — body parts. */
const IRREGULAR_PLURALS: Record<string, string> = {
  foot: "feet",
  hand: "hands",
  thumb: "thumbs",
  calf: "calves",
  vertebra: "vertebrae",
};

export function pluralizeWord(word: string): string {
  const lower = word.toLowerCase();
  const irregular = IRREGULAR_PLURALS[lower];
  const plural = irregular ?? (/(s|x|z|ch|sh)$/i.test(lower) ? `${lower}es` : `${lower}s`);
  if (word === word.toUpperCase()) return plural.toUpperCase();
  if (word[0] === word[0]?.toUpperCase()) return plural.charAt(0).toUpperCase() + plural.slice(1);
  return plural;
}

/** "Knee" → "Knees", "Ankle/Foot" → "Ankles/Feet". */
export function pluralizeRegionName(name: string): string {
  return name.replace(/[A-Za-z]+/g, (word) => (word.length <= 2 ? word : pluralizeWord(word)));
}

/**
 * When a plan day is bilateral, the region's own name is pluralised
 * wherever it appears in the rendered text — "Ankle/Foot" becomes
 * "Ankles/Feet". Only the words of the region's own name are touched,
 * only outside HTML tags.
 */
export function pluralizeRegionInHtml(html: string, regionName: string): string {
  const words = regionName
    .split(/[^A-Za-z]+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 2);
  if (words.length === 0) return html;
  return html
    .split(/(<[^>]*>)/)
    .map((segment) => {
      if (segment.startsWith("<")) return segment;
      let out = segment;
      for (const word of words) {
        out = out.replace(
          new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"),
          (match) => pluralizeWord(match),
        );
      }
      return out;
    })
    .join("");
}

function copyAnswers(answers: Record<string, string[]> | undefined): MacroAnswerMap {
  const out: MacroAnswerMap = {};
  if (!answers) return out;
  for (const [key, values] of Object.entries(answers)) {
    out[key] = [...values];
  }
  return out;
}

function sameBothSides(left: string[], right: string[]): boolean {
  return (
    left.length > 0 &&
    left.length === right.length &&
    left.every((treatment) => right.includes(treatment))
  );
}

/**
 * The line groups a region will produce, with laterality already corrected.
 * Shared by the encounter plan fill (and its tests) so a stale "Right"
 * can never prefix a both-sides or plural line.
 */
export function planRegionFillGroups(
  region: WeekdayRegion,
  questions: Array<Pick<MacroQuestion, "id" | "label" | "options" | "linksCharges">>,
): PlanRegionFillGroup[] {
  const lateralityQuestion = findLateralityQuestion(questions);
  const left = region.sideTreatments?.left ?? [];
  const right = region.sideTreatments?.right ?? [];
  const groups: Array<{ side: PlanRegionSide; treatments: string[] }> = sameBothSides(left, right)
    ? [{ side: "both", treatments: left }]
    : (
        [
          { side: "both" as const, treatments: region.treatments },
          { side: "left" as const, treatments: left },
          { side: "right" as const, treatments: right },
        ] as const
      ).filter(
        (group, index) =>
          group.treatments.length > 0 || (index === 0 && !region.sideTreatments),
      );

  const treatmentsQuestion =
    questions.find((question) => question.linksCharges) ??
    questions.find((question) => (question.options?.length ?? 0) > 0);

  return groups.map((group) => {
    const answers = copyAnswers(region.answers);
    if (treatmentsQuestion) {
      const optionOrder = new Map((treatmentsQuestion.options ?? []).map((opt, i) => [opt, i]));
      answers[treatmentsQuestion.id] = [...group.treatments].sort((a, b) => {
        const ai = optionOrder.has(a) ? (optionOrder.get(a) as number) : Number.MAX_SAFE_INTEGER;
        const bi = optionOrder.has(b) ? (optionOrder.get(b) as number) : Number.MAX_SAFE_INTEGER;
        return ai - bi;
      });
    }

    let isBilateral = false;
    let writeBilateralWord = false;
    if (lateralityQuestion) {
      if (region.sideTreatments) {
        // Separately mode decides the side from the row, never from a leftover pick.
        if (group.side === "both") {
          answers[lateralityQuestion.id] = [
            lateralityAnswerFor("both", lateralityQuestion.options ?? []),
          ];
          isBilateral = true;
          writeBilateralWord = true;
        } else {
          answers[lateralityQuestion.id] = [
            lateralityAnswerFor(group.side, lateralityQuestion.options ?? []),
          ];
        }
      } else {
        const picked = answers[lateralityQuestion.id];
        const unpicked = !picked || (Array.isArray(picked) && picked.length === 0) || picked === "";
        isBilateral = group.side === "both" && unpicked;
      }
    }

    return {
      side: group.side,
      treatments: group.treatments,
      answers,
      isBilateral,
      writeBilateralWord,
      lateralityQuestionId: lateralityQuestion?.id,
    };
  });
}

/** Render one fill group the same way the encounter Plan section does. */
export function renderPlanRegionLine(
  body: string,
  group: PlanRegionFillGroup,
  regionName: string,
  runId = "run",
): string {
  const rendered = renderMacroTemplateWithPromptSpans(body, group.answers, {}, runId);
  if (!group.isBilateral) return rendered;
  const pluralized = pluralizeRegionInHtml(rendered, regionName);
  if (group.writeBilateralWord) return pluralized;
  return removeEmptyPromptSpan(pluralized, group.lateralityQuestionId ?? "");
}

/** Visible text of a rendered line, for tests and previews. */
export function planRegionLineText(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

type PlanRegionFillGroupsQuestions = Array<
  Pick<MacroQuestion, "id" | "label" | "options" | "linksCharges">
>;

export function planRegionLineTexts(
  region: WeekdayRegion,
  input: { buttonName: string; body: string; questions: PlanRegionFillGroupsQuestions },
): string[] {
  return planRegionFillGroups(region, input.questions).map((group) =>
    planRegionLineText(renderPlanRegionLine(input.body, group, input.buttonName)),
  );
}

/** Exposed so Inserted Macro Inputs / edit-macro can pluralise a Bilateral pick. */
export function maybePluralizeForLaterality(
  html: string,
  answers: MacroAnswerMap,
  questions: Array<Pick<MacroQuestion, "id" | "label">>,
  regionName: string,
): string {
  const lateralityQuestion = findLateralityQuestion(questions);
  if (!lateralityQuestion) return html;
  const value = formatMacroAnswerValue(answers[lateralityQuestion.id]);
  if (!isBilateralLateralityValue(value)) return html;
  return pluralizeRegionInHtml(html, regionName);
}
