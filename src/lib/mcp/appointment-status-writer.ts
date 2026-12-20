/**
 * G.O.A.T.+ bulk check-in: mark a patient's "Scheduled" appointments "Check In".
 *
 * The ONLY table touched: `schedule_appointments`, with the signed-in person's
 * own Supabase token (anon key + RLS, never service role):
 *   - checkInScheduledAppointment: sets ONLY `status` to "Check In" (the value
 *     the schedule's Check In button and the patient page status dropdown save;
 *     the screens show it as "Checked In") on ONE row, and only while that row
 *     is still "Scheduled" (compare-and-swap on status), so an appointment that
 *     became Canceled / No Show / Reschedule / Check Out / Check In between the
 *     preview and the confirm is never changed.
 *
 * No insert, upsert, delete or rpc. Only reachable from the bulk check-in tools,
 * which require MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + the office's
 * G.O.A.T.+ Write switch + Schedule (appointments) edit permission.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SaveResult } from "@/lib/mcp/referral-writer";

export interface McpAppointmentStatusWriter {
  checkInScheduledAppointment(workspaceId: string, patientId: string, appointmentId: string): Promise<SaveResult>;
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
  };
}

/** Used when the backend has no appointment status writer: every save refuses cleanly. */
export const NO_APPOINTMENT_STATUS_WRITER: McpAppointmentStatusWriter = {
  async checkInScheduledAppointment() {
    return { ok: false, error: "saving is off" };
  },
};
