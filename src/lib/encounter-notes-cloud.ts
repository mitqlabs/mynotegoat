"use client";

/**
 * Encounter Notes Cloud — Phase 3 table-backed CRUD.
 * SOAP sections, macro runs, diagnoses, and charges stored as JSONB.
 */

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { getActiveWorkspaceIdSync } from "@/lib/workspace-storage";
import { reportCloudWriteError } from "@/lib/storage-sync-interceptor";
import {
  resolveValidatedWorkspaceId as resolveValidatedWorkspaceIdShared,
  withLockStealRetry,
} from "@/lib/cloud-auth";
import type { EncounterNoteRecord } from "@/lib/encounter-notes";

interface EncounterNoteRow {
  id: string;
  workspace_id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  start_time: string;
  soap: Record<string, string>;
  macro_runs: unknown[];
  diagnoses: unknown[];
  charges: unknown[];
  signed: boolean;
  signed_at: string;
  created_at_record: string;
  updated_at_record: string;
}

export function noteToRow(note: EncounterNoteRecord, workspaceId: string): EncounterNoteRow {
  return {
    id: note.id,
    workspace_id: workspaceId,
    patient_id: note.patientId ?? "",
    patient_name: note.patientName ?? "",
    provider: note.provider ?? "",
    appointment_type: note.appointmentType ?? "",
    encounter_date: note.encounterDate ?? "",
    start_time: note.startTime ?? "",
    soap: note.soap ?? { subjective: "", objective: "", assessment: "", plan: "" },
    macro_runs: note.macroRuns ?? [],
    diagnoses: note.diagnoses ?? [],
    charges: note.charges ?? [],
    signed: note.signed ?? false,
    signed_at: note.signedAt ?? "",
    created_at_record: note.createdAt ?? "",
    updated_at_record: note.updatedAt ?? "",
  };
}

export function rowToNote(row: EncounterNoteRow): EncounterNoteRecord {
  const soap = (row.soap && typeof row.soap === "object")
    ? row.soap as Record<string, string>
    : { subjective: "", objective: "", assessment: "", plan: "" };
  return {
    id: row.id,
    patientId: row.patient_id ?? "",
    patientName: row.patient_name ?? "",
    provider: row.provider ?? "",
    appointmentType: row.appointment_type ?? "",
    encounterDate: row.encounter_date ?? "",
    startTime: row.start_time ?? "",
    soap: {
      subjective: soap.subjective ?? "",
      objective: soap.objective ?? "",
      assessment: soap.assessment ?? "",
      plan: soap.plan ?? "",
    },
    macroRuns: Array.isArray(row.macro_runs) ? row.macro_runs as EncounterNoteRecord["macroRuns"] : [],
    diagnoses: Array.isArray(row.diagnoses) ? row.diagnoses as EncounterNoteRecord["diagnoses"] : [],
    charges: Array.isArray(row.charges) ? row.charges as EncounterNoteRecord["charges"] : [],
    signed: row.signed ?? false,
    signedAt: row.signed_at ?? "",
    createdAt: row.created_at_record ?? "",
    updatedAt: row.updated_at_record ?? "",
  };
}

/**
 * Public wrapper used by useEncounterNotes' realtime subscription.
 * Supabase Realtime delivers `payload.new` as the raw row (same
 * shape as a SELECT, with snake_case columns). Run it through the
 * shared rowToNote so the React-side type matches what the SELECT
 * path produces — avoids the subscriber holding a slightly-
 * different object shape than the rest of the hook expects.
 *
 * Returns null when the payload isn't a recognisable row (e.g. an
 * empty event, a row without an `id`). The caller skips on null.
 */
export function realtimePayloadToNote(payload: unknown): EncounterNoteRecord | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as Partial<EncounterNoteRow>;
  if (typeof row.id !== "string" || row.id.length === 0) return null;
  return rowToNote(row as EncounterNoteRow);
}

function getActiveWorkspaceOrNull(): string | null {
  const id = getActiveWorkspaceIdSync();
  return id || null;
}

/**
 * Validate workspace_id prefix matches auth.uid() BEFORE writing. Uses the
 * shared cloud-auth helper so validations are deduped across every
 * *-cloud module (prevents navigator.locks auth-lock contention during
 * bulk write bursts — the same lock-steal AbortError that caused the
 * "cm-patient-597 upsert failed" report).
 */
async function resolveValidatedWorkspaceId(source: string): Promise<string> {
  return resolveValidatedWorkspaceIdShared("[encounter-notes-cloud]", source);
}

/**
 * Fetch specific encounter notes by id — a handful of rows, not the whole
 * table. Returns null when the cloud can't be asked (no client, no workspace,
 * or an error), so callers can tell "not in the cloud" apart from "couldn't
 * check" and fail safe.
 */
export async function fetchEncounterNotesByIds(ids: string[]): Promise<EncounterNoteRecord[] | null> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return [];
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;
  const out: EncounterNoteRow[] = [];
  // Chunk so the `in (...)` filter keeps the request URL short.
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select("*")
      .eq("workspace_id", workspaceId)
      .in("id", unique.slice(i, i + 100));
    if (error) {
      console.error("[encounter-notes-cloud] fetchByIds failed:", error.message);
      return null;
    }
    out.push(...((data ?? []) as EncounterNoteRow[]));
  }
  return out.map(rowToNote);
}

/**
 * Every encounter note for one patient, straight from the cloud. Used where a
 * decision must not depend on how much of the full table has hydrated into
 * memory yet — e.g. "does this visit already have a note?" before bulk-filling.
 * Returns null when the cloud couldn't be asked, so callers can refuse to act.
 */
export async function fetchEncounterNotesForPatient(
  patientId: string,
): Promise<EncounterNoteRecord[] | null> {
  if (!patientId) return [];
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;
  const pageSize = 1000;
  const all: EncounterNoteRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("patient_id", patientId)
      .range(from, from + pageSize - 1);
    if (error) {
      console.error("[encounter-notes-cloud] fetchForPatient failed:", error.message);
      return null;
    }
    const rows = (data ?? []) as EncounterNoteRow[];
    all.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all.map(rowToNote);
}

/**
 * Fast boot: the tiny (id, server updated_at, record updatedAt) list for every
 * note — ~80 bytes a row instead of ~45 KB. Pages are fetched in parallel.
 * Returns null when the cloud can't be asked (caller falls back to a full load).
 */
export async function fetchEncounterNoteMeta(): Promise<
  Array<{ id: string; updatedAt: string; recordUpdatedAt: string }> | null
> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;
  const pageSize = 1000;
  type MetaRow = { id: string; updated_at: string | null; updated_at_record: string | null };
  const page = (from: number, withCount: boolean) =>
    supabase
      .from("encounter_notes")
      .select("id,updated_at,updated_at_record", withCount ? { count: "exact" } : undefined)
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
  const first = await page(0, true);
  if (first.error) {
    console.error("[encounter-notes-cloud] fetchMeta failed:", first.error.message);
    return null;
  }
  const all: MetaRow[] = [...((first.data ?? []) as MetaRow[])];
  if (all.length === pageSize) {
    const total = typeof first.count === "number" ? first.count : 0;
    const starts: number[] = [];
    for (let from = pageSize; from < total; from += pageSize) starts.push(from);
    // A 20,000-note office is ~20 pages. Fetch a few at a time so the
    // database isn't hit with every page at once.
    const { runPool } = await import("@/lib/boot-progress");
    const rest = await runPool(
      starts.map((from) => async () => {
        const r = await page(from, false);
        if (r.error) {
          console.error("[encounter-notes-cloud] fetchMeta failed:", r.error.message);
          return null;
        }
        return (r.data ?? []) as MetaRow[];
      }),
      4,
    );
    if (rest === null) return null;
    for (const rows of rest) all.push(...rows);
    // Rows added between requests: keep paging until a short page.
    let from = pageSize * (starts.length + 1);
    while (all.length === from) {
      const r = await page(from, false);
      if (r.error) return null;
      const rows = (r.data ?? []) as MetaRow[];
      all.push(...rows);
      if (rows.length < pageSize) break;
      from += pageSize;
    }
  }
  return all.map((r) => ({
    id: r.id,
    updatedAt: r.updated_at ?? "",
    recordUpdatedAt: r.updated_at_record ?? "",
  }));
}

/** Same as fetchEncounterNotesByIds but the 100-id chunks run in parallel. */
/** Max encounter_notes chunk requests in flight at once during boot. */
export const NOTES_FETCH_CONCURRENCY = 5;

/**
 * Fetch notes by id in 100-id chunks, at most NOTES_FETCH_CONCURRENCY at a
 * time (was: every chunk at once, which piled ~30 big requests onto the DB
 * per boot). `onChunk` runs after each chunk lands (for progress + resume).
 */
export async function fetchEncounterNotesByIdsParallel(
  ids: string[],
  onChunk?: (rows: EncounterNoteRecord[], done: number, total: number) => void | Promise<void>,
): Promise<EncounterNoteRecord[] | null> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) chunks.push(unique.slice(i, i + 100));
  const { runPool } = await import("@/lib/boot-progress");
  let fetchedCount = 0;
  const results = await runPool(
    chunks.map((c) => async () => {
      const rows = await fetchEncounterNotesByIds(c);
      if (rows === null) return null;
      fetchedCount += c.length;
      await onChunk?.(rows, fetchedCount, unique.length);
      return rows;
    }),
    NOTES_FETCH_CONCURRENCY,
  );
  if (results === null) return null;
  return results.flat();
}

export async function fetchAllEncounterNotesFromTable(): Promise<EncounterNoteRecord[] | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;

  // Paginate. Supabase PostgREST caps a single response at 1000 rows.
  // Without pagination, any workspace with >1000 encounters returns
  // only the first 1000 — and the "Loaded 1000 encounter note(s) from
  // table." console line is a giveaway that cloud actually has more.
  // Same shape as the fix in fetchAllAppointmentsFromTable: loop
  // with .range() until a short page comes back.
  const pageSize = 1000;
  const all: EncounterNoteRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select("*")
      .eq("workspace_id", workspaceId)
      .range(from, from + pageSize - 1);
    if (error) {
      console.error("[encounter-notes-cloud] fetchAll failed:", error.message);
      return null;
    }
    const rows = (data ?? []) as EncounterNoteRow[];
    all.push(...rows);
    // Each page counts as progress for the boot no-progress watchdog.
    void import("@/lib/boot-progress").then((bp) => bp.emitBootProgress({ phase: "notes", done: all.length, total: all.length }));
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all.map(rowToNote);
}

export async function bulkUpsertEncounterNotesToTable(
  notes: EncounterNoteRecord[],
): Promise<{ ok: boolean; count: number; error?: string }> {
  if (notes.length === 0) return { ok: true, count: 0 };

  // Wrap the whole bulk upsert in the lock-steal / network retry helper.
  // SAVE ENCOUNTERS used to fail outright on a single transient
  // navigator-lock contention or WiFi blip — now it retries up to 4
  // times (1 lock-steal + 3 network) before surfacing the error.
  try {
    const result = await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`bulk-upsert(${notes.length})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error("[encounter-notes-cloud] bulk upsert: supabase client not configured");
      }
      const rows = notes.map((n) => noteToRow(n, workspaceId));
      const { error } = await supabase
        .from("encounter_notes")
        .upsert(rows, { onConflict: "workspace_id,id" });
      if (error) {
        throw new Error(`[encounter-notes-cloud] bulk upsert failed: ${error.message}`);
      }
      return rows.length;
    });
    return { ok: true, count: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[encounter-notes-cloud] bulk upsert failed:", message);
    return { ok: false, count: 0, error: message };
  }
}

/**
 * Upsert one encounter to the cloud table. Throws on failure — callers MUST
 * handle errors. Previous behavior (silent console.error and return void) is
 * the exact bug that caused 94 encounters to vanish: fire-and-forget callers
 * never learned the write failed, users never knew, and the data was only
 * safe in localStorage until a device switch or flag flip.
 */
export async function upsertEncounterNoteToTable(note: EncounterNoteRecord): Promise<void> {
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`upsert(${note.id})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[encounter-notes-cloud] upsert(${note.id}): supabase client not configured`);
      }
      const row = noteToRow(note, workspaceId);
      const { error } = await supabase
        .from("encounter_notes")
        .upsert(row, { onConflict: "workspace_id,id" });
      if (error) {
        throw new Error(
          `[encounter-notes-cloud] upsert(${note.id}) failed: ${error.message}`,
        );
      }
    });
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[encounter-notes-cloud] upsert(${note.id}) failed: ${String(err)}`);
    reportCloudWriteError("encounter-notes upsert", wrapped);
    throw wrapped;
  }
}

export async function deleteEncounterNoteFromTable(noteId: string): Promise<void> {
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`delete(${noteId})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[encounter-notes-cloud] delete(${noteId}): supabase client not configured`);
      }
      const { error } = await supabase
        .from("encounter_notes")
        .delete()
        .eq("workspace_id", workspaceId)
        .eq("id", noteId);
      if (error) {
        throw new Error(
          `[encounter-notes-cloud] delete(${noteId}) failed: ${error.message}`,
        );
      }
    });
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[encounter-notes-cloud] delete(${noteId}) failed: ${String(err)}`);
    reportCloudWriteError("encounter-notes delete", wrapped);
    throw wrapped;
  }
}

export async function isEncounterNotesTableReady(): Promise<boolean> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return false;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return false;

  const { error } = await supabase
    .from("encounter_notes")
    .select("id", { head: true })
    .eq("workspace_id", workspaceId)
    .limit(1);

  if (error) {
    console.warn("[encounter-notes-cloud] table not ready:", error.message);
    return false;
  }
  return true;
}

/**
 * Year of this office's earliest saved visit (read only). Reads just the
 * date column, 1,000 rows a page. Used once for the Price Schedules label
 * ("2024–2026"). null when the cloud can't be asked.
 */
export async function fetchEarliestEncounterYear(): Promise<number | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;
  const pageSize = 1000;
  let min: number | null = null;
  for (let from = 0; from < 200_000; from += pageSize) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select("encounter_date")
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) return null;
    const rows = (data ?? []) as Array<{ encounter_date: string | null }>;
    for (const row of rows) {
      const date = (row.encounter_date ?? "").trim();
      const m = date.match(/^(\d{4})-/) ?? date.match(/\/(\d{4})$/);
      const y = m ? Number(m[1]) : NaN;
      if (Number.isInteger(y) && y >= 1900 && (min === null || y < min)) min = y;
    }
    if (rows.length < pageSize) break;
  }
  return min;
}
