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
import { isUnverifiedEmptyNote, markDirectCloudNote } from "@/lib/encounter-note-load-state";
import { mergeIncomingNote } from "@/lib/encounter-merge";

/**
 * Lightweight office-wide summary columns for `encounter_notes`.
 * Explicitly EXCLUDES `soap` and `macro_runs` (~95%+ of row size) so boot/login
 * sync never downloads full SOAP bodies across the whole office.
 */
export const ENCOUNTER_NOTE_SUMMARY_COLUMNS =
  "id,workspace_id,patient_id,patient_name,provider,appointment_type,encounter_date,start_time,diagnoses,charges,signed,signed_at,created_at_record,updated_at_record,created_at,updated_at" as const;

interface EncounterNoteSummaryRow {
  id: string;
  workspace_id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  start_time: string;
  diagnoses: unknown[];
  charges: unknown[];
  signed: boolean;
  signed_at: string;
  created_at_record: string;
  updated_at_record: string;
}

interface EncounterNoteRow extends EncounterNoteSummaryRow {
  soap: Record<string, string>;
  macro_runs: unknown[];
}

export function noteToRow(note: EncounterNoteRecord, workspaceId: string): EncounterNoteRow {
  if (note.soapHydrated === false) {
    throw new Error(
      `[encounter-notes-cloud] Refusing to serialize unhydrated summary note (${note.id}) for cloud upsert — would overwrite SOAP/macro_runs with empty data.`,
    );
  }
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
    soapHydrated: true,
  };
}

/**
 * Convert a text-free summary row (from `ENCOUNTER_NOTE_SUMMARY_COLUMNS`) into
 * an `EncounterNoteRecord` explicitly marked `soapHydrated: false`.
 */
export function summaryRowToNote(row: EncounterNoteSummaryRow): EncounterNoteRecord {
  return {
    id: row.id,
    patientId: row.patient_id ?? "",
    patientName: row.patient_name ?? "",
    provider: row.provider ?? "",
    appointmentType: row.appointment_type ?? "",
    encounterDate: row.encounter_date ?? "",
    startTime: row.start_time ?? "",
    soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macroRuns: [],
    diagnoses: Array.isArray(row.diagnoses) ? row.diagnoses as EncounterNoteRecord["diagnoses"] : [],
    charges: Array.isArray(row.charges) ? row.charges as EncounterNoteRecord["charges"] : [],
    signed: row.signed ?? false,
    signedAt: row.signed_at ?? "",
    createdAt: row.created_at_record ?? "",
    updatedAt: row.updated_at_record ?? "",
    soapHydrated: false,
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
  return realtimePayloadToNoteUpdate(payload)?.note ?? null;
}

/** JSONB columns that can be large enough to be stored out of line (TOASTed). */
const REALTIME_JSON_COLUMNS = ["soap", "macro_runs", "diagnoses", "charges"] as const;
type RealtimeJsonColumn = (typeof REALTIME_JSON_COLUMNS)[number];

export interface RealtimeNoteUpdate {
  /** The row as a note. Columns the payload left out are filled with defaults here. */
  note: EncounterNoteRecord;
  /** JSONB columns missing (or null) in the payload: unchanged TOASTed values. */
  missing: RealtimeJsonColumn[];
  /** True when `soap` or `macro_runs` is missing, so `note` does NOT carry the stored text. */
  partial: boolean;
  /** Raw payload, used to tell which small columns were actually sent. */
  raw: Record<string, unknown>;
}

/**
 * Read a realtime INSERT/UPDATE payload.
 *
 * Postgres does not resend a large (TOASTed) column in an UPDATE when that
 * column was not part of the UPDATE. A sign / reopen / metadata-only update
 * therefore arrives WITHOUT `soap` and `macro_runs`. Those must never be read
 * as "empty note": see `mergeRealtimeNoteUpdate`.
 */
export function realtimePayloadToNoteUpdate(payload: unknown): RealtimeNoteUpdate | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as Record<string, unknown>;
  if (typeof row.id !== "string" || row.id.length === 0) return null;
  const missing = REALTIME_JSON_COLUMNS.filter((c) => !(c in row) || row[c] === null || row[c] === undefined);
  const note = rowToNote(row as unknown as EncounterNoteRow);
  return {
    note,
    missing,
    partial: missing.includes("soap") || missing.includes("macro_runs"),
    raw: row,
  };
}

const REALTIME_SCALAR_FIELDS: Array<[column: string, field: keyof EncounterNoteRecord]> = [
  ["patient_id", "patientId"],
  ["patient_name", "patientName"],
  ["provider", "provider"],
  ["appointment_type", "appointmentType"],
  ["encounter_date", "encounterDate"],
  ["start_time", "startTime"],
  ["signed", "signed"],
  ["signed_at", "signedAt"],
  ["created_at_record", "createdAt"],
  ["updated_at_record", "updatedAt"],
];

/**
 * Apply a realtime row to the copy this tab already holds.
 *
 *  - Full payload (soap AND macro_runs present): same as before, the row is a
 *    hydrated note.
 *  - Partial payload, note known locally: keep the local SOAP, macro runs and
 *    hydration state; take only the columns the payload actually carried
 *    (signed, dates, names, and diagnoses/charges when present).
 *  - Partial payload, note NOT known locally: keep it as a summary-only note
 *    (`soapHydrated: false`) so it can never be saved back as an empty note;
 *    opening the patient loads the real text.
 *
 * Returns the note to merge, or null when nothing should change.
 */
export function mergeRealtimeNoteUpdate(
  existing: EncounterNoteRecord | undefined,
  update: RealtimeNoteUpdate,
): EncounterNoteRecord | null {
  const missing = new Set(update.missing);
  if (missing.size === 0) return update.note;
  if (!existing) {
    return {
      ...update.note,
      soap: { subjective: "", objective: "", assessment: "", plan: "" },
      macroRuns: [],
      soapHydrated: false,
    };
  }
  // An empty hydrated copy left by the old bug is not a valid base for a
  // partial merge. Turn it back into a summary so the stored text is reloaded.
  const merged: EncounterNoteRecord = !isUnverifiedEmptyNote(existing)
    ? { ...existing }
    : {
        ...existing,
        soap: { subjective: "", objective: "", assessment: "", plan: "" },
        macroRuns: [],
        soapHydrated: false,
      };
  const target = merged as unknown as Record<string, unknown>;
  const incoming = update.note as unknown as Record<string, unknown>;
  for (const [column, field] of REALTIME_SCALAR_FIELDS) {
    if (column in update.raw && update.raw[column] !== null && update.raw[column] !== undefined) {
      target[field] = incoming[field];
    }
  }
  if (!missing.has("diagnoses")) merged.diagnoses = update.note.diagnoses;
  if (!missing.has("charges")) merged.charges = update.note.charges;
  if (!update.partial) {
    // Both SOAP and macro runs arrived; only diagnoses / charges were omitted.
    merged.soap = update.note.soap;
    merged.macroRuns = update.note.macroRuns;
    merged.soapHydrated = true;
  } else if (merged.soapHydrated !== false) {
    if (!missing.has("soap")) merged.soap = update.note.soap;
    if (!missing.has("macro_runs")) merged.macroRuns = update.note.macroRuns;
  }
  // soapHydrated, soap and macro runs otherwise stay exactly as the local copy had them.
  return merged;
}

/**
 * Apply one realtime event while preserving local edits that are newer.
 * Patient merges can change metadata without changing updated_at_record, so
 * signed state and metadata are also applied at an equal timestamp.
 */
export function applyRealtimeNoteUpdate(
  existing: EncounterNoteRecord,
  update: RealtimeNoteUpdate,
): EncounterNoteRecord {
  const incoming = mergeRealtimeNoteUpdate(existing, update);
  if (!incoming) return existing;
  const currentTime = Date.parse(existing.updatedAt) || 0;
  const incomingTime = Date.parse(incoming.updatedAt) || 0;

  // Never let a BLANK hydrated incoming row replace a hydrated local copy
  // that has content. Keep that content, but don't drop newer metadata.
  if (
    existing.soapHydrated !== false &&
    incoming.soapHydrated !== false &&
    realtimeNoteHasContent(existing) &&
    !realtimeNoteHasContent(incoming)
  ) {
    if (incomingTime < currentTime) return existing;
    return copyRealtimeMetadata(existing, incoming, update);
  }

  if (isUnverifiedEmptyNote(existing)) {
    // Replace a leftover empty copy with the actual stored content, or with a
    // summary that will load that content, rather than keeping the empty copy.
    if (!update.partial && realtimeNoteHasContent(incoming)) return incoming;
    if (update.partial) return incomingTime < currentTime
      ? { ...existing, soap: { subjective: "", objective: "", assessment: "", plan: "" }, macroRuns: [], soapHydrated: false }
      : incoming;
  }

  const winner = mergeIncomingNote(existing, incoming);
  if (winner !== existing) return winner;
  if (incomingTime !== currentTime) return winner;
  return copyRealtimeMetadata(existing, incoming, update);
}

function realtimeNoteHasContent(n: EncounterNoteRecord): boolean {
  return Boolean(
    n.soap.subjective.trim() || n.soap.objective.trim() || n.soap.assessment.trim() || n.soap.plan.trim() ||
    n.macroRuns.length || n.diagnoses.length || n.charges.length
  );
}

function copyRealtimeMetadata(
  existing: EncounterNoteRecord,
  incoming: EncounterNoteRecord,
  update: RealtimeNoteUpdate,
): EncounterNoteRecord {
  const next: EncounterNoteRecord = { ...existing };
  const target = next as unknown as Record<string, unknown>;
  const source = incoming as unknown as Record<string, unknown>;
  let changed = false;
  for (const [column, field] of REALTIME_SCALAR_FIELDS) {
    if (!(column in update.raw) || update.raw[column] === null || update.raw[column] === undefined) continue;
    if (target[field] !== source[field]) {
      target[field] = source[field];
      changed = true;
    }
  }
  return changed ? next : existing;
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
  return out.map((row) => markDirectCloudNote(rowToNote(row)));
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
  return all.map((row) => markDirectCloudNote(rowToNote(row)));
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

/**
 * Fetch lightweight summary rows by id (omitting `soap` and `macro_runs`).
 */
export async function fetchEncounterNoteSummariesByIds(
  ids: string[],
): Promise<EncounterNoteRecord[] | null> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return [];
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;
  const out: EncounterNoteSummaryRow[] = [];
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select(ENCOUNTER_NOTE_SUMMARY_COLUMNS)
      .eq("workspace_id", workspaceId)
      .in("id", unique.slice(i, i + 100));
    if (error) {
      console.error("[encounter-notes-cloud] fetchSummariesByIds failed:", error.message);
      return null;
    }
    out.push(...((data ?? []) as EncounterNoteSummaryRow[]));
  }
  return out.map(summaryRowToNote);
}

/**
 * Parallel chunked fetch of lightweight summary rows by id (omitting `soap`
 * and `macro_runs`). Used by boot delta sync.
 */
export async function fetchEncounterNoteSummariesByIdsParallel(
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
      const rows = await fetchEncounterNoteSummariesByIds(c);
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

/**
 * Fetch lightweight, text-free office-wide summary rows for all encounter notes
 * in this workspace. Explicitly excludes `soap` and `macro_runs` (~95%+ payload
 * reduction vs `select("*")`). Full SOAP bodies are loaded per patient via
 * `fetchEncounterNotesForPatient`.
 */
export async function fetchAllEncounterNoteSummariesFromTable(): Promise<EncounterNoteRecord[] | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;

  const pageSize = 1000;
  const all: EncounterNoteSummaryRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select(ENCOUNTER_NOTE_SUMMARY_COLUMNS)
      .eq("workspace_id", workspaceId)
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) {
      console.error("[encounter-notes-cloud] fetchAllSummaries failed:", error.message);
      return null;
    }
    const rows = (data ?? []) as EncounterNoteSummaryRow[];
    all.push(...rows);
    void import("@/lib/boot-progress").then((bp) =>
      bp.emitBootProgress({ phase: "notes", done: all.length, total: all.length }),
    );
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all.map(summaryRowToNote);
}

type StoredJsonColumns = {
  updated_at: string | null;
  soap: unknown;
  macro_runs: unknown;
  diagnoses: unknown;
  charges: unknown;
};

/**
 * Column-only updates (sign/reopen, metadata, patient merge) leave the large
 * soap / macro_runs columns out of the realtime UPDATE event, and browser tabs
 * still running older code read that as an EMPTY note and could save it back.
 * So read those columns and write them back unchanged in the same UPDATE:
 * Postgres then includes them in the event. Compare-and-swap on the server
 * `updated_at` makes sure a concurrent edit is never overwritten; on a
 * conflict the read + write is retried.
 */
async function updateColumnsKeepingJsonInRealtime(
  supabase: NonNullable<ReturnType<typeof getSupabaseBrowserClient>>,
  workspaceId: string,
  noteId: string,
  patch: Record<string, unknown>,
  label: string,
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("encounter_notes")
      .select("updated_at,soap,macro_runs,diagnoses,charges")
      .eq("workspace_id", workspaceId)
      .eq("id", noteId)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`[encounter-notes-cloud] ${label}(${noteId}) read failed: ${error.message}`);
    if (!data) return; // row doesn't exist (deleted) — nothing to update, same as before
    const row = data as StoredJsonColumns;
    if ([row.soap, row.macro_runs, row.diagnoses, row.charges].some((value) => value === undefined)) {
      throw new Error("[encounter-notes-cloud] " + label + "(" + noteId + ") did not return all stored note columns; not saved");
    }
    let q = supabase
      .from("encounter_notes")
      .update({
        ...patch,
        soap: row.soap,
        macro_runs: row.macro_runs,
        diagnoses: row.diagnoses,
        charges: row.charges,
      })
      .eq("workspace_id", workspaceId)
      .eq("id", noteId);
    if (row.updated_at) q = q.eq("updated_at", row.updated_at);
    const res = await q.select("id");
    if (res.error) throw new Error(`[encounter-notes-cloud] ${label}(${noteId}) failed: ${res.error.message}`);
    if (Array.isArray(res.data) && res.data.length === 1) return;
    // Changed between read and write: re-read and try again.
  }
  throw new Error(`[encounter-notes-cloud] ${label}(${noteId}) kept changing while saving; not saved`);
}

/**
 * Targeted column-only update for `signed` / `signed_at` / `updated_at_record`.
 * Safe to call on summary-only (`soapHydrated === false`) notes because it NEVER
 * touches `soap` or `macro_runs` in Postgres.
 */
export async function updateEncounterSignedInTable(
  noteId: string,
  signed: boolean,
  signedAt: string,
  updatedAt: string,
): Promise<void> {
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`update-signed(${noteId})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[encounter-notes-cloud] updateSigned(${noteId}): supabase client not configured`);
      }
      await updateColumnsKeepingJsonInRealtime(
        supabase,
        workspaceId,
        noteId,
        { signed, signed_at: signedAt, updated_at_record: updatedAt },
        "updateSigned",
      );
    });
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[encounter-notes-cloud] updateSigned(${noteId}) failed: ${String(err)}`);
    reportCloudWriteError("encounter-notes update-signed", wrapped);
    throw wrapped;
  }
}

/**
 * Targeted column-only update for non-SOAP metadata fields on an encounter note.
 * Safe to call on summary-only (`soapHydrated === false`) notes because it NEVER
 * touches `soap` or `macro_runs` in Postgres.
 */
export async function updateEncounterMetadataInTable(
  noteId: string,
  patch: {
    provider?: string;
    appointment_type?: string;
    encounter_date?: string;
    patient_id?: string;
    patient_name?: string;
    updated_at_record: string;
  },
): Promise<void> {
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`update-meta(${noteId})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[encounter-notes-cloud] updateMetadata(${noteId}): supabase client not configured`);
      }
      await updateColumnsKeepingJsonInRealtime(supabase, workspaceId, noteId, patch, "updateMetadata");
    });
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[encounter-notes-cloud] updateMetadata(${noteId}) failed: ${String(err)}`);
    reportCloudWriteError("encounter-notes update-metadata", wrapped);
    throw wrapped;
  }
}

/**
 * Reassign all encounter notes for `loserPatientId` to `winnerPatientId` in
 * Postgres without touching `soap` or `macro_runs`.
 */
export async function reassignEncounterPatientIdInTable(
  loserPatientId: string,
  winnerPatientId: string,
): Promise<void> {
  if (!loserPatientId || !winnerPatientId || loserPatientId === winnerPatientId) return;
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`reassign(${loserPatientId}->${winnerPatientId})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error("[encounter-notes-cloud] reassign: supabase client not configured");
      }
      // One row at a time, writing the JSON columns back unchanged so realtime
      // events carry the note text (see updateColumnsKeepingJsonInRealtime).
      // Paged: a single response is capped at 1000 rows.
      const ids: Array<{ id: string }> = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("encounter_notes")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("patient_id", loserPatientId)
          .order("id", { ascending: true })
          .range(from, from + 999);
        if (error) {
          throw new Error(`[encounter-notes-cloud] reassign failed: ${error.message}`);
        }
        const page = (data ?? []) as Array<{ id: string }>;
        ids.push(...page);
        if (page.length < 1000) break;
      }
      for (const row of ids) {
        await updateColumnsKeepingJsonInRealtime(
          supabase,
          workspaceId,
          row.id,
          { patient_id: winnerPatientId },
          "reassign",
        );
      }
    });
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[encounter-notes-cloud] reassign failed: ${String(err)}`);
    reportCloudWriteError("encounter-notes reassign", wrapped);
    throw wrapped;
  }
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
  return all.map((row) => markDirectCloudNote(rowToNote(row)));
}

export async function bulkUpsertEncounterNotesToTable(
  notes: EncounterNoteRecord[],
): Promise<{ ok: boolean; count: number; error?: string }> {
  if (notes.length === 0) return { ok: true, count: 0 };
  const unhydrated = notes.find((n) => n.soapHydrated === false);
  if (unhydrated) {
    const message = `[encounter-notes-cloud] Refusing bulk upsert: note ${unhydrated.id} is summary-only (soapHydrated === false).`;
    console.error(message);
    return { ok: false, count: 0, error: message };
  }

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
  if (note.soapHydrated === false) {
    const err = new Error(
      `[encounter-notes-cloud] Refusing upsert for summary-only note (${note.id}) — would overwrite SOAP/macro_runs with empty data.`,
    );
    console.error(err.message);
    throw err;
  }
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
