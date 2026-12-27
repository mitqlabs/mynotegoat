/**
 * Regular Office Visits after an exam: when the copied Assessment is an
 * exam-only / imaging Assessment ("No Further Imaging", "MRI Necessary",
 * imaging review, ...), the Office Visit gets the office's Progress
 * Assessment macro (e.g. "Progress slow but steady.") instead, rendered
 * exactly like NoteGoat inserts that macro (answer inside a macro-prompt
 * chip + a macro run record).
 *
 * Pure, zero I/O.
 */
import { classifyVisitKind, htmlToPlainText } from "@/lib/encounter-copy-forward";
import { createEncounterMacroRunId, type EncounterMacroRunRecord } from "@/lib/encounter-notes";
import {
  renderMacroTemplateWithPromptSpans,
  type MacroLibraryConfig,
  type MacroTemplate,
} from "@/lib/macro-templates";

const EXAM_ONLY_ASSESSMENT: RegExp[] = [
  /no further imaging/i,
  /further imaging is not (?:needed|deemed necessary)/i,
  /\bMRI(?:'s|s)?\s+Necessary\b/i,
  /advanced imaging is being ordered/i,
  /\bX-?Ray Imaging Necessary\b/i,
  /\bX-?Ray(?:'s|s)?\s+Necessary\b/i,
  // NOTE-04: "Patient declined x-rays" is an Initial Exam line too.
  /\bdeclined\b[^.]{0,30}\bx-?rays?\b/i,
  /\bx-?rays?\b[^.]{0,30}\bdeclined\b/i,
  /\bMRI Review(?:ed)?\b/i,
  /I have reviewed the (?:MRI|x-ray) reports?/i,
  /need for further advanced imaging will be considered/i,
];

export function isExamOnlyAssessment(assessmentHtml: string): boolean {
  const plain = htmlToPlainText(assessmentHtml ?? "");
  if (!plain) return false;
  return EXAM_ONLY_ASSESSMENT.some((re) => re.test(plain));
}

export function findProgressAssessmentMacro(library: MacroLibraryConfig | null | undefined): MacroTemplate | null {
  const list = (library?.templates ?? []).filter((t) => t.section === "assessment" && t.active !== false);
  return (
    list.find((t) => /^progress$/i.test(t.buttonName.trim())) ??
    list.find(
      (t) =>
        /\bprogress\b/i.test(t.buttonName) &&
        (t.questions ?? []).some((q) => (q.options ?? []).some((o) => /slow but steady/i.test(o))),
    ) ??
    null
  );
}

export interface ProgressAssessment {
  html: string;
  run: EncounterMacroRunRecord;
  macroName: string;
  answer: string;
  source: "office" | "built_in";
}

const BUILT_IN_PROGRESS: MacroTemplate = {
  id: "macro-assessment-progress",
  section: "assessment",
  buttonName: "Progress",
  body: "<p>[[progress]]</p>",
  questions: [{ id: "progress", label: "Progress", options: ["Progress slow but steady."], multiSelect: false }],
  active: true,
};

export function buildProgressAssessment(
  library: MacroLibraryConfig | null | undefined,
  nowIso = new Date().toISOString(),
): ProgressAssessment {
  const office = findProgressAssessmentMacro(library);
  const macro = office ?? BUILT_IN_PROGRESS;
  const answers: Record<string, string> = {};
  for (const q of macro.questions ?? []) {
    const opts = q.options ?? [];
    answers[q.id] = opts.find((o) => /slow but steady/i.test(o)) ?? opts[0] ?? "Progress slow but steady.";
  }
  const runId = createEncounterMacroRunId();
  const html = renderMacroTemplateWithPromptSpans(macro.body, answers, {}, runId);
  const firstQ = (macro.questions ?? [])[0];
  return {
    html,
    run: {
      id: runId,
      section: "assessment",
      macroId: macro.id,
      macroName: macro.buttonName,
      body: macro.body,
      answers: { ...answers },
      generatedText: html,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    macroName: macro.buttonName,
    answer: firstQ ? answers[firstQ.id] : htmlToPlainText(html),
    source: office ? "office" : "built_in",
  };
}

/**
 * True when a Treatment Plan fill / copy into targetAppointmentType should
 * swap an exam-only Assessment for the Progress macro.
 */
export function shouldUseProgressAssessment(
  assessmentHtml: string,
  targetAppointmentType: string | null | undefined,
): boolean {
  if (targetAppointmentType == null) return false;
  if (classifyVisitKind(targetAppointmentType) !== "regular_visit") return false;
  return isExamOnlyAssessment(assessmentHtml);
}
