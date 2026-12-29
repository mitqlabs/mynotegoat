import type { EncounterNoteRecord } from "@/lib/encounter-notes";

/**
 * Notes whose full SOAP + macro runs this tab has actually held.
 * Used by the save guard so an empty copy never loaded here can't overwrite
 * a stored note.
 */
export const fullyLoadedNoteIds = new Set<string>();

/** Exact objects converted from a full SELECT, never from cache or realtime. */
const directCloudRows = new WeakSet<object>();

export function markDirectCloudNote(note: EncounterNoteRecord): EncounterNoteRecord {
  directCloudRows.add(note);
  return note;
}

export function isDirectCloudNote(note: EncounterNoteRecord): boolean {
  return directCloudRows.has(note);
}

export function noteTextIsEmpty(n: Pick<EncounterNoteRecord, "soap" | "macroRuns">): boolean {
  const soap = n.soap ?? { subjective: "", objective: "", assessment: "", plan: "" };
  const blank = (v: unknown) => typeof v !== "string" || v.replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").trim().length === 0;
  return (
    blank(soap.subjective) &&
    blank(soap.objective) &&
    blank(soap.assessment) &&
    blank(soap.plan) &&
    (!Array.isArray(n.macroRuns) || n.macroRuns.length === 0)
  );
}

/** An empty hydrated copy that this tab never actually loaded. */
export function isUnverifiedEmptyNote(n: EncounterNoteRecord): boolean {
  return n.soapHydrated !== false && !fullyLoadedNoteIds.has(n.id) && noteTextIsEmpty(n);
}
