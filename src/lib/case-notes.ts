/**
 * Per-patient free-form Case Notes, shared across the patient page and the
 * encounter workspace so the two boxes mirror each other. One blob:
 * { [patientId]: notesText }, dual-written to the "tasks" KV namespace.
 *
 * Seeded lazily from the legacy patient.matrix.notes: until a patient's note
 * is edited through this store, getCaseNote returns null and callers fall back
 * to the matrix value, so nothing looks empty after the switch.
 */

import { loadCaseNoteEntries } from "@/lib/case-note-entries";
import { stripDatedNoteCopies } from "@/lib/legacy-case-notes";

const STORAGE_KEY = "casemate.case-notes.v1";
export const STORAGE_KEY_CASE_NOTES = STORAGE_KEY;

type CaseNotesMap = Record<string, string>;

function load(): CaseNotesMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as CaseNotesMap) : {};
  } catch {
    return {};
  }
}

function save(map: CaseNotesMap) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(STORAGE_KEY, "tasks", map));
}

/** Returns the stored note, or null if this patient has no entry yet. */
export function getCaseNote(patientId: string): string | null {
  const key = patientId.trim();
  if (!key) return null;
  const map = load();
  return Object.prototype.hasOwnProperty.call(map, key) ? String(map[key] ?? "") : null;
}

export function setCaseNote(patientId: string, notes: string) {
  const key = patientId.trim();
  if (!key) return;
  const map = load();
  map[key] = notes;
  save(map);
}

/**
 * Earlier Notes as the case page should show and save them: the stored
 * free-form text (or the matrix seed), with exact copies of this patient's
 * dated log lines removed. Does not rewrite storage.
 */
export function readCleanLegacyNotes(patientId: string, seed = ""): string {
  const key = patientId.trim();
  const stored = getCaseNote(key);
  const raw = stored !== null ? stored : seed;
  if (typeof window === "undefined") return raw;
  const entries = loadCaseNoteEntries().filter((entry) => entry.patientId === key);
  return stripDatedNoteCopies(raw, entries, key);
}

/** Clean a candidate Earlier Notes value with this patient's current and prior dated-entry copies. */
export function cleanLegacyNotesText(patientId: string, text: string): string {
  const key = patientId.trim();
  if (!key || typeof window === "undefined") return text;
  const entries = loadCaseNoteEntries().filter((entry) => entry.patientId === key);
  return stripDatedNoteCopies(text, entries, key);
}

/**
 * After a user edits a dated note, drop that previous version's exact copies
 * from stored Earlier Notes. Does nothing on load. If this patient has no
 * stored Earlier Notes yet, read-time cleanup still hides the copies.
 */
export function retireLegacyCopiesOfEntry(patientId: string, entry: { patientId?: string; date: string; text: string; author?: string; priorCopies?: string[] }): void {
  const key = patientId.trim();
  if (!key) return;
  const stored = getCaseNote(key);
  if (stored === null) return;
  const next = stripDatedNoteCopies(stored, [entry], key);
  if (next === stored) return;
  setCaseNote(key, next);
}
