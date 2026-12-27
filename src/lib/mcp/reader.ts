/**
 * G.O.A.T. Connector data reads. READ-ONLY except one thing in this file: the
 * activity row in audit_log (supabaseAuditSink). The Phase 2 inserts live only
 * in writer.ts. scripts/tests/mcp-connector.test.ts fails if any other insert /
 * update / upsert / delete / rpc appears under src/lib/mcp or src/app/api/mcp.
 *
 * Every query runs with the signed-in person's own access token (never the
 * service-role key), so Row Level Security sees the same auth.uid() the app
 * sees, and a bug cannot reach another office.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseWriter, type McpWriter } from "@/lib/mcp/writer";
import { supabaseTitsRuleUsageStore, type TitsRuleUsageStore } from "@/lib/mcp/tits-rule-usage";
import { supabaseTempStore, type McpTempStore } from "@/lib/mcp/temp-store";
import { supabaseReferralWriter, type McpReferralWriter } from "@/lib/mcp/referral-writer";
import { supabaseFileWriter, type McpFileWriter } from "@/lib/mcp/file-writer";
import { supabaseEncounterWriter, type McpEncounterWriter } from "@/lib/mcp/encounter-writer";
import { supabaseAppointmentStatusWriter, type McpAppointmentStatusWriter } from "@/lib/mcp/appointment-status-writer";

export interface McpUser {
  id: string;
  email?: string | null;
  app_metadata?: unknown;
  email_confirmed_at?: string | null;
}

export interface PatientRowLite {
  id: string;
  full_name: string;
  dob: string;
  sex: string | null;
  phone: string;
  email: string | null;
  address: string | null;
  attorney: string;
  case_status: string;
  date_of_loss: string;
  matrix: Record<string, string> | null;
  alerts: string[] | null;
  is_cash_patient: boolean | null;
  location_id: string | null;
  related_cases: { patientId: string; fullName: string; dateOfLoss: string }[] | null;
  xray_referrals?: unknown[] | null;
  mri_referrals?: unknown[] | null;
  specialist_referrals?: unknown[] | null;
  last_update?: string | null;
  priority?: string | null;
  created_at?: string | null;
}

/** Encounter rows WITHOUT the SOAP text (the column is never selected). */
export interface EncounterRowLite {
  id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  start_time: string;
  diagnoses: unknown[] | null;
  charges: unknown[] | null;
  signed: boolean | null;
  signed_at: string | null;
}

/** File metadata only (no bytes, no storage path). */
export interface FileRowLite {
  id: string;
  folder_id: string;
  name: string;
  mime_type: string;
  size_bytes: number | null;
  deleted: boolean | null;
  created_at_record: string | null;
  /** Storage object path (read by goat_read_file; goat_list_files never returns it). */
  storage_path?: string | null;
}

/** One connector activity row (audit_log). */
export interface AuditRowInput {
  workspace_id: string;
  actor_user_id: string;
  actor_email: string;
  actor_label: string;
  actor_role: string;
  action: string;
  target: string;
  category: string;
  patient_id: string;
  patient_name: string;
  details: Record<string, unknown>;
}

/** One patient's encounter notes, with the note text (only for chief complaints / goat_read_encounter). */
export interface EncounterNoteTextRow {
  id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  signed: boolean | null;
  signed_at: string | null;
  soap: Record<string, unknown> | null;
  /** Present when read with NOTE_TEXT_COLUMNS (goat_patient_snapshot reuses one read). */
  start_time?: string;
  diagnoses?: unknown[] | null;
  charges?: unknown[] | null;
  macro_runs?: unknown[] | null;
}

export interface AppointmentRowLite {
  id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  location: string;
  appointment_type: string;
  room: string;
  date: string;
  start_time: string;
  duration_min: number;
  status: string;
}

export const PATIENT_COLUMNS =
  "id, full_name, dob, sex, phone, email, address, attorney, case_status, date_of_loss, matrix, alerts, is_cash_patient, location_id, related_cases, xray_referrals, mri_referrals, specialist_referrals, last_update, priority, created_at";
/** Never includes `soap` or `macro_runs` (the note text). */
export const ENCOUNTER_COLUMNS =
  "id, patient_id, patient_name, provider, appointment_type, encounter_date, start_time, diagnoses, charges, signed, signed_at";
/** Note text columns, read only by the chief complaints lookup and goat_read_encounter. */
export const NOTE_TEXT_COLUMNS =
  "id, patient_id, patient_name, provider, appointment_type, encounter_date, start_time, diagnoses, charges, signed, signed_at, soap, macro_runs";
export const FILE_COLUMNS = "id, folder_id, name, mime_type, size_bytes, deleted, created_at_record, storage_path";
export const APPOINTMENT_COLUMNS =
  "id, patient_id, patient_name, provider, location, appointment_type, room, date, start_time, duration_min, status";

export type Lookup<T> = { ok: true; data: T } | { ok: false; error: string };

export interface McpReader {
  memberRow(userId: string): Promise<Lookup<{ workspace_owner_id: string; label: string | null; permissions: unknown } | null>>;
  profile(userId: string): Promise<Lookup<{ approval_status: unknown; is_admin: unknown } | null>>;
  /** Several workspace_kv rows at once. Missing keys are simply absent. */
  kv(workspaceId: string, keys: string[]): Promise<Lookup<Map<string, unknown>>>;
  patients(workspaceId: string): Promise<Lookup<PatientRowLite[]>>;
  /** Fast single-patient lookup by exact id (avoids paging all workspace patients). */
  patientById?(workspaceId: string, patientId: string): Promise<Lookup<PatientRowLite | null>>;
  appointments(
    workspaceId: string,
    range: {
      from?: string;
      to?: string;
      patientIds?: string[];
      /** With patientIds: also return visits saved without a patient id (matched by name later). */
      includeUnlinked?: boolean;
    },
  ): Promise<Lookup<AppointmentRowLite[]>>;
  /** Encounter dates are stored as MM/DD/YYYY text, so date ranges are filtered by the tool, not here. */
  encounters(workspaceId: string, range: { patientIds?: string[] }): Promise<Lookup<EncounterRowLite[]>>;
  files(workspaceId: string): Promise<Lookup<FileRowLite[]>>;
  /** One patient's notes with their text. Read-only; only called for people who can open notes. */
  encounterNotesForPatient(workspaceId: string, patientId: string): Promise<Lookup<EncounterNoteTextRow[]>>;
  /** One note by id, with its text. Read-only; only called for people who can open notes. */
  encounterNoteById(workspaceId: string, encounterId: string): Promise<Lookup<EncounterNoteTextRow | null>>;
  /** Read-only download of a file (or its .goat-text sidecar) from the office's private user-files bucket. null = not found. */
  downloadFile?(storagePath: string): Promise<Lookup<Uint8Array | null>>;
}

/**
 * The connector's ONLY write: one activity row per tool call in the existing
 * audit_log table (the database only lets a person add rows as themselves).
 * Never patient data. Best effort: a failed log never blocks the answer.
 */
export interface McpAuditSink {
  append(row: AuditRowInput): Promise<boolean>;
}

export interface McpBackend {
  /** Check a Bearer token with Supabase Auth. null = not a valid NoteGoat login. */
  getUser(token: string): Promise<McpUser | null>;
  readerFor(token: string): McpReader;
  auditFor(token: string): McpAuditSink;
  /** Phase 2 only: insert-only writes with the person's own token. */
  writerFor(token: string): McpWriter;
  /** Referral saves only: update one case's referral list with the person's own token. */
  referralsFor?(token: string): McpReferralWriter;
  /** Referral PDF only: one new file upload + the files list / saved signature, with the person's own token. */
  filesFor?(token: string): McpFileWriter;
  /** Report-writing fast path: read/save unsigned encounter_notes rows (compare-and-swap on updated_at). */
  encountersFor?(token: string): McpEncounterWriter;
  /** Bulk check-in: set ONE still-Scheduled appointment to "Check In", with the person's own token. */
  appointmentStatusFor?(token: string): McpAppointmentStatusWriter;
  /** T.I.T.S. rule usage counter, with the person's own token. */
  ruleUsageFor?(token: string): TitsRuleUsageStore;
  /** Short-lived confirm previews and preview PDFs, with the person's own token. */
  tempStoreFor?(token: string): McpTempStore;
}

const PAGE = 1000;
const MAX_ROWS = 20000;

async function pageAll<T>(run: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Lookup<T[]>> {
  const all: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await run(from, from + PAGE - 1);
    if (error) return { ok: false, error: error.message };
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return { ok: true, data: all };
}

export function supabaseReader(db: SupabaseClient): McpReader {
  return {
    async memberRow(userId) {
      const { data, error } = await db
        .from("workspace_members")
        .select("workspace_owner_id, label, permissions")
        .eq("member_user_id", userId)
        .limit(1)
        .maybeSingle();
      if (error) return { ok: false, error: error.message };
      return { ok: true, data: (data as { workspace_owner_id: string; label: string | null; permissions: unknown } | null) ?? null };
    },
    async profile(userId) {
      const { data, error } = await db.from("account_profiles").select("approval_status, is_admin").eq("user_id", userId).maybeSingle();
      if (error) return { ok: false, error: error.message };
      return { ok: true, data: (data as { approval_status: unknown; is_admin: unknown } | null) ?? null };
    },
    async kv(workspaceId, keys) {
      const { data, error } = await db.from("workspace_kv").select("key, value").eq("workspace_id", workspaceId).in("key", keys);
      if (error) return { ok: false, error: error.message };
      const map = new Map<string, unknown>();
      for (const row of (data ?? []) as { key: string; value: unknown }[]) map.set(row.key, row.value);
      return { ok: true, data: map };
    },
    patients(workspaceId) {
      return pageAll<PatientRowLite>((from, to) =>
        db.from("patients").select(PATIENT_COLUMNS).eq("workspace_id", workspaceId).order("id", { ascending: true }).range(from, to),
      );
    },
    async patientById(workspaceId, patientId) {
      const { data, error } = await db
        .from("patients")
        .select(PATIENT_COLUMNS)
        .eq("workspace_id", workspaceId)
        .eq("id", patientId)
        .limit(1)
        .maybeSingle();
      if (error) return { ok: false, error: error.message };
      return { ok: true, data: (data as PatientRowLite | null) ?? null };
    },
    appointments(workspaceId, range) {
      return pageAll<AppointmentRowLite>((from, to) => {
        let q = db.from("schedule_appointments").select(APPOINTMENT_COLUMNS).eq("workspace_id", workspaceId);
        if (range.from) q = q.gte("date", range.from);
        if (range.to) q = q.lte("date", range.to);
        if (range.patientIds?.length) {
          const ids = range.patientIds.slice(0, 50).map((id) => `"${id.replace(/["\\]/g, "")}"`).join(",");
          q = range.includeUnlinked ? q.or(`patient_id.in.(${ids}),patient_id.is.null,patient_id.eq.`) : q.in("patient_id", range.patientIds.slice(0, 50));
        }
        return q.order("date", { ascending: true }).order("start_time", { ascending: true }).order("id", { ascending: true }).range(from, to);
      });
    },
    encounters(workspaceId, range) {
      return pageAll<EncounterRowLite>((from, to) => {
        let q = db.from("encounter_notes").select(ENCOUNTER_COLUMNS).eq("workspace_id", workspaceId);
        if (range.patientIds?.length) q = q.in("patient_id", range.patientIds.slice(0, 50));
        return q.order("id", { ascending: true }).range(from, to);
      });
    },
    async encounterNotesForPatient(workspaceId, patientId) {
      return pageAll<EncounterNoteTextRow>((from, to) =>
        db.from("encounter_notes").select(NOTE_TEXT_COLUMNS).eq("workspace_id", workspaceId).eq("patient_id", patientId).order("id", { ascending: true }).range(from, to),
      );
    },
    async encounterNoteById(workspaceId, encounterId) {
      const { data, error } = await db
        .from("encounter_notes")
        .select(NOTE_TEXT_COLUMNS)
        .eq("workspace_id", workspaceId)
        .eq("id", encounterId)
        .limit(1)
        .maybeSingle();
      if (error) return { ok: false, error: error.message };
      return { ok: true, data: (data as EncounterNoteTextRow | null) ?? null };
    },
    files(workspaceId) {
      return pageAll<FileRowLite>((from, to) =>
        db.from("patient_files").select(FILE_COLUMNS).eq("workspace_id", workspaceId).order("id", { ascending: true }).range(from, to),
      );
    },
    async downloadFile(storagePath) {
      try {
        const { data, error } = await db.storage.from("user-files").download(storagePath);
        if (error) {
          const msg = error.message ?? "";
          if (/not found|404|object_not_found/i.test(msg)) return { ok: true, data: null };
          return { ok: false, error: msg || "download failed" };
        }
        if (!data) return { ok: true, data: null };
        const buf = await data.arrayBuffer();
        return { ok: true, data: new Uint8Array(buf) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "download failed" };
      }
    },
  };
}

export function supabaseAuditSink(db: SupabaseClient): McpAuditSink {
  return {
    async append(row) {
      try {
        const { error } = await db.from("audit_log").insert(row);
        return !error;
      } catch {
        return false;
      }
    },
  };
}

/** The real backend: anon key + the person's own token. No service role anywhere. */
export function supabaseBackend(cfg: { url: string; anonKey: string }): McpBackend {
  const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  return {
    async getUser(token) {
      const client = createClient(cfg.url, cfg.anonKey, opts);
      const { data, error } = await client.auth.getUser(token);
      if (error || !data?.user) return null;
      return data.user;
    },
    readerFor(token) {
      return supabaseReader(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    auditFor(token) {
      return supabaseAuditSink(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    writerFor(token) {
      return supabaseWriter(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    referralsFor(token) {
      return supabaseReferralWriter(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    filesFor(token) {
      return supabaseFileWriter(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    encountersFor(token) {
      return supabaseEncounterWriter(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    tempStoreFor(token) {
      return supabaseTempStore(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    ruleUsageFor(token) {
      return supabaseTitsRuleUsageStore(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
    appointmentStatusFor(token) {
      return supabaseAppointmentStatusWriter(createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } }));
    },
  };
}
