"use client";

/**
 * Patients Cloud — table-backed CRUD for the patients entity.
 *
 * Phase-1 of the cloud-as-truth migration. This module owns the round-trip
 * between in-memory `PatientRecord` objects and the `patients` Postgres table.
 * Every function here is workspace-scoped: nothing can read or write a row
 * for a workspace other than the one currently active in this browser.
 *
 * Read path:  fetchAllPatientsFromTable() → PatientRecord[]
 * Write path: upsertPatientToTable(patient)
 * Delete:     deletePatientFromTable(id)
 * Bulk:       bulkUpsertPatientsToTable(patients)  — used by the one-time
 *             blob → table migration on first flag flip.
 *
 * The legacy module-scoped `patients` array in mock-data.ts continues to be
 * the in-memory cache. When the `patients` feature flag is on, every
 * persistPatients/deletePatientRecord call also pushes to the table, and
 * the bootstrap replaces the cache from the table BEFORE the patients page
 * mounts.
 */

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { getActiveWorkspaceIdSync } from "@/lib/workspace-storage";
import { reportCloudWriteError, reportCloudWriteStart, reportCloudWriteSuccess } from "@/lib/storage-sync-interceptor";
import {
  resolveValidatedWorkspaceId as resolveValidatedWorkspaceIdShared,
  withLockStealRetry,
} from "@/lib/cloud-auth";
import type {
  CaseStatus,
  PatientMatrixField,
  PatientPriority,
  PatientRecord,
} from "@/lib/mock-data";
import { normalizeMaritalStatus } from "@/lib/marital-status";
import { normalizeCompliance } from "@/lib/compliance";
import { frozenPersonColumns } from "@/lib/patient-folder-guard";

interface PatientRow {
  id: string;
  workspace_id: string;
  full_name: string;
  dob: string;
  sex: string | null;
  marital_status: string | null;
  phone: string;
  email: string | null;
  address: string | null;
  attorney: string;
  case_status: string;
  date_of_loss: string;
  last_update: string;
  priority: string;
  matrix: Record<string, string> | null;
  related_cases: PatientRecord["relatedCases"] | null;
  xray_referrals: unknown[] | null;
  mri_referrals: unknown[] | null;
  specialist_referrals: unknown[] | null;
  alerts: string[] | null;
  is_cash_patient: boolean | null;
  location_id: string | null;
  text_reminders_off?: boolean | null;
  compliance?: string | null;
  on_patient_list?: boolean | null;
  created_at?: string;
  updated_at?: string;
}

export function patientToRow(patient: PatientRecord, workspaceId: string): PatientRow {
  // With the folder switch on, person columns stay as they were on the case
  // row. The folder record holds any edit. With the switch off, frozen is null.
  const frozen = frozenPersonColumns(patient.id);
  return {
    id: patient.id,
    workspace_id: workspaceId,
    full_name: frozen ? frozen.fullName : (patient.fullName ?? ""),
    dob: frozen ? frozen.dob : (patient.dob ?? ""),
    sex: frozen ? frozen.sex : (patient.sex ?? null),
    marital_status: frozen ? frozen.maritalStatus : (patient.maritalStatus ?? null),
    phone: frozen ? frozen.phone : (patient.phone ?? ""),
    email: frozen ? frozen.email : (patient.email ?? null),
    address: frozen ? frozen.address : (patient.address ?? null),
    attorney: patient.attorney ?? "",
    case_status: patient.caseStatus ?? "Active",
    date_of_loss: patient.dateOfLoss ?? "",
    last_update: patient.lastUpdate ?? "",
    priority: patient.priority ?? "Normal",
    matrix: patient.matrix ? (patient.matrix as Record<string, string>) : null,
    related_cases: patient.relatedCases ?? null,
    xray_referrals: (patient.xrayReferrals as unknown[] | undefined) ?? null,
    mri_referrals: (patient.mriReferrals as unknown[] | undefined) ?? null,
    specialist_referrals: (patient.specialistReferrals as unknown[] | undefined) ?? null,
    alerts: frozen ? frozen.alerts : (patient.alerts ?? null),
    is_cash_patient: patient.isCashPatient ?? false,
    location_id: patient.locationId ?? null,
    text_reminders_off: patient.textRemindersOff === true,
    // Only sent once a patient has (or had) a Compliance value, so every
    // other patient save is identical to before and never touches the column.
    ...(patient.compliance !== undefined ? { compliance: patient.compliance === "" ? null : patient.compliance } : {}),
    ...(patient.onPatientList === true ? { on_patient_list: true } : {}),
  };
}

export function rowToPatient(row: PatientRow): PatientRecord {
  return {
    id: row.id,
    fullName: row.full_name ?? "",
    dob: row.dob ?? "",
    sex: (row.sex as PatientRecord["sex"]) ?? undefined,
    maritalStatus: normalizeMaritalStatus(row.marital_status),
    phone: row.phone ?? "",
    email: row.email ?? undefined,
    address: row.address ?? undefined,
    attorney: row.attorney ?? "",
    caseStatus: (row.case_status as CaseStatus) ?? "Active",
    dateOfLoss: row.date_of_loss ?? "",
    lastUpdate: row.last_update ?? "",
    createdAt: row.created_at || undefined,
    priority: (row.priority as PatientPriority) ?? "Normal",
    matrix: row.matrix
      ? (row.matrix as Partial<Record<PatientMatrixField, string>>)
      : undefined,
    relatedCases: row.related_cases ?? undefined,
    xrayReferrals: row.xray_referrals ?? undefined,
    mriReferrals: row.mri_referrals ?? undefined,
    specialistReferrals: row.specialist_referrals ?? undefined,
    alerts: row.alerts ?? undefined,
    isCashPatient: row.is_cash_patient ?? false,
    locationId: row.location_id ?? undefined,
    textRemindersOff: row.text_reminders_off === true ? true : undefined,
    compliance: normalizeCompliance(row.compliance),
    onPatientList: row.on_patient_list === true ? true : undefined,
  };
}

function getActiveWorkspaceOrNull(): string | null {
  const id = getActiveWorkspaceIdSync();
  return id || null;
}

/**
 * Assert that the workspace_id we're about to write under actually belongs
 * to the currently-authenticated user. Without this, a stale workspace_id
 * in localStorage makes the RLS policy on `patients` silently reject every
 * insert (policy checks split_part(workspace_id, ':', 1) = auth.uid()).
 * That silent-reject path is how we lost 94 encounters — same shape bug
 * could eat patient data the same way.
 *
 * Uses the shared cloud-auth helper so patient writes, appointment writes,
 * and encounter-notes writes all SHARE one validation cache and dedupe
 * one in-flight auth.getUser() promise across modules. Without that, each
 * *-cloud module would race its own auth call and trigger the navigator
 * lock-steal AbortError on bulk write bursts.
 */
async function resolveValidatedWorkspaceId(source: string): Promise<string> {
  return resolveValidatedWorkspaceIdShared("[patients-cloud]", source);
}

/**
 * Fetch every patient row for the active workspace. Returns null if Supabase
 * isn't configured, the user isn't signed in, or the table doesn't exist yet
 * (e.g. user hasn't run the SQL migration). Callers must treat null as "fall
 * back to the legacy blob source" rather than "empty list".
 */
export async function fetchAllPatientsFromTable(): Promise<PatientRecord[] | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return null;

  // Paginate. Supabase PostgREST caps a single response at 1000 rows.
  // Today's workspace has 583 patients so this is fine, but the cap
  // will silently truncate future growth and the bootstrap safety
  // check would then preserve a stale local cache (same failure mode
  // we just hit on schedule_appointments). Loop with .range() so the
  // fetch is correct at every workspace size.
  const pageSize = 1000;
  const all: PatientRow[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("patients")
      .select("*")
      .eq("workspace_id", workspaceId)
      // Stable order so pages never overlap or skip rows.
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) {
      console.error("[patients-cloud] fetchAll failed:", error.message);
      return null;
    }
    const rows = (data ?? []) as PatientRow[];
    all.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all.map(rowToPatient);
}

/**
 * Upsert a single patient. THROWS on failure — callers must handle errors
 * (or route them through reportCloudWriteError). The previous behavior
 * (silent console.error + return void) is the exact pattern that caused
 * silent RLS-rejected encounter writes. Don't repeat that here.
 */
export async function upsertPatientToTable(patient: PatientRecord): Promise<void> {
  reportCloudWriteStart("patients upsert");
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`upsert(${patient.id})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[patients-cloud] upsert(${patient.id}): supabase client not configured`);
      }
      const row = patientToRow(patient, workspaceId);
      const { error } = await supabase
        .from("patients")
        .upsert(row, { onConflict: "workspace_id,id" });
      if (error) {
        throw new Error(
          `[patients-cloud] upsert(${patient.id}) failed: ${error.message}`,
        );
      }
    });
    reportCloudWriteSuccess("patients upsert");
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[patients-cloud] upsert(${patient.id}) failed: ${String(err)}`);
    reportCloudWriteError("patients upsert", wrapped);
    throw wrapped;
  }
}

export async function bulkUpsertPatientsToTable(patientsList: PatientRecord[]): Promise<{
  ok: boolean;
  count: number;
  error?: string;
}> {
  if (patientsList.length === 0) {
    return { ok: true, count: 0 };
  }

  // Same retry treatment as the per-row upsert path so a single transient
  // lock-steal or network blip doesn't blow up the entire bulk migration.
  try {
    const result = await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`bulk-upsert(${patientsList.length})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error("[patients-cloud] bulk upsert: supabase client not configured");
      }
      const rows = patientsList.map((p) => patientToRow(p, workspaceId));
      const { error } = await supabase
        .from("patients")
        .upsert(rows, { onConflict: "workspace_id,id" });
      if (error) {
        throw new Error(`[patients-cloud] bulk upsert failed: ${error.message}`);
      }
      return rows.length;
    });
    return { ok: true, count: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[patients-cloud] bulk upsert failed:", message);
    return { ok: false, count: 0, error: message };
  }
}

export async function deletePatientFromTable(patientId: string): Promise<void> {
  reportCloudWriteStart("patients delete");
  try {
    await withLockStealRetry(async () => {
      const workspaceId = await resolveValidatedWorkspaceId(`delete(${patientId})`);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(`[patients-cloud] delete(${patientId}): supabase client not configured`);
      }
      const { error } = await supabase
        .from("patients")
        .delete()
        .eq("workspace_id", workspaceId)
        .eq("id", patientId);
      if (error) {
        throw new Error(
          `[patients-cloud] delete(${patientId}) failed: ${error.message}`,
        );
      }
    });
    reportCloudWriteSuccess("patients delete");
  } catch (err) {
    const wrapped =
      err instanceof Error
        ? err
        : new Error(`[patients-cloud] delete(${patientId}) failed: ${String(err)}`);
    reportCloudWriteError("patients delete", wrapped);
    throw wrapped;
  }
}

/**
 * Whether the patients table exists and is reachable for the active workspace.
 * Used by the bootstrap to decide whether the table is ready to be the read
 * source. A `relation does not exist` error means the user hasn't run the
 * SQL migration — we surface that gracefully instead of crashing.
 */
export async function isPatientsTableReady(): Promise<boolean> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return false;
  const workspaceId = getActiveWorkspaceOrNull();
  if (!workspaceId) return false;

  const { error } = await supabase
    .from("patients")
    .select("id", { head: true })
    .eq("workspace_id", workspaceId)
    .limit(1);

  if (error) {
    console.warn("[patients-cloud] table not ready:", error.message);
    return false;
  }
  return true;
}
