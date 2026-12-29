/**
 * G.O.A.T.+ report-writing encounter saves (copy forward re-exam, update ROM /
 * Musculature findings, apply MRIs Reviewed macro + MRI evaluation charge).
 *
 * The ONLY table touched: `encounter_notes`, using the signed-in person's own
 * Supabase token (anon key + RLS, never service role):
 *   - insertEncounter: insert ONE new unsigned encounter row (when a re-exam
 *     appointment has no encounter yet). Duplicate id -> conflict.
 *   - updateEncounter: update ONLY soap, macro_runs, charges, updated_at_record
 *     on ONE unsigned (signed = false) row with compare-and-swap on updated_at,
 *     so a concurrent edit or signing in the app is never overwritten.
 *
 * No delete, no upsert, no rpc, no files. Only reachable from report-writing
 * write tools, which require MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + the
 * office's G.O.A.T.+ Write switch + Encounters edit permission.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncounterChargeEntry, EncounterDiagnosisEntry, EncounterMacroRunRecord, EncounterSection } from "@/lib/encounter-notes";
import type { Lookup } from "@/lib/mcp/reader";
import type { KvSnapshot, SaveResult } from "@/lib/mcp/referral-writer";
import { STORAGE_KEY_TREATMENT_PLANS } from "@/lib/treatment-plans";

const TREATMENT_PLANS_KEY = STORAGE_KEY_TREATMENT_PLANS;

export interface EncounterFullRow {
  id: string;
  workspace_id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  start_time: string;
  soap: Record<EncounterSection, string>;
  macro_runs: EncounterMacroRunRecord[];
  diagnoses: EncounterDiagnosisEntry[];
  charges: EncounterChargeEntry[];
  signed: boolean;
  signed_at: string;
  created_at_record: string;
  updated_at_record: string;
  updated_at: string;
}

export interface EncounterInsertRow {
  id: string;
  workspace_id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  appointment_type: string;
  encounter_date: string;
  start_time: string;
  soap: Record<EncounterSection, string>;
  macro_runs: EncounterMacroRunRecord[];
  diagnoses: EncounterDiagnosisEntry[];
  charges: EncounterChargeEntry[];
  signed: false;
  signed_at: "";
  created_at_record: string;
  updated_at_record: string;
}

export interface EncounterUpdatePatch {
  soap?: Record<EncounterSection, string>;
  macro_runs?: EncounterMacroRunRecord[];
  charges?: EncounterChargeEntry[];
  updated_at_record: string;
}

export interface SignedEncounterEditPatch {
  soap: Record<EncounterSection, string>;
  signed: boolean;
  signed_at: string;
  updated_at_record: string;
}

export interface McpEncounterWriter {
  encountersForPatient(workspaceId: string, patientId: string): Promise<Lookup<EncounterFullRow[]>>;
  encounterById(workspaceId: string, encounterId: string): Promise<Lookup<EncounterFullRow | null>>;
  insertEncounter(row: EncounterInsertRow): Promise<SaveResult>;
  updateEncounter(
    workspaceId: string,
    encounterId: string,
    expectedUpdatedAt: string,
    patch: EncounterUpdatePatch,
  ): Promise<SaveResult>;
  /** Close (sign) an unsigned encounter with CAS on updated_at (1:1 with Close + Check Out). */
  closeEncounter?(
    workspaceId: string,
    encounterId: string,
    expectedUpdatedAt: string,
    signedAtIso: string,
  ): Promise<SaveResult>;
  /** Update SOAP and signed state on a signed or unsigned encounter with CAS on updated_at. Never touches charges, diagnoses, or macro_runs. */
  updateEncounterAllowSigned?(
    workspaceId: string,
    encounterId: string,
    expectedUpdatedAt: string,
    patch: SignedEncounterEditPatch,
  ): Promise<SaveResult>;
    /** Read casemate.treatment-plans.v1 from workspace_kv along with updated_at for CAS. */
  treatmentPlansSnapshot?(workspaceId: string): Promise<Lookup<KvSnapshot>>;
  /** Save casemate.treatment-plans.v1 to workspace_kv with CAS on updated_at (insert if null). */
  treatmentPlansReplace?(
    workspaceId: string,
    expectedUpdatedAt: string | null,
    value: unknown,
  ): Promise<SaveResult>;
}

const FULL_COLUMNS =
  "id,workspace_id,patient_id,patient_name,provider,appointment_type,encounter_date,start_time,soap,macro_runs,diagnoses,charges,signed,signed_at,created_at_record,updated_at_record,updated_at";

function normalizeRow(raw: Record<string, unknown>): EncounterFullRow {
  const soapObj = (raw.soap && typeof raw.soap === "object" ? raw.soap : {}) as Record<string, unknown>;
  return {
    id: String(raw.id ?? ""),
    workspace_id: String(raw.workspace_id ?? ""),
    patient_id: String(raw.patient_id ?? ""),
    patient_name: String(raw.patient_name ?? ""),
    provider: String(raw.provider ?? ""),
    appointment_type: String(raw.appointment_type ?? ""),
    encounter_date: String(raw.encounter_date ?? ""),
    start_time: String(raw.start_time ?? ""),
    soap: {
      subjective: typeof soapObj.subjective === "string" ? soapObj.subjective : "",
      objective: typeof soapObj.objective === "string" ? soapObj.objective : "",
      assessment: typeof soapObj.assessment === "string" ? soapObj.assessment : "",
      plan: typeof soapObj.plan === "string" ? soapObj.plan : "",
    },
    macro_runs: Array.isArray(raw.macro_runs) ? (raw.macro_runs as EncounterMacroRunRecord[]) : [],
    diagnoses: Array.isArray(raw.diagnoses) ? (raw.diagnoses as EncounterDiagnosisEntry[]) : [],
    charges: Array.isArray(raw.charges) ? (raw.charges as EncounterChargeEntry[]) : [],
    signed: raw.signed === true,
    signed_at: String(raw.signed_at ?? ""),
    created_at_record: String(raw.created_at_record ?? ""),
    updated_at_record: String(raw.updated_at_record ?? ""),
    updated_at: String(raw.updated_at ?? ""),
  };
}

function failed(e: unknown): SaveResult {
  return { ok: false, error: e instanceof Error ? e.message : "save failed" };
}

type JsonColumns = Pick<EncounterFullRow, "soap" | "macro_runs" | "diagnoses" | "charges">;

/**
 * Read the JSONB columns of one encounter exactly as stored, so a partial
 * update can write them back unchanged and the realtime UPDATE event includes
 * them. The caller's compare-and-swap on updated_at still guards the write:
 * if the row changed after this read, the update matches no row.
 */
async function readJsonColumns(
  db: SupabaseClient,
  workspaceId: string,
  encounterId: string,
): Promise<{ ok: true; columns: JsonColumns } | { ok: false; error: string }> {
  try {
    const { data, error } = await db
      .from("encounter_notes")
      .select("soap,macro_runs,diagnoses,charges")
      .eq("workspace_id", workspaceId)
      .eq("id", encounterId)
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "encounter not found" };
    const raw = data as Record<string, unknown>;
    const columns = ["soap", "macro_runs", "diagnoses", "charges"] as const;
    for (const column of columns) {
      if (!(column in raw) || raw[column] === undefined) {
        return { ok: false, error: "could not read stored " + column };
      }
    }
    // Write back exactly what is stored, including null or unexpected legacy
    // values. Signing or editing must never normalize another column away.
    return {
      ok: true,
      columns: {
        soap: raw.soap as JsonColumns["soap"],
        macro_runs: raw.macro_runs as JsonColumns["macro_runs"],
        diagnoses: raw.diagnoses as JsonColumns["diagnoses"],
        charges: raw.charges as JsonColumns["charges"],
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "read failed" };
  }
}

export function supabaseEncounterWriter(db: SupabaseClient): McpEncounterWriter {
  return {
    async encountersForPatient(workspaceId, patientId) {
      try {
        const { data, error } = await db
          .from("encounter_notes")
          .select(FULL_COLUMNS)
          .eq("workspace_id", workspaceId)
          .eq("patient_id", patientId)
          .order("encounter_date", { ascending: true });
        if (error) return { ok: false, error: error.message };
        const rows = (data ?? []) as Record<string, unknown>[];
        return { ok: true, data: rows.map(normalizeRow) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "read failed" };
      }
    },
    async encounterById(workspaceId, encounterId) {
      try {
        const { data, error } = await db
          .from("encounter_notes")
          .select(FULL_COLUMNS)
          .eq("workspace_id", workspaceId)
          .eq("id", encounterId)
          .limit(1)
          .maybeSingle();
        if (error) return { ok: false, error: error.message };
        if (!data) return { ok: true, data: null };
        return { ok: true, data: normalizeRow(data as Record<string, unknown>) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "read failed" };
      }
    },
    async insertEncounter(row) {
      try {
        const { error } = await db.from("encounter_notes").insert(row);
        if (error) return { ok: false, error: error.message, conflict: error.code === "23505" };
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async updateEncounter(workspaceId, encounterId, expectedUpdatedAt, patch) {
      if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
      try {
        const body: Record<string, unknown> = { updated_at_record: patch.updated_at_record };
        if (patch.soap !== undefined) body.soap = patch.soap;
        if (patch.macro_runs !== undefined) body.macro_runs = patch.macro_runs;
        if (patch.charges !== undefined) body.charges = patch.charges;
        // Keep every JSON column in the realtime event (see closeEncounter).
        const unchanged = await readJsonColumns(db, workspaceId, encounterId);
        if (!unchanged.ok) return unchanged;
        if (body.soap === undefined) body.soap = unchanged.columns.soap;
        if (body.macro_runs === undefined) body.macro_runs = unchanged.columns.macro_runs;
        body.diagnoses = unchanged.columns.diagnoses;
        if (body.charges === undefined) body.charges = unchanged.columns.charges;
        const { data, error } = await db
          .from("encounter_notes")
          .update(body)
          .eq("workspace_id", workspaceId)
          .eq("id", encounterId)
          .eq("signed", false)
          .eq("updated_at", expectedUpdatedAt)
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "changed or signed since it was read", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async closeEncounter(workspaceId, encounterId, expectedUpdatedAt, signedAtIso) {
      if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
      try {
        // Also write back the stored soap / macro_runs / diagnoses / charges
        // unchanged. Postgres leaves an unchanged large (TOASTed) column out of
        // the realtime UPDATE event, and older open browser tabs read a missing
        // soap as an EMPTY note and later saved that empty copy over the real
        // note. Naming the columns in the UPDATE makes the event carry them.
        const unchanged = await readJsonColumns(db, workspaceId, encounterId);
        if (!unchanged.ok) return unchanged;
        const { data, error } = await db
          .from("encounter_notes")
          .update({
            ...unchanged.columns,
            signed: true,
            signed_at: signedAtIso,
            updated_at_record: signedAtIso,
          })
          .eq("workspace_id", workspaceId)
          .eq("id", encounterId)
          .eq("signed", false)
          .eq("updated_at", expectedUpdatedAt)
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "changed or already signed since it was read", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async updateEncounterAllowSigned(workspaceId, encounterId, expectedUpdatedAt, patch) {
      if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
      try {
        const unchangedAllowSigned = await readJsonColumns(db, workspaceId, encounterId);
        if (!unchangedAllowSigned.ok) return unchangedAllowSigned;
        const { data, error } = await db
          .from("encounter_notes")
          .update({
            // macro_runs / diagnoses / charges written back unchanged so the
            // realtime event carries them (see closeEncounter).
            macro_runs: unchangedAllowSigned.columns.macro_runs,
            diagnoses: unchangedAllowSigned.columns.diagnoses,
            charges: unchangedAllowSigned.columns.charges,
            soap: patch.soap,
            signed: patch.signed,
            signed_at: patch.signed_at,
            updated_at_record: patch.updated_at_record,
          })
          .eq("workspace_id", workspaceId)
          .eq("id", encounterId)
          .eq("updated_at", expectedUpdatedAt)
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "changed since it was read", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
        async treatmentPlansSnapshot(workspaceId) {
      try {
        const { data, error } = await db
          .from("workspace_kv")
          .select("value, updated_at")
          .eq("workspace_id", workspaceId)
          .eq("key", TREATMENT_PLANS_KEY)
          .limit(1)
          .maybeSingle();
        if (error) return { ok: false, error: error.message };
        if (!data) return { ok: true, data: { value: null, updatedAt: null } };
        const row = data as { value: unknown; updated_at: string | null };
        return { ok: true, data: { value: row.value, updatedAt: row.updated_at ?? "" } };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "read failed" };
      }
    },
    async treatmentPlansReplace(workspaceId, expectedUpdatedAt, value) {
      try {
        if (expectedUpdatedAt === null) {
          const { error } = await db
            .from("workspace_kv")
            .insert({ workspace_id: workspaceId, key: TREATMENT_PLANS_KEY, value });
          if (error) return { ok: false, error: error.message, conflict: error.code === "23505" };
          return { ok: true };
        }
        if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
        const { data, error } = await db
          .from("workspace_kv")
          .update({ value })
          .eq("workspace_id", workspaceId)
          .eq("key", TREATMENT_PLANS_KEY)
          .eq("updated_at", expectedUpdatedAt)
          .select("key");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "changed since it was read", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
  };
}

/** Used when the backend has no encounter writer: every read/save refuses cleanly. */
export const NO_ENCOUNTER_WRITER: McpEncounterWriter = {
  async encountersForPatient() {
    return { ok: false, error: "encounter access is off" };
  },
  async encounterById() {
    return { ok: false, error: "encounter access is off" };
  },
  async insertEncounter() {
    return { ok: false, error: "saving is off" };
  },
  async updateEncounter() {
    return { ok: false, error: "saving is off" };
  },
  async closeEncounter() {
    return { ok: false, error: "saving is off" };
  },
  async updateEncounterAllowSigned() {
    return { ok: false, error: "saving is off" };
  },
    async treatmentPlansSnapshot() {
    return { ok: false, error: "saving is off" };
  },
  async treatmentPlansReplace() {
    return { ok: false, error: "saving is off" };
  },
};
