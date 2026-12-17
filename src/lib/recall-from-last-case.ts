/**
 * "Recall From Last Case" (SOAP Objective).
 *
 * For a patient who has another case, find the MOST RECENT other case and
 * read that case's latest saved Medical Hx, Family Hx, Medications and
 * Surgeries from its Objective history (the "Medical & Family HX" macro and
 * close equivalents). Vitals are never read. Pure helpers only: nothing here
 * saves, and the old case is only ever read.
 */
import {
  dobKey,
  groupPatientCases,
  nameKey,
  recencyTimestamp,
  type FolderCaseInput,
} from "@/lib/patient-folders";
import {
  formatMacroAnswerValue,
  renderMacroPromptSpan,
  renderMacroTemplateWithPromptSpans,
  type MacroAnswerMap,
  type MacroAnswerValue,
} from "@/lib/macro-templates";

export type RecallFieldId = "medicalHx" | "familyHx" | "medications" | "surgeries";

export const RECALL_FIELDS: { id: RecallFieldId; label: string }[] = [
  { id: "medicalHx", label: "Medical Hx" },
  { id: "familyHx", label: "Family Hx" },
  { id: "medications", label: "Medications" },
  { id: "surgeries", label: "Surgeries" },
];

export interface RecallCaseInput extends FolderCaseInput {
  deleted?: boolean;
  relatedCases?: { patientId: string }[];
}

export interface RecallRunInput {
  id: string;
  section: string;
  macroId: string;
  macroName: string;
  body: string;
  answers: Record<string, MacroAnswerValue>;
  generatedText?: string;
  updatedAt?: string;
}

export interface RecallNoteInput {
  id: string;
  patientId: string;
  encounterDate: string;
  updatedAt: string;
  soap: Record<string, string>;
  macroRuns?: RecallRunInput[];
}

export interface RecallItem {
  field: RecallFieldId;
  label: string;
  value: string;
  /** The old note and macro run the value came from. */
  noteId: string;
  noteDate: string;
  runId: string;
  macroId: string;
  macroName: string;
  promptId: string;
}

export interface RecallSource {
  caseId: string;
  caseLabel: string;
  items: RecallItem[];
}

function caseStamp(row: FolderCaseInput): number {
  return recencyTimestamp(row.dateOfLoss) ?? recencyTimestamp(row.createdAt) ?? recencyTimestamp(row.lastUpdate) ?? 0;
}

/**
 * The patient's other cases: the same person by the patient-folder rule
 * (same name and date of birth), plus cases linked under Related Cases in
 * either direction. Deleted cases are left out.
 */
export function otherCasesOfPatient<T extends RecallCaseInput>(currentId: string, all: readonly T[]): T[] {
  const live = all.filter((row) => !row.deleted);
  const current = live.find((row) => row.id === currentId);
  if (!current) return [];
  const ids = new Set<string>();
  if (dobKey(current.dob) && nameKey(current.fullName)) {
    const grouping = groupPatientCases(
      live.map((row) => ({ id: row.id, fullName: row.fullName, dob: row.dob, phone: row.phone, address: row.address })),
    );
    const folder = grouping.folders.find((item) => item.caseIds.includes(currentId));
    folder?.caseIds.forEach((id) => ids.add(id));
  }
  (current.relatedCases ?? []).forEach((entry) => ids.add(entry.patientId));
  live.forEach((row) => {
    if ((row.relatedCases ?? []).some((entry) => entry.patientId === currentId)) ids.add(row.id);
  });
  ids.delete(currentId);
  return live.filter((row) => ids.has(row.id));
}

/** The most recent other case (latest Date of Injury, then created date). */
export function mostRecentOtherCase<T extends RecallCaseInput>(currentId: string, all: readonly T[]): T | null {
  const others = otherCasesOfPatient(currentId, all);
  if (others.length === 0) return null;
  return [...others].sort((a, b) => caseStamp(b) - caseStamp(a) || b.id.localeCompare(a.id))[0];
}

function visitStamp(raw: string): number {
  return recencyTimestamp(raw) ?? 0;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Which recall field a macro question holds, from its id and label. */
export function recallFieldForPrompt(promptId: string, label = ""): RecallFieldId | null {
  const text = `${promptId} ${label}`.toLowerCase().replace(/[_-]+/g, " ");
  if (/vital|blood pressure|height|weight|heart rate/.test(text)) return null;
  if (/device|implant/.test(text)) return null;
  // "Were medications prescribed?" (MVC HX) is about the accident, not the meds list.
  if (/prescribed/.test(text)) return null;
  if (/surg/.test(text)) return "surgeries";
  if (/medic/.test(text)) return "medications";
  if (/family/.test(text)) return "familyHx";
  if (/illness|medical (hx|history)|past medical|diagnos|medical condition|health condition/.test(text)) return "medicalHx";
  return null;
}

function promptIdsInBody(body: string): string[] {
  const ids: string[] = [];
  for (const m of body.matchAll(/\[\[\s*([a-zA-Z0-9_-]+)\s*\]\]/g)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

/** The answer as it is saved in the note's pill, if the pill is still there. */
function pillText(html: string | undefined, runId: string, promptId: string): string | null {
  if (!html) return null;
  const re = new RegExp(
    `<span[^>]*data-macro-run-id=["']${escapeRegExp(runId)}["'][^>]*data-prompt-id=["']${escapeRegExp(promptId)}["'][^>]*>([\\s\\S]*?)</span>`,
    "i",
  );
  const m = re.exec(html);
  if (!m) {
    const re2 = new RegExp(
      `<span[^>]*data-prompt-id=["']${escapeRegExp(promptId)}["'][^>]*data-macro-run-id=["']${escapeRegExp(runId)}["'][^>]*>([\\s\\S]*?)</span>`,
      "i",
    );
    const m2 = re2.exec(html);
    return m2 ? stripTags(m2[1]) : null;
  }
  return stripTags(m[1]);
}

function isBlankAnswer(value: string): boolean {
  const v = value.trim();
  return !v || /^\[\[.*\]\]$/.test(v) || /^_+$/.test(v);
}

interface FoundValue {
  value: string;
  runId: string;
  macroId: string;
  macroName: string;
  promptId: string;
}

/** Values for the four fields found in one note's Objective. */
export function recallValuesInNote(note: RecallNoteInput): Partial<Record<RecallFieldId, FoundValue>> {
  const out: Partial<Record<RecallFieldId, FoundValue>> = {};
  const runs = (note.macroRuns ?? []).filter((run) => run.section === "objective");
  for (const run of runs) {
    if (/vitals/i.test(run.macroName)) continue;
    const ids = new Set([...promptIdsInBody(run.body ?? ""), ...Object.keys(run.answers ?? {})]);
    for (const promptId of ids) {
      const field = recallFieldForPrompt(promptId);
      if (!field || out[field]) continue;
      const fromPill = pillText(note.soap?.objective, run.id, promptId);
      const value = fromPill ?? formatMacroAnswerValue(run.answers?.[promptId]);
      if (isBlankAnswer(value)) continue;
      out[field] = { value: value.trim(), runId: run.id, macroId: run.macroId, macroName: run.macroName, promptId };
    }
  }
  return out;
}

/**
 * Latest saved value of each field across the source case's notes, newest
 * visit first. A field missing from the newest note falls back to the most
 * recent older note of that case that has it.
 */
export function latestRecallItems(notes: readonly RecallNoteInput[], caseId: string): RecallItem[] {
  const ordered = notes
    .filter((note) => note.patientId === caseId)
    .sort((a, b) => visitStamp(b.encounterDate) - visitStamp(a.encounterDate) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  const found = new Map<RecallFieldId, RecallItem>();
  for (const note of ordered) {
    const values = recallValuesInNote(note);
    for (const { id, label } of RECALL_FIELDS) {
      const v = values[id];
      if (!v || found.has(id)) continue;
      found.set(id, { field: id, label, noteId: note.id, noteDate: note.encounterDate, ...v });
    }
    if (found.size === RECALL_FIELDS.length) break;
  }
  return RECALL_FIELDS.map(({ id }) => found.get(id)).filter((item): item is RecallItem => Boolean(item));
}

export function caseShortLabel(row: { dateOfLoss?: string; isCashPatient?: boolean }): string {
  if (row.isCashPatient) return "Cash Case";
  return row.dateOfLoss ? `Date of Injury ${row.dateOfLoss}` : "Earlier Case";
}

function promptSpanRe(runId: string, promptId: string): RegExp {
  return new RegExp(
    `(<span[^>]*data-macro-run-id=["']${escapeRegExp(runId)}["'][^>]*data-prompt-id=["']${escapeRegExp(promptId)}["'][^>]*>)[\\s\\S]*?(</span>)`,
    "i",
  );
}

export interface RecallApplyResult {
  objective: string;
  /** Existing runs whose answers change. */
  updatedRuns: { id: string; answers: MacroAnswerMap; generatedText: string }[];
  /** New runs to add (a history macro brought over from the last case). */
  newRuns: RecallRunInput[];
  applied: RecallFieldId[];
}

/**
 * Fill the checked items into the current note's Objective.
 * - If the current Objective already has that question's pill, the pill gets the value.
 * - Otherwise the history macro from the last case is added at the end of
 *   Objective, with only the checked answers filled in (the others stay blank
 *   for the user to answer).
 * Returns the new Objective and run changes; the caller saves them on the
 * CURRENT note only.
 */
export function applyRecallToObjective(
  current: RecallNoteInput,
  sourceNotes: readonly RecallNoteInput[],
  items: readonly RecallItem[],
  context: Record<string, string> = {},
  newRunId: () => string = () => `recall-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
): RecallApplyResult {
  let objective = current.soap.objective ?? "";
  const runs = (current.macroRuns ?? []).filter((run) => run.section === "objective");
  const updated = new Map<string, { id: string; answers: MacroAnswerMap; generatedText: string }>();
  const newRuns: RecallRunInput[] = [];
  const applied: RecallFieldId[] = [];
  const toInsert = new Map<string, { source: RecallRunInput; answers: MacroAnswerMap }>();

  for (const item of items) {
    // 1. An existing pill for this question in the current Objective.
    let placed = false;
    for (const run of runs) {
      const re = promptSpanRe(run.id, item.promptId);
      if (!re.test(objective)) continue;
      objective = objective.replace(re, (_m, open: string, close: string) => `${open}${escapeHtml(item.value)}${close}`);
      const prev = updated.get(run.id);
      updated.set(run.id, {
        id: run.id,
        answers: { ...(prev?.answers ?? run.answers ?? {}), [item.promptId]: item.value },
        generatedText: objective,
      });
      placed = true;
      break;
    }
    if (placed) {
      applied.push(item.field);
      continue;
    }
    // 2. Otherwise bring the history macro over from the last case.
    const sourceNote = sourceNotes.find((note) => note.id === item.noteId);
    const sourceRun = sourceNote?.macroRuns?.find((run) => run.id === item.runId);
    if (!sourceRun) continue;
    // One copy of the history macro, even when fields came from different notes of the last case.
    const key = sourceRun.macroId || `${item.noteId}:${item.runId}`;
    const entry = toInsert.get(key) ?? { source: sourceRun, answers: {} };
    entry.answers[item.promptId] = item.value;
    toInsert.set(key, entry);
    applied.push(item.field);
  }

  const stamp = new Date().toISOString();
  for (const { source, answers } of toInsert.values()) {
    const id = newRunId();
    const html = renderMacroTemplateWithPromptSpans(source.body, answers, context, id);
    if (!html.trim()) continue;
    objective = objective.trim() ? `${objective}${html}` : html;
    newRuns.push({
      id,
      section: "objective",
      macroId: source.macroId,
      macroName: source.macroName,
      body: source.body,
      answers,
      generatedText: html,
      updatedAt: stamp,
    });
  }
  for (const run of updated.values()) run.generatedText = objective;
  return { objective, updatedRuns: [...updated.values()], newRuns, applied };
}

export { renderMacroPromptSpan };
