/**
 * Phase 1A read-only G.O.A.T. Connector tools (Phase 1B tools: case-tools.ts, office-tools.ts):
 *   goat_whoami, goat_search_patients, goat_get_patient, goat_schedule_day, goat_visits.
 * Nothing here writes. Each tool checks the same page access the screens use.
 */
import { z } from "zod";
import { apptStatus, type GoatApptStatus } from "@/lib/goat-appointments";
import { matchesPatientListQuery } from "@/lib/patient-name-match";
import { searchDigits } from "@/lib/search-match";
import { isInNewPatientIntake } from "@/lib/patient-list-intake";
import { chiefComplaintsFor } from "@/lib/mcp/chief-complaints";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { initialExamWithFallback } from "@/lib/mcp/tools/snapshot-tool";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { locationLabel } from "@/lib/office-settings";
import { MCP_AREAS, roleLabel } from "@/lib/mcp/access";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import {
  attorneyWords,
  displayName,
  inScope,
  isoDateInZone,
  locationName,
  officeLocations,
  parseDateInput,
  patientById,
  refuseArea,
  resolveLocation,
  time12,
  usDate,
  weekdayName,
  type ToolDef,
  type ToolResult,
} from "@/lib/mcp/tools/shared";
import { CANT_VERIFY } from "@/lib/mcp/session";
import { loadPatients } from "@/lib/mcp/data";
import { billingSummaryFor } from "@/lib/mcp/billing-summary";
import { isAttended, visitSummary } from "@/lib/mcp/visit-summary";
import { newPatientsForDay } from "@/lib/mcp/new-patients";

export const LIST_CAP = 50;

export const locationArg = z
  .string()
  .max(80)
  .optional()
  .describe('"all" (default), a location nickname or id, or "no-office".');

/** Stored status → plain words (spec: Check Out = checked out, an attended visit). */
const STATUS_WORDS: Record<GoatApptStatus, string> = {
  Scheduled: "scheduled",
  "Checked In": "checked in",
  "Checked Out": "checked out",
  Canceled: "canceled",
  "No Show": "a no-show",
  Rescheduled: "rescheduled",
};

export function statusWords(status: GoatApptStatus, isoDate: string, today: string): string {
  if (status === "Scheduled" && isoDate < today) return "never checked in";
  return STATUS_WORDS[status];
}

export function patientSummary(caller: McpCaller, p: PatientRowLite) {
  const a = attorneyWords(p.attorney);
  return {
    patient_id: p.id,
    name: displayName(p.full_name),
    stored_name: p.full_name,
    dob: p.dob || "",
    phone: p.phone || "",
    status: p.case_status || "Active",
    cash_patient: p.is_cash_patient === true,
    attorney: p.is_cash_patient ? "" : a.attorney,
    date_of_injury: p.is_cash_patient ? "" : p.date_of_loss || "",
    case_number: p.is_cash_patient ? "" : caseNumberOf({ dateOfLoss: p.date_of_loss || "", fullName: p.full_name || "", matrix: p.matrix ?? undefined }),
    location: locationName(caller, p.location_id),
  };
}

export function patientMatches(p: PatientRowLite, query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (p.id === q) return true;
  const fields = [p.full_name, displayName(p.full_name), p.dob, p.attorney, caseNumberOf({ dateOfLoss: p.date_of_loss || "", fullName: p.full_name || "", matrix: p.matrix ?? undefined })];
  if (searchDigits(q).length >= 7) fields.push(p.phone);
  return matchesPatientListQuery(q, fields);
}

/** One patient from a name or id; two or more come back as a question. */
export function pickPatient(caller: McpCaller, patients: PatientRowLite[], query: string): ToolResult | { patient: PatientRowLite } {
  const exact = patients.find((p) => p.id === query.trim());
  if (exact) return { patient: exact };
  const hits = patients.filter((p) => patientMatches(p, query));
  if (!hits.length) return { ok: false, refusal: `G.O.A.T. couldn't find a patient matching "${query}".` };
  if (hits.length > 1) {
    return {
      ok: true,
      data: {
        needs_choice: true,
        question: `More than one chart matches "${query}". Ask which one they mean before answering.`,
        matches: hits.slice(0, 10).map((p) => patientSummary(caller, p)),
      },
    };
  }
  return { patient: hits[0] };
}

export function visitsFor(p: PatientRowLite, appts: AppointmentRowLite[]): AppointmentRowLite[] {
  const name = (p.full_name || "").trim().toLowerCase();
  return appts.filter((a) => a.patient_id === p.id || (!a.patient_id && name && (a.patient_name || "").trim().toLowerCase() === name));
}

export function visitLine(caller: McpCaller, a: AppointmentRowLite, today: string, patient?: PatientRowLite) {
  const s = apptStatus(a.status);
  return {
    appointment_id: a.id,
    date: usDate(a.date),
    weekday: weekdayName(a.date),
    time: time12(a.start_time),
    type: a.appointment_type || "",
    status: s,
    status_words: statusWords(s, a.date, today),
    provider: a.provider || "",
    room: a.room || "",
    // Always the name on the patient's file (not the copy saved on the visit).
    ...(patient ? { patient_id: patient.id, patient: displayName(patient.full_name) } : { patient: displayName(a.patient_name || "") }),
    location: patient ? locationName(caller, patient.location_id) : a.location || "",
  };
}

// ---------------------------------------------------------------------------

export const whoamiTool: ToolDef = {
  name: "goat_whoami",
  title: "Who Am I",
  description:
    "Who is signed in, their role, the office name, the office timezone and today's date there, the locations, and which NoteGoat areas this person can open. Call this first in a conversation.",
  kind: "read",
  area: null,
  input: z.object({}),
  async run(caller, _args, now) {
    const today = isoDateInZone(now, caller.timezone);
    const locs = officeLocations(caller);
    const main = locs.find((l) => l.id === caller.mainLocationId);
    return {
      ok: true,
      data: {
        person: caller.label,
        role: roleLabel(caller.access.roleTier),
        office: caller.office.officeName || "",
        demo_office: caller.demo,
        timezone: caller.timezone,
        today: usDate(today),
        today_weekday: weekdayName(today),
        locations: locs.map((l) => ({ id: l.id, nickname: locationLabel(l), city: l.city || "" })),
        usual_location: main ? locationLabel(main) : "",
        can_open: MCP_AREAS.filter((a) => caller.access.canView(a.feature)).map((a) => a.label),
        cannot_open: MCP_AREAS.filter((a) => !caller.access.canView(a.feature)).map((a) => a.label),
        claim_document: caller.office.claimDocument === "lop" ? "LOP" : "Lien",
        soap_text_shared: false,
        read_only: true,
      },
    };
  },
};

const searchInput = z.object({
  query: z.string().min(1).max(120).describe("Name (any order, e.g. Maria or Garcia Maria), phone, DOB, case number, or patient id."),
  location: locationArg,
  status: z.string().max(40).optional().describe("Only this case status, e.g. Active or Discharged."),
  attorney: z.string().max(120).optional().describe("Only charts whose attorney contains this."),
});

export const searchPatientsTool: ToolDef<typeof searchInput> = {
  name: "goat_search_patients",
  title: "Search Patients",
  description:
    "Find patient charts by name, phone, DOB, case number or id. When more than one chart matches, list them and ask which one; never pick one on a guess.",
  kind: "read",
  area: "patients",
  input: searchInput,
  async run(caller, args) {
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, refusal: CANT_VERIFY };
    const status = (args.status ?? "").trim().toLowerCase();
    const atty = (args.attorney ?? "").trim().toLowerCase();
    const hits = patients
      .filter((p) => patientMatches(p, args.query))
      .filter((p) => inScope(caller, loc.scope, p.location_id))
      .filter((p) => !status || (p.case_status || "Active").toLowerCase() === status)
      .filter((p) => !atty || (p.attorney || "").toLowerCase().includes(atty))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
    return {
      ok: true,
      data: {
        location_scope: loc.scope.words,
        count: hits.length,
        shown: Math.min(hits.length, LIST_CAP),
        needs_choice: hits.length > 1,
        patients: hits.slice(0, LIST_CAP).map((p) => patientSummary(caller, p)),
      },
    };
  },
};

const getPatientInput = z.object({ ...patientLookupShape });

export const getPatientTool: ToolDef<typeof getPatientInput> = {
  name: "goat_get_patient",
  title: "Patient Details",
  description:
    "For questions about one patient, call goat_patient_snapshot first: it returns this plus the rest of the patient's summary, visits, referrals, files and notes in one call. One patient's chart basics and case: phone, DOB, location, alerts, attorney (\"no attorney\" for Self), date of injury, case number, case status, whether they are still in New Patient Intake, chief_complaints (the Chief Complaints section under Objective in the INITIAL visit's note, with its date, visit type and signed flag; complaint sections from later notes, if any, are listed separately as later_complaints; only for people who can open notes), key case dates (including discharge and R&B sent), their last checked-out and next scheduled visit when this person can open the Schedule, and a billing_summary (total billed, total paid, balance owed, visits with charges, last payment date) for people who can see billing figures. For questions like \"when was X discharged\" or about a case's status, include the billing summary in the answer. No SOAP text.",
  kind: "read",
  area: "patients",
  input: getPatientInput,
  async run(caller, args, now) {
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, refusal: CANT_VERIFY };
    const who = patientArgOf(args);
    if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
    const pick = pickPatient(caller, patients, who);
    if (!("patient" in pick)) return pick;
    const p = pick.patient;
    const today = isoDateInZone(now, caller.timezone);
    const canSchedule = caller.access.canView("appointments");
    const m = p.matrix ?? {};
    const initialBlank = !((m.initialExam ?? "").trim()) || (m.initialExam ?? "").trim() === "-";
    // Independent lookups run side by side.
    const [apptRes, billing, complaints, fallbackEnc] = await Promise.all([
      canSchedule || initialBlank ? caller.reader.appointments(caller.workspaceId, { patientIds: [p.id], includeUnlinked: true }) : Promise.resolve(null),
      billingSummaryFor(caller, p),
      chiefComplaintsFor(caller, p.id, (p.matrix ?? {}).initialExam),
      initialBlank ? caller.reader.encounters(caller.workspaceId, { patientIds: [p.id] }) : Promise.resolve(null),
    ]);
    let visits: AppointmentRowLite[] = [];
    let visitsKnown = false;
    if (canSchedule && apptRes?.ok) {
      visits = visitsFor(p, apptRes.data);
      visitsKnown = true;
    }
    const hidden = caller.access.sectionHidden;
    const caseDates: Record<string, string> = {};
    const put = (key: string, label: string) => {
      const v = (m[key] ?? "").trim();
      if (v && v !== "-") caseDates[label] = v;
    };
    put("initialExam", "initial_exam");
    let initialExamFallback: ReturnType<typeof initialExamWithFallback> | null = null;
    if (initialBlank) {
      const allVisits = apptRes?.ok ? visitsFor(p, apptRes.data) : [];
      const encs = fallbackEnc?.ok ? fallbackEnc.data.filter((e) => e.patient_id === p.id) : [];
      initialExamFallback = initialExamWithFallback("", encs, allVisits);
      if (initialExamFallback.fallback) caseDates.initial_exam = initialExamFallback.date;
    }
    if (!hidden("reExam")) {
      put("reExam1", "re_exam_1");
      put("reExam2", "re_exam_2");
      put("reExam3", "re_exam_3");
    }
    if (!hidden("additionalDetails")) {
      put("discharge", "discharge");
      put("rbSent", "rb_sent");
    }
    const lastSeen = visits.filter((v) => apptStatus(v.status) === "Checked Out" && v.date <= today).at(-1);
    const lastAttended = visits.filter((v) => isAttended(v.status) && v.date <= today).at(-1);
    const next = visits.find((v) => apptStatus(v.status) === "Scheduled" && v.date >= today);
    const intake = isInNewPatientIntake(
      { id: p.id, fullName: p.full_name, attorney: p.attorney, isCashPatient: p.is_cash_patient === true, matrix: { initialExam: m.initialExam } },
      visits.map((v) => ({ patientId: v.patient_id, patientName: v.patient_name, appointmentType: v.appointment_type, status: v.status, date: v.date, startTime: v.start_time })),
      today,
    );
    return {
      ok: true,
      about: { id: p.id, name: displayName(p.full_name) },
      data: {
        ...patientSummary(caller, p),
        sex: p.sex || "",
        email: p.email || "",
        address: p.address || "",
        alerts: (p.alerts ?? []).filter((a) => typeof a === "string" && a.trim()),
        in_new_patient_intake: intake,
        billing_summary: billing,
        case_dates: caseDates,
        chief_complaints: complaints,
        ...(initialExamFallback?.fallback ? { initial_exam_fallback: { date: initialExamFallback.date, fallback: true, from: initialExamFallback.fallback_from, note: "The Initial Exam box is blank, so this is the first visit date (fallback)." } } : {}),
        related_cases: hidden("relatedCases") ? [] : (p.related_cases ?? []).map((r) => ({ patient_id: r.patientId, name: displayName(r.fullName), date_of_injury: r.dateOfLoss })),
        visits: !canSchedule
          ? { available: false, why: "This person can't open the Schedule." }
          : !visitsKnown
            ? { available: false, why: "The schedule couldn't be read just now." }
            : {
                available: true,
                last_checked_out: lastSeen ? visitLine(caller, lastSeen, today, p) : null,
                last_attended: lastAttended ? visitLine(caller, lastAttended, today, p) : null,
                next_scheduled: next ? visitLine(caller, next, today, p) : null,
              },
      },
    };
  },
};

/**
 * The next visit still to come on that day: for today, the earliest visit still
 * Scheduled at or after the office's current time (else the earliest still
 * Scheduled today); for another day, the earliest visit still Scheduled.
 */
function nextUp(caller: McpCaller, rows: AppointmentRowLite[], byId: Map<string, PatientRowLite>, day: string, today: string, now: Date) {
  if (day < today) return null;
  const open = rows.filter((a) => apptStatus(a.status) === "Scheduled").sort((a, b) => (a.start_time || "").localeCompare(b.start_time || ""));
  let pick = open[0];
  if (day === today) {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: caller.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
    const hhmm = `${String(Number(get("hour")) % 24).padStart(2, "0")}:${get("minute")}`;
    pick = open.find((a) => (a.start_time || "") >= hhmm) ?? open[0];
  }
  return pick ? visitLine(caller, pick, today, byId.get(pick.patient_id)) : null;
}

const scheduleInput = z.object({
  date: z.string().max(20).optional().describe('Day to show: "today" (default), "tomorrow", YYYY-MM-DD or MM/DD/YYYY. Today is in the office timezone.'),
  location: locationArg,
  unchecked_in_only: z.boolean().optional().describe("Only visits still Scheduled (not checked in yet)."),
});

export const scheduleDayTool: ToolDef<typeof scheduleInput> = {
  name: "goat_schedule_day",
  title: "Schedule And New Patients For A Day",
  description:
    "The schedule for one day: time, patient, visit type, status, provider, room, and location, plus counts by status. \"Who hasn't checked in\" means visits still Scheduled that day. " +
    "For any new-patient question (\"who do I have left for new patients today\", \"new patients today\", \"new patient intake\"), use this tool and answer from its new_patients part: " +
    "new patients means BOTH the new-patient visits booked that day (Booked Today) AND everyone still in New Patient Intake, including people not booked yet and people with no case. Always list both groups.",
  kind: "read",
  area: "appointments",
  input: scheduleInput,
  async run(caller, args, now) {
    const today = isoDateInZone(now, caller.timezone);
    const day = parseDateInput(args.date, today);
    if (!day) return { ok: false, refusal: `G.O.A.T. couldn't read the date "${args.date}". Try MM/DD/YYYY.` };
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const canPatients = caller.access.canView("patients");
    // New Patient Intake depends on every visit, so when it is needed the whole
    // schedule is read ONCE and the day is picked from it (no second read).
    const [appts, patients] = await Promise.all([caller.reader.appointments(caller.workspaceId, canPatients ? {} : { from: day, to: day }), loadPatients(caller)]);
    if (!appts.ok || !patients) return { ok: false, refusal: CANT_VERIFY };
    const dayAppts = canPatients ? appts.data.filter((a) => a.date === day) : appts.data;
    const byId = patientById(patients);
    const rows = dayAppts
      .filter((a) => inScope(caller, loc.scope, byId.get(a.patient_id)?.location_id))
      .filter((a) => !args.unchecked_in_only || apptStatus(a.status) === "Scheduled");
    const counts: Record<string, number> = {};
    for (const a of rows) {
      const s = apptStatus(a.status);
      counts[s] = (counts[s] ?? 0) + 1;
    }
    let newPatients: unknown = { available: false, why: "Your NoteGoat role can't open the Patient List, so G.O.A.T. can't check New Patient Intake." };
    if (canPatients) {
      newPatients = newPatientsForDay({ caller, scope: loc.scope, day, today, patients, appts: appts.data });
    }
    return {
      ok: true,
      data: {
        new_patients: newPatients,
        date: usDate(day),
        weekday: weekdayName(day),
        is_today: day === today,
        location_scope: loc.scope.words,
        total: rows.length,
        counts_by_status: counts,
        next_up: nextUp(caller, rows, byId, day, today, now),
        shown: Math.min(rows.length, 100),
        visits: rows.slice(0, 100).map((a) => visitLine(caller, a, today, byId.get(a.patient_id))),
      },
    };
  },
};

const visitsInput = z.object({
  patient: z.string().min(1).max(120).describe("Patient id or name."),
  kind: z
    .enum(["summary", "left", "last", "next", "completed", "missed", "range"])
    .describe(
      "summary = all visit counts (attended = checked in + checked out, checked in, checked out, upcoming, never checked in, no-shows, canceled, rescheduled), last attended, next scheduled, and the upcoming list, in one call. left = upcoming visits still Scheduled, split by type. last = the last attended visit (checked in or checked out). next = the next Scheduled visit. completed = attended visits (checked in or checked out). missed = no-shows. range = every visit between date_from and date_to.",
    ),
  type_query: z.string().max(80).optional().describe("Only visit types containing this, e.g. Re-Exam or Decompression."),
  date_from: z.string().max(20).optional().describe("YYYY-MM-DD or MM/DD/YYYY (range, completed, missed)."),
  date_to: z.string().max(20).optional().describe("YYYY-MM-DD or MM/DD/YYYY (range, completed, missed)."),
});

const VISIT_DEFINITIONS: Record<z.infer<typeof visitsInput>["kind"], string> = {
  left: "Appointments left means upcoming visits from today on that are still marked Scheduled. Treatment plans and packages are not counted.",
  summary: "All of this patient's visits on the schedule, counted by what happened. Attended = checked in + checked out.",
  last: "The last visit means the most recent attended visit (checked in or checked out).",
  next: "The next visit means the earliest visit from today on that is still Scheduled.",
  completed: "Completed visits are attended visits: checked in or checked out.",
  missed: "Missed visits are visits marked No Show.",
  range: "Every visit on the schedule in that date range, with what happened to each one.",
};

export const visitsTool: ToolDef<typeof visitsInput> = {
  name: "goat_visits",
  title: "Patient Visits",
  description:
    "Answers one patient's appointment questions from the schedule only. For questions about one patient, goat_patient_snapshot already includes these visit counts. Use kind summary for all visit counts plus last attended, next scheduled, and the upcoming list in one call; or how many are left (split by type), the last attended visit, the next visit, how many were completed (attended: checked in or checked out) or missed, or the visits in a date range.",
  kind: "read",
  area: "appointments",
  input: visitsInput,
  async run(caller, args, now) {
    if (!caller.access.canView("patients")) return refuseArea(caller, "patients");
    const today = isoDateInZone(now, caller.timezone);
    const from = args.date_from ? parseDateInput(args.date_from, today) : null;
    const to = args.date_to ? parseDateInput(args.date_to, today) : null;
    if ((args.date_from && !from) || (args.date_to && !to)) return { ok: false, refusal: "G.O.A.T. couldn't read one of those dates. Try MM/DD/YYYY." };
    if (args.kind === "range" && (!from || !to)) return { ok: false, refusal: "Which dates? A range needs a start date and an end date." };
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, refusal: CANT_VERIFY };
    const pick = pickPatient(caller, patients, args.patient);
    if (!("patient" in pick)) return pick;
    const p = pick.patient;
    const res = await caller.reader.appointments(caller.workspaceId, { patientIds: [p.id], includeUnlinked: true });
    if (!res.ok) return { ok: false, refusal: CANT_VERIFY };
    const tq = (args.type_query ?? "").trim().toLowerCase();
    let visits = visitsFor(p, res.data).filter((v) => !tq || (v.appointment_type || "").toLowerCase().includes(tq));
    const inRange = (v: AppointmentRowLite) => (!from || v.date >= from) && (!to || v.date <= to);
    const line = (v: AppointmentRowLite) => visitLine(caller, v, today, p);
    const base = { patient_id: p.id, patient: displayName(p.full_name), kind: args.kind, type_filter: args.type_query ?? "", definition: VISIT_DEFINITIONS[args.kind] };

    switch (args.kind) {
      case "left": {
        visits = visits.filter((v) => v.date >= today && apptStatus(v.status) === "Scheduled");
        const byType: Record<string, number> = {};
        for (const v of visits) byType[v.appointment_type || "Visit"] = (byType[v.appointment_type || "Visit"] ?? 0) + 1;
        const all = visitsFor(p, res.data);
        const lastSeen = all.filter((v) => apptStatus(v.status) === "Checked Out" && v.date <= today).at(-1);
        const lastAtt = all.filter((v) => isAttended(v.status) && v.date <= today).at(-1);
        return {
          ok: true,
          data: { ...base, count: visits.length, by_type: byType, next: visits[0] ? line(visits[0]) : null, last_booked: visits.at(-1) ? line(visits.at(-1)!) : null, last_checked_out: lastSeen ? line(lastSeen) : null, last_attended: lastAtt ? line(lastAtt) : null },
        };
      }
      case "summary": {
        return { ok: true, data: { ...base, ...visitSummary(caller, p, visits, today) } };
      }
      case "last": {
        const v = visits.filter((x) => isAttended(x.status) && x.date <= today).at(-1);
        return { ok: true, data: { ...base, found: Boolean(v), visit: v ? line(v) : null } };
      }
      case "next": {
        const v = visits.find((x) => apptStatus(x.status) === "Scheduled" && x.date >= today);
        return { ok: true, data: { ...base, found: Boolean(v), visit: v ? line(v) : null } };
      }
      case "completed":
      case "missed": {
        const hits = visits.filter((v) => (args.kind === "completed" ? isAttended(v.status) : apptStatus(v.status) === "No Show") && inRange(v));
        const split =
          args.kind === "completed"
            ? { checked_in: hits.filter((v) => apptStatus(v.status) === "Checked In").length, checked_out: hits.filter((v) => apptStatus(v.status) === "Checked Out").length }
            : {};
        return { ok: true, data: { ...base, date_from: from ? usDate(from) : "", date_to: to ? usDate(to) : "", count: hits.length, ...split, visits: hits.slice(-LIST_CAP).map(line) } };
      }
      case "range": {
        const hits = visits.filter(inRange);
        const counts: Record<string, number> = {};
        for (const v of hits) counts[apptStatus(v.status)] = (counts[apptStatus(v.status)] ?? 0) + 1;
        return { ok: true, data: { ...base, date_from: usDate(from!), date_to: usDate(to!), count: hits.length, counts_by_status: counts, visits: hits.slice(0, 100).map(line) } };
      }
    }
  },
};

/** Phase 1A tool list (all read-only). */
export const READ_TOOLS: ToolDef[] = [
  whoamiTool,
  searchPatientsTool as unknown as ToolDef,
  getPatientTool as unknown as ToolDef,
  scheduleDayTool as unknown as ToolDef,
  visitsTool as unknown as ToolDef,
];

