"use client";

/**
 * This office's own medication names, read from notes already saved on this
 * computer (the same cache the rest of the app reads). Read-only: nothing is
 * written or sent anywhere. Recomputed at most once a minute.
 */
import { loadEncounterNoteRecords } from "@/lib/encounter-notes";
import { collectOfficeMedicationNames } from "@/lib/medication-suggest";
import { loadMacroLibrary } from "@/lib/macro-templates";

let cache: { at: number; names: string[] } | null = null;

export function getOfficeMedicationNames(): string[] {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return cache.names;
  let names: string[] = [];
  try {
    names = collectOfficeMedicationNames(loadEncounterNoteRecords(), loadMacroLibrary().templates);
  } catch {
    names = [];
  }
  cache = { at: now, names };
  return names;
}
