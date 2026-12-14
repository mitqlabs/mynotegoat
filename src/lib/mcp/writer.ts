/**
 * G.O.A.T.+ Phase 2 writes. The ONLY two data tables the connector can add to:
 * a new patient case (patients) and a new appointment (schedule_appointments).
 * INSERT only: no update, no upsert, no delete, so it can never change or
 * remove an existing record. Runs with the signed-in person's own token (anon
 * key), so Row Level Security allows it only inside their own office.
 * scripts/tests/mcp-connector.test.ts pins exactly these two inserts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppointmentRow, PatientRow } from "@/lib/cloud-rows";

export type WriteResult = { ok: true } | { ok: false; error: string; /** The id already exists (a repeated confirm). */ alreadyThere?: boolean };

export interface McpWriter {
  insertPatient(row: PatientRow): Promise<WriteResult>;
  insertAppointment(row: AppointmentRow): Promise<WriteResult>;
}

function result(error: { message: string; code?: string } | null): WriteResult {
  if (!error) return { ok: true };
  return { ok: false, error: error.message, alreadyThere: error.code === "23505" };
}

export function supabaseWriter(db: SupabaseClient): McpWriter {
  return {
    async insertPatient(row) {
      try {
        const { error } = await db.from("patients").insert(row);
        return result(error);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "write failed" };
      }
    },
    async insertAppointment(row) {
      try {
        const { error } = await db.from("schedule_appointments").insert(row);
        return result(error);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "write failed" };
      }
    },
  };
}
