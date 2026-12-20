/**
 * G.O.A.T.+ appointment status transitions:
 *   - checkInScheduledAppointment: "Scheduled" -> "Check In" (CAS on status)
 *   - checkOutAppointment: "Check In" / "Checked In" -> "Check Out" (CAS on status)
 *
 * The ONLY table touched: `schedule_appointments`, with the signed-in person's
 * own Supabase token (anon key + RLS, never service role). Canceled, No Show,
 * Reschedule, and already-completed appointments are never modified.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SaveResult } from "@/lib/mcp/referral-writer";

export interface McpAppointmentStatusWriter {
  checkInScheduledAppointment(workspaceId: string, patientId: string, appointmentId: string): Promise<SaveResult>;
  checkOutAppointment?(workspaceId: string, patientId: string, appointmentId: string): Promise<SaveResult>;
}

export function supabaseAppointmentStatusWriter(db: SupabaseClient): McpAppointmentStatusWriter {
  return {
    async checkInScheduledAppointment(workspaceId, patientId, appointmentId) {
      if (!workspaceId || !patientId || !appointmentId) return { ok: false, error: "missing id" };
      try {
        const { data, error } = await db
          .from("schedule_appointments")
          .update({ status: "Check In" })
          .eq("workspace_id", workspaceId)
          .eq("id", appointmentId)
          .eq("patient_id", patientId)
          .eq("status", "Scheduled")
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "no longer Scheduled", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "save failed" };
      }
    },
    async checkOutAppointment(workspaceId, patientId, appointmentId) {
      if (!workspaceId || !patientId || !appointmentId) return { ok: false, error: "missing id" };
      try {
        const { data, error } = await db
          .from("schedule_appointments")
          .update({ status: "Check Out" })
          .eq("workspace_id", workspaceId)
          .eq("id", appointmentId)
          .eq("patient_id", patientId)
          .in("status", ["Check In", "Checked In"])
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) {
          return { ok: false, error: "not Checked In", conflict: true };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "save failed" };
      }
    },
  };
}

/** Used when the backend has no appointment status writer: every save refuses cleanly. */
export const NO_APPOINTMENT_STATUS_WRITER: McpAppointmentStatusWriter = {
  async checkInScheduledAppointment() {
    return { ok: false, error: "saving is off" };
  },
  async checkOutAppointment() {
    return { ok: false, error: "saving is off" };
  },
};
