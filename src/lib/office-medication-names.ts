"use client";

/**
 * This office's own medication names, read from notes already saved.
 *
 * Two read-only sources, merged (the copy on this computer wins per note):
 *   1. The notes saved on this computer (the same cache the rest of the app reads).
 *      That cache keeps only recent notes, so older ones can be missing.
 *   2. The cloud: only the notes that used a macro with a medication question
 *      (a small slice of all notes), read with SELECT only. Nothing is written
 *      or sent anywhere else, and nothing new is stored.
 * Recomputed at most once every five minutes.
 */
import { loadEncounterNoteRecords } from "@/lib/encounter-notes";
import { collectOfficeMedicationNames, medicationMacroIds, mergeNoteSources, type MedicationNoteLike } from "@/lib/medication-suggest";
import { loadMacroLibrary } from "@/lib/macro-templates";

type NoteWithId = MedicationNoteLike & { id: string };

let cache: { at: number; names: string[] } | null = null;
let inflight: Promise<string[]> | null = null;
const FRESH_MS = 5 * 60_000;

function localNotes(): NoteWithId[] {
  try {
    return loadEncounterNoteRecords() as unknown as NoteWithId[];
  } catch {
    return [];
  }
}

/** Cloud notes that used one of these macros. Null when the cloud can't be asked. */
async function cloudNotesWithMacros(macroIds: string[]): Promise<NoteWithId[] | null> {
  if (!macroIds.length) return [];
  try {
    const { getSupabaseBrowserClient } = await import("@/lib/supabase-browser");
    const { getActiveWorkspaceIdSync } = await import("@/lib/workspace-storage");
    const supabase = getSupabaseBrowserClient();
    const workspaceId = getActiveWorkspaceIdSync();
    if (!supabase || !workspaceId) return null;
    const byId = new Map<string, NoteWithId>();
    for (const macroId of macroIds) {
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from("encounter_notes")
          .select("id, macro_runs")
          .eq("workspace_id", workspaceId)
          .contains("macro_runs", [{ macroId }])
          .range(from, from + pageSize - 1);
        if (error) return null;
        const rows = (data ?? []) as Array<{ id: string; macro_runs: unknown }>;
        for (const row of rows) {
          if (typeof row.id === "string") byId.set(row.id, { id: row.id, macroRuns: Array.isArray(row.macro_runs) ? (row.macro_runs as NoteWithId["macroRuns"]) : [] });
        }
        if (rows.length < pageSize) break;
      }
    }
    return [...byId.values()];
  } catch {
    return null;
  }
}

/** Names from the notes on this computer only (instant, may miss older notes). */
export function getOfficeMedicationNames(): string[] {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.names;
  try {
    return collectOfficeMedicationNames(localNotes(), loadMacroLibrary().templates);
  } catch {
    return [];
  }
}

/** Names from every saved note, cloud included. Falls back to this computer's notes. */
export async function loadOfficeMedicationNames(): Promise<string[]> {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.names;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const macros = loadMacroLibrary().templates;
      const cloud = await cloudNotesWithMacros(medicationMacroIds(macros));
      const local = localNotes();
      const names = collectOfficeMedicationNames(cloud ? mergeNoteSources(cloud, local) : local, macros);
      if (cloud) cache = { at: Date.now(), names };
      return names;
    } catch {
      return getOfficeMedicationNames();
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
