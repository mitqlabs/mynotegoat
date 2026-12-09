/**
 * G.O.A.T. Connector data reads. READ-ONLY: this file only ever calls
 * `.select(...)`. scripts/tests/mcp-connector.test.ts fails the build of any
 * change that adds insert / update / upsert / delete / rpc under src/lib/mcp
 * or src/app/api/mcp.
 *
 * Every query runs with the signed-in person's own access token (never the
 * service-role key), so Row Level Security sees the same auth.uid() the app
 * sees, and a bug cannot reach another office.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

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
  "id, full_name, dob, sex, phone, email, address, attorney, case_status, date_of_loss, matrix, alerts, is_cash_patient, location_id, related_cases";
export const APPOINTMENT_COLUMNS =
  "id, patient_id, patient_name, provider, location, appointment_type, room, date, start_time, duration_min, status";

export type Lookup<T> = { ok: true; data: T } | { ok: false; error: string };

export interface McpReader {
  memberRow(userId: string): Promise<Lookup<{ workspace_owner_id: string; label: string | null; permissions: unknown } | null>>;
  profile(userId: string): Promise<Lookup<{ approval_status: unknown; is_admin: unknown } | null>>;
  /** Several workspace_kv rows at once. Missing keys are simply absent. */
  kv(workspaceId: string, keys: string[]): Promise<Lookup<Map<string, unknown>>>;
  patients(workspaceId: string): Promise<Lookup<PatientRowLite[]>>;
  appointments(workspaceId: string, range: { from?: string; to?: string; patientIds?: string[] }): Promise<Lookup<AppointmentRowLite[]>>;
}

export interface McpBackend {
  /** Check a Bearer token with Supabase Auth. null = not a valid NoteGoat login. */
  getUser(token: string): Promise<McpUser | null>;
  readerFor(token: string): McpReader;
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
    appointments(workspaceId, range) {
      return pageAll<AppointmentRowLite>((from, to) => {
        let q = db.from("schedule_appointments").select(APPOINTMENT_COLUMNS).eq("workspace_id", workspaceId);
        if (range.from) q = q.gte("date", range.from);
        if (range.to) q = q.lte("date", range.to);
        if (range.patientIds?.length) q = q.in("patient_id", range.patientIds.slice(0, 50));
        return q.order("date", { ascending: true }).order("start_time", { ascending: true }).order("id", { ascending: true }).range(from, to);
      });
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
      const client = createClient(cfg.url, cfg.anonKey, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } });
      return supabaseReader(client);
    },
  };
}
