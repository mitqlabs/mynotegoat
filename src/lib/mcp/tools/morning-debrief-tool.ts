/**
 * goat_morning_debrief: weekday-morning overview for the office owner.
 * Read-only. Case Review reuses office Case Flow rules and the shared
 * Case Review patient set. Appointment Check reuses appointmentCheckGroups.
 */
import { z } from "zod";
import { appointmentCheckGroups, type BriefData } from "@/lib/goat-briefs";
import { uniquePatientCount } from "@/lib/case-review-set";
import { normalizeDashboardWorkspaceSettings } from "@/lib/dashboard-workspace-settings";
import { extractLeadingDatePart, type FollowUpItem } from "@/lib/follow-up-queue";
import { buildInitialExamIndex, patientInitialExamIso } from "@/lib/initial-exam-date";
import { isReExamType } from "@/lib/np-objective-trim";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { KEYS, toPatientRecord } from "@/lib/mcp/records";
import { locationArg } from "@/lib/mcp/tools/read-tools";
import { inIntake, intakeIndexOf, loadCaseWorld, officeCaseReviewItems } from "@/lib/mcp/tools/case-context";
import { ageLabel, ageOnOfficeDay } from "@/lib/mcp/tools/case-flow-tool";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { displayName, inScope, isoDateInZone, resolveLocation, usDate, weekdayName, type ToolDef } from "@/lib/mcp/tools/shared";

const DEBRIEF_CATEGORIES = ["X-Ray", "MRI / CT", "Specialist"] as const;
const LIVE_APPT = /cancel|no show|reschedul/i;

const morningDebriefInput = z.object({
  location: locationArg,
});

function toIsoDate(raw: string | undefined): string {
  const us = extractLeadingDatePart(raw ?? "");
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec((raw ?? "").trim());
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : "";
}

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromIso);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toIso);
  if (!a || !b) return null;
  const start = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const end = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((end - start) / 86400000);
}

function patientAppointments(p: PatientRowLite, appts: AppointmentRowLite[]): AppointmentRowLite[] {
  const name = (p.full_name || "").trim().toLowerCase().replace(/\s+/g, " ");
  return appts.filter((a) => a.patient_id === p.id || (!a.patient_id && (a.patient_name || "").trim().toLowerCase().replace(/\s+/g, " ") === name));
}

export type ReExamTiming = {
  re_exam_date: string;
  re_exam_timing: "upcoming" | "past" | "none";
  re_exam_label: string;
};

/** Next booked re-exam on or after today; else latest past; else none. Never a projected date. */
export function reExamTimingFor(
  patient: PatientRowLite,
  appts: AppointmentRowLite[],
  todayIso: string,
): ReExamTiming {
  const dates = new Set<string>();
  for (const a of patientAppointments(patient, appts)) {
    if (!isReExamType(a.appointment_type || "") || LIVE_APPT.test(a.status || "")) continue;
    const iso = toIsoDate(a.date);
    if (iso) dates.add(iso);
  }
  const matrix = patient.matrix ?? {};
  for (const key of ["reExam1", "reExam2", "reExam3"] as const) {
    const iso = toIsoDate(matrix[key]);
    if (iso) dates.add(iso);
  }
  const sorted = [...dates].sort();
  const upcoming = sorted.find((d) => d >= todayIso);
  if (upcoming) {
    return { re_exam_date: usDate(upcoming), re_exam_timing: "upcoming", re_exam_label: usDate(upcoming) };
  }
  const past = [...sorted].reverse().find((d) => d < todayIso);
  if (past) {
    return { re_exam_date: usDate(past), re_exam_timing: "past", re_exam_label: `${usDate(past)} (Past)` };
  }
  return { re_exam_date: "", re_exam_timing: "none", re_exam_label: "No Re-Exam Scheduled" };
}

function initialExamFor(patient: PatientRowLite, appts: AppointmentRowLite[] | null, todayIso: string): { date: string; days: number | null } {
  const saved = (patient.matrix?.initialExam ?? "").trim();
  let iso = toIsoDate(saved);
  if (!iso && appts) {
    const index = buildInitialExamIndex(appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type || "", status: a.status, date: a.date })));
    iso = patientInitialExamIso(toPatientRecord(patient), index);
  }
  return { date: iso ? usDate(iso) : "", days: iso ? daysBetweenIso(iso, todayIso) : null };
}

type DebriefRow = {
  patient: string;
  patient_id: string;
  case_number: string;
  category: string;
  needs: string;
  age_days: number | null;
  age: string;
  sent_to: string;
  re_exam_date?: string;
  re_exam_timing?: ReExamTiming["re_exam_timing"];
  re_exam_label?: string;
  initial_exam_date?: string;
  days_since_initial_exam?: number | null;
};

function groupCaseReview(rows: DebriefRow[]) {
  return DEBRIEF_CATEGORIES.map((category) => {
    const mine = rows.filter((r) => r.category === category);
    const stages = [...new Set(mine.map((r) => r.needs))];
    return {
      category,
      unique_patients: uniquePatientCount(mine.map((r) => ({ patientId: r.patient_id }))),
      row_count: mine.length,
      needs: stages.map((needs) => {
        const group = mine.filter((r) => r.needs === needs);
        return {
          needs,
          unique_patients: uniquePatientCount(group.map((r) => ({ patientId: r.patient_id }))),
          row_count: group.length,
          rows: group,
        };
      }),
    };
  }).filter((c) => c.row_count > 0);
}

function countPhrase(unique: number, rows: number): string {
  const patients = `${unique} Patient${unique === 1 ? "" : "s"}`;
  return rows > unique ? `${patients} (${rows} Rows)` : patients;
}

function rowLine(r: DebriefRow): string {
  const bits = [r.patient, r.case_number, r.needs, r.age];
  if (r.sent_to) bits.push(`Sent To ${r.sent_to}`);
  if (r.re_exam_label) bits.push(r.re_exam_timing === "none" ? r.re_exam_label : `Re-Exam ${r.re_exam_label}`);
  if (r.initial_exam_date) bits.push(`Initial Exam ${r.initial_exam_date}${r.days_since_initial_exam !== null && r.days_since_initial_exam !== undefined ? ` (${r.days_since_initial_exam} Days)` : ""}`);
  return `- ${bits.filter(Boolean).join(" · ")}`;
}

export function morningDebriefText(input: {
  today: string;
  weekday: string;
  location: string;
  caseReview: ReturnType<typeof groupCaseReview>;
  uniquePatients: number;
  rowCount: number;
  noneBooked: Array<{ name: string; detail: string }>;
  runningOut: Array<{ name: string; detail: string }>;
  intake: Array<{ name: string; detail: string }>;
}): string {
  const lines = [
    `Morning Debrief — ${input.weekday}, ${input.today}`,
    input.location,
    "",
    `Case Review — ${countPhrase(input.uniquePatients, input.rowCount)}`,
  ];
  if (!input.caseReview.length) lines.push("Nothing open on X-Ray, MRI / CT, or Specialist.");
  for (const cat of input.caseReview) {
    lines.push(`${cat.category} — ${countPhrase(cat.unique_patients, cat.row_count)}`);
    for (const need of cat.needs) {
      lines.push(`  ${need.needs} — ${countPhrase(need.unique_patients, need.row_count)}`);
      for (const row of need.rows) lines.push(`  ${rowLine(row)}`);
    }
  }
  lines.push("", "Appointment Check");
  lines.push(`No Appointments Booked (${input.noneBooked.length})`);
  if (input.noneBooked.length) for (const r of input.noneBooked) lines.push(`- ${r.name} — ${r.detail}`);
  else lines.push("- None");
  lines.push(`Running Out This Week (${input.runningOut.length})`);
  if (input.runningOut.length) for (const r of input.runningOut) lines.push(`- ${r.name} — ${r.detail}`);
  else lines.push("- None");
  lines.push("", `New Patient Intake (${input.intake.length})`);
  if (input.intake.length) for (const r of input.intake) lines.push(`- ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  else lines.push("- None");
  return lines.join("\n");
}

async function runMorningDebrief(caller: McpCaller, args: z.infer<typeof morningDebriefInput>, now: Date) {
  if (!caller.access.isAdmin) return { ok: false as const, reason: "role" as const, refusal: "The Morning Debrief is for owners and admins." };
  if (caller.access.sectionHidden("reExam")) return { ok: false as const, reason: "area" as const, refusal: "The Case Flow & To-Do panel is hidden for your NoteGoat role, so G.O.A.T. can't show the Morning Debrief for you." };
  const loc = resolveLocation(caller, args.location);
  if (!loc.ok) return { ok: false as const, refusal: loc.refusal };

  const world = await loadCaseWorld(caller, { appointments: true });
  if (!world) return { ok: false as const, refusal: CANT_VERIFY };
  const today = isoDateInZone(now, caller.timezone);
  const patients = world.patients.filter((p) => inScope(caller, loc.scope, p.location_id));
  const byId = new Map(world.patients.map((p) => [p.id, p]));
  const stale = normalizeDashboardWorkspaceSettings(world.kv.get(KEYS.dashboard)).patientFollowUp.staleDaysThreshold;
  const items: FollowUpItem[] = officeCaseReviewItems(caller, world, patients, today).filter((i) => (DEBRIEF_CATEGORIES as readonly string[]).includes(i.category));

  const rows: DebriefRow[] = items
    .map((i) => {
      const age = i.anchorDate ? ageOnOfficeDay(i.anchorDate, today) : null;
      const p = byId.get(i.patientId);
      const row: DebriefRow = {
        patient: displayName(i.patientName),
        patient_id: i.patientId,
        case_number: i.caseNumber || "",
        category: i.category,
        needs: i.stage,
        age_days: age,
        age: ageLabel(age, stale),
        sent_to: i.sentTo || "",
      };
      if (i.category === "MRI / CT" && i.stage === "Needs Referral" && p) {
        const re = reExamTimingFor(p, world.appts ?? [], today);
        const initial = initialExamFor(p, world.appts, today);
        row.re_exam_date = re.re_exam_date;
        row.re_exam_timing = re.re_exam_timing;
        row.re_exam_label = re.re_exam_label;
        row.initial_exam_date = initial.date;
        row.days_since_initial_exam = initial.days;
      }
      return row;
    })
    .sort((a, b) => (b.age_days ?? -Infinity) - (a.age_days ?? -Infinity) || a.patient.localeCompare(b.patient));

  const caseReview = groupCaseReview(rows);
  const uniquePatients = uniquePatientCount(rows.map((r) => ({ patientId: r.patient_id })));

  const appts = world.appts ?? [];
  const brief: BriefData = {
    today,
    patients: patients.map((p) => ({
      id: p.id,
      fullName: displayName(p.full_name),
      caseStatus: p.case_status || "Active",
      locationId: p.location_id ?? undefined,
      firstVisit: p.matrix?.initialExam,
      cash: p.is_cash_patient === true,
    })),
    appointments: appts.map((a) => ({
      id: a.id,
      patientId: a.patient_id,
      patientName: displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name),
      date: a.date,
      startTime: a.start_time,
      status: a.status,
      appointmentType: a.appointment_type,
      location: a.location,
    })),
    tasks: [],
    locations: [],
  };
  const groups = world.appts ? appointmentCheckGroups(brief) : { noneBooked: [], runningOut: [] };
  const intakeCtx = intakeIndexOf(appts, today);
  const intakePatients = patients.filter((p) => !p.is_cash_patient && inIntake(p, intakeCtx));
  const intakeIds = new Set(intakePatients.map((p) => p.id));

  const noneBooked = groups.noneBooked
    .filter((r) => !intakeIds.has(r.patient.id))
    .map((r) => ({
      patient_id: r.patient.id,
      patient: r.patient.fullName,
      last_visit: r.lastVisit ? usDate(r.lastVisit) : "",
      days_ago: r.daysAgo,
      detail: r.lastVisit ? `Last Visit ${usDate(r.lastVisit)} (${r.daysAgo} Day${r.daysAgo === 1 ? "" : "s"} Ago)` : "No Visits Ever",
    }));
  const runningOut = groups.runningOut
    .filter((r) => !intakeIds.has(r.patient.id))
    .map((r) => ({
      patient_id: r.patient.id,
      patient: r.patient.fullName,
      last_this_week: usDate(r.lastThisWeek),
      detail: `Last This Week ${usDate(r.lastThisWeek)}`,
    }));
  const intake = intakePatients
    .slice()
    .sort((a, b) => displayName(a.full_name).localeCompare(displayName(b.full_name)))
    .map((p) => ({
      patient_id: p.id,
      patient: displayName(p.full_name),
      phone: p.phone || "",
      detail: p.phone?.trim() ? p.phone : "No Phone Yet",
    }));

  noteTitsRule("GEN-08");

  const todayUs = usDate(today);
  const weekday = weekdayName(today);
  const text = morningDebriefText({
    today: todayUs,
    weekday,
    location: loc.scope.words,
    caseReview,
    uniquePatients,
    rowCount: rows.length,
    noneBooked: noneBooked.map((r) => ({ name: r.patient, detail: r.detail })),
    runningOut: runningOut.map((r) => ({ name: r.patient, detail: r.detail })),
    intake: intake.map((r) => ({ name: r.patient, detail: r.detail })),
  });

  return {
    ok: true as const,
    data: {
      today: todayUs,
      weekday,
      location_scope: loc.scope.words,
      schedule_known: world.appts !== null,
      case_review: {
        unique_patients: uniquePatients,
        row_count: rows.length,
        categories: caseReview,
      },
      appointment_check: {
        no_appointments_booked: noneBooked,
        running_out_this_week: runningOut,
      },
      new_patient_intake: {
        count: intake.length,
        patients: intake,
      },
      text,
    },
  };
}

export const morningDebriefTool: ToolDef<typeof morningDebriefInput> = {
  name: "goat_morning_debrief",
  title: "Morning Debrief",
  description:
    "Read-only weekday Morning Debrief for the office owner. Case Review uses the office's Case Flow settings, overrides, and cleared tasks, limited to X-Ray, MRI / CT, and Specialist. New Patient Intake and Case Closed statuses are left out of Case Review. No calendar-year filter. Counts are unique patients, with row counts when a patient has more than one row. MRI Needs Referral rows include the next booked Re-Exam on or after today, else the latest past Re-Exam labeled Past, else No Re-Exam Scheduled, plus the Initial Exam date and days since it (office local date). Appointment Check reuses the G.O.A.T. Page groups (No Appointments Booked, Running Out This Week). Patients still in New Patient Intake are listed only under New Patient Intake. Also returns a compact text version of the whole debrief.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: morningDebriefInput,
  run: runMorningDebrief,
};
