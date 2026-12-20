/**
 * One patient's visit counts, shared by goat_patient_snapshot and
 * goat_visits (kind "summary" and the attended kinds).
 *
 * Attended = Checked In OR Checked Out. Some offices (e.g. Glendale) leave
 * visits marked "Checked In" instead of checking them out, and the app's own
 * discharge / initial-exam rules already count both as attended. Checked in
 * and checked out are still reported separately. Read-only.
 */
import { apptStatus } from "@/lib/goat-appointments";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { visitLine } from "@/lib/mcp/tools/read-tools";

export const UPCOMING_CAP = 10;

export function isAttended(status: string): boolean {
  const s = apptStatus(status);
  return s === "Checked In" || s === "Checked Out";
}

const byDateTime = (a: AppointmentRowLite, b: AppointmentRowLite) =>
  a.date.localeCompare(b.date) || (a.start_time || "").localeCompare(b.start_time || "");

export const VISIT_COUNTS_NOTE =
  "attended = checked in + checked out (a visit left as Checked In still counts as attended). upcoming = still Scheduled from today on. never_checked_in = a past visit still marked Scheduled. total_non_canceled = every visit except canceled ones.";

/** Counts + last attended + next scheduled + upcoming list for one patient's visits. */
export function visitSummary(caller: McpCaller, p: PatientRowLite, visits: AppointmentRowLite[], today: string) {
  const sorted = [...visits].sort(byDateTime);
  const st = (v: AppointmentRowLite) => apptStatus(v.status);
  const checkedIn = sorted.filter((v) => st(v) === "Checked In");
  const checkedOut = sorted.filter((v) => st(v) === "Checked Out");
  const attended = sorted.filter((v) => isAttended(v.status) && v.date <= today);
  const upcoming = sorted.filter((v) => st(v) === "Scheduled" && v.date >= today);
  const counts = {
    attended: sorted.filter((v) => isAttended(v.status)).length,
    checked_in: checkedIn.length,
    checked_out: checkedOut.length,
    upcoming: upcoming.length,
    never_checked_in: sorted.filter((v) => st(v) === "Scheduled" && v.date < today).length,
    no_show: sorted.filter((v) => st(v) === "No Show").length,
    canceled: sorted.filter((v) => st(v) === "Canceled").length,
    rescheduled: sorted.filter((v) => st(v) === "Rescheduled").length,
    total_non_canceled: sorted.filter((v) => st(v) !== "Canceled").length,
  };
  const lastAttended = attended.at(-1);
  const lastCheckedOut = checkedOut.filter((v) => v.date <= today).at(-1);
  const line = (v: AppointmentRowLite) => visitLine(caller, v, today, p);
  return {
    counts,
    counts_note: VISIT_COUNTS_NOTE,
    last_attended: lastAttended ? line(lastAttended) : null,
    last_checked_out: lastCheckedOut ? line(lastCheckedOut) : null,
    next_scheduled: upcoming[0] ? line(upcoming[0]) : null,
    upcoming_list: upcoming.slice(0, UPCOMING_CAP).map(line),
    upcoming_shown: Math.min(upcoming.length, UPCOMING_CAP),
  };
}
