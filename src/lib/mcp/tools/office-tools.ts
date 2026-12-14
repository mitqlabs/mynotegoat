/**
 * Phase 1B read-only G.O.A.T. Connector tools: the daily briefing, what needs
 * attention today, key dates, contacts, and a patient's file names.
 * Nothing here writes. Admin-only boxes stay admin-only; money needs billing.
 */
import { z } from "zod";
import { buildGoatPageModel } from "@/lib/goat-page-model";
import { nextOpenOfficeDay, todayVisitGroups } from "@/lib/goat-board";
import { ADMIN_ONLY_REPLY, appointmentCheck, quickBiz, type BriefData } from "@/lib/goat-briefs";
import { caseReviewAnswer } from "@/lib/goat-pipeline";
import { buildCloseout } from "@/lib/goat-closeout";
import { goatGreeting } from "@/lib/goat-greeting";
import { findClosedKeyDateForDate, formatKeyDateHours, normalizeKeyDates } from "@/lib/key-dates";
import { normalizeScheduleSettings } from "@/lib/schedule-settings";
import { apptStatus } from "@/lib/goat-appointments";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { loadKv } from "@/lib/mcp/data";
import { newPatientsForDay } from "@/lib/mcp/new-patients";
import { KEYS, normalizeBilling, normalizeContacts, normalizeFolders, patientFolderIds, patientMoney, toScheduleRecord } from "@/lib/mcp/records";
import { LIST_CAP, locationArg, pickPatient } from "@/lib/mcp/tools/read-tools";
import { canSeeMoney, caseFlowItems, inIntake, intakeIndexOf, isOpenCase, loadCaseWorld, openTasks, type CaseWorld } from "@/lib/mcp/tools/case-context";
import { addDaysIso, displayName, inScope, isoDateInZone, resolveLocation, time12, usDate, weekdayName, type LocationScope, type ToolDef } from "@/lib/mcp/tools/shared";

/** Office wall-clock hour and minute for `now`. */
export function officeClock(now: Date, timeZone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { hour: get("hour") % 24, minute: get("minute") };
}

/** A Date whose LOCAL fields are the office wall clock (for helpers that read getHours()). */
function wallClockDate(now: Date, timeZone: string): Date {
  const iso = isoDateInZone(now, timeZone);
  const { hour, minute } = officeClock(now, timeZone);
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, hour, minute);
}

const hhmm = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

function scopedAppts(caller: McpCaller, scope: LocationScope, appts: AppointmentRowLite[], patients: PatientRowLite[]): AppointmentRowLite[] {
  const byId = new Map(patients.map((p) => [p.id, p]));
  return appts.filter((a) => {
    const p = byId.get(a.patient_id);
    return inScope(caller, scope, p ? p.location_id : null);
  });
}

function briefAppts(appts: AppointmentRowLite[], byId: Map<string, PatientRowLite>) {
  return appts.map((a) => ({
    id: a.id,
    patientId: a.patient_id,
    patientName: displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name),
    date: a.date,
    startTime: a.start_time,
    status: a.status,
    appointmentType: a.appointment_type,
    location: a.location,
  }));
}

interface AttentionInput {
  caller: McpCaller;
  world: CaseWorld;
  scope: LocationScope;
  today: string;
  nowHHMM: string;
}

/** The short "what needs attention" list, in priority order. */
function attentionItems({ caller, world, scope, today, nowHHMM }: AttentionInput): string[] {
  const out: string[] = [];
  const patients = world.patients.filter((p) => inScope(caller, scope, p.location_id));
  const byId = new Map(world.patients.map((p) => [p.id, p]));
  if (world.appts) {
    const day = scopedAppts(caller, scope, world.appts, world.patients).filter((a) => a.date === today);
    const late = day.filter((a) => apptStatus(a.status) === "Scheduled" && a.start_time && a.start_time < nowHHMM);
    if (late.length) out.push(`${late.length} visit${late.length === 1 ? "" : "s"} today past start time and not checked in: ${late.slice(0, 8).map((a) => `${displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name)} (${time12(a.start_time)})`).join(", ")}.`);
    const noShow = day.filter((a) => apptStatus(a.status) === "No Show");
    if (noShow.length) out.push(`${noShow.length} no-show${noShow.length === 1 ? "" : "s"} today to rebook: ${noShow.slice(0, 8).map((a) => displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name)).join(", ")}.`);
    const index = intakeIndexOf(world.appts, today);
    const intake = patients.filter((p) => !p.is_cash_patient && inIntake(p, index));
    if (intake.length) out.push(`${intake.length} new patient${intake.length === 1 ? "" : "s"} in New Patient Intake (not seen yet, booked or not): ${intake.slice(0, 8).map((p) => displayName(p.full_name)).join(", ")}.`);
  }
  if (!caller.access.sectionHidden("reExam")) {
    const tasks = openTasks(world).filter((t) => !t.done);
    const overdue = tasks.filter((t) => t.dueDate && t.dueDate < today);
    const dueToday = tasks.filter((t) => t.dueDate === today);
    if (overdue.length) out.push(`${overdue.length} overdue to-do${overdue.length === 1 ? "" : "s"}: ${overdue.slice(0, 5).map((t) => t.title).join("; ")}.`);
    if (dueToday.length) out.push(`${dueToday.length} to-do${dueToday.length === 1 ? "" : "s"} due today: ${dueToday.slice(0, 5).map((t) => t.title).join("; ")}.`);
    const flow = caseFlowItems(caller, world, patients);
    const overdueFlow = flow.filter((i) => /overdue|not scheduled|no report|not sent/i.test(i.stage));
    if (overdueFlow.length) out.push(`${overdueFlow.length} Case Flow item${overdueFlow.length === 1 ? "" : "s"} need follow-up (for example ${overdueFlow.slice(0, 3).map((i) => `${displayName(i.patientName)}: ${i.category} ${i.stage}`).join("; ")}).`);
  }
  const alerts = patients.filter((p) => !isClosedish(caller, p) && (p.alerts ?? []).some((a) => typeof a === "string" && a.trim()));
  if (alerts.length) out.push(`${alerts.length} open chart${alerts.length === 1 ? " has" : "s have"} alerts: ${alerts.slice(0, 5).map((p) => displayName(p.full_name)).join(", ")}.`);
  return out;
}

function isClosedish(caller: McpCaller, p: PatientRowLite) {
  const s = (p.case_status || "Active").toLowerCase();
  return caller.closedStatuses.some((c) => c.toLowerCase() === s);
}

const scopeInput = z.object({ location: locationArg });

export const attentionTodayTool: ToolDef<typeof scopeInput> = {
  name: "goat_attention_today",
  title: "What Needs Attention",
  description:
    "A short, prioritized list of what needs attention today: late check-ins, no-shows to rebook, New Patient Intake, overdue and due-today to-dos, Case Flow follow-ups, and charts with alerts.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: scopeInput,
  async run(caller, args, now) {
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const world = await loadCaseWorld(caller, { appointments: true });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const today = isoDateInZone(now, caller.timezone);
    const clock = officeClock(now, caller.timezone);
    const items = attentionItems({ caller, world, scope: loc.scope, today, nowHHMM: hhmm(clock.hour, clock.minute) });
    return {
      ok: true,
      data: {
        today: usDate(today),
        weekday: weekdayName(today),
        location_scope: loc.scope.words,
        schedule_known: world.appts !== null,
        count: items.length,
        needs_attention: items.length ? items : ["Nothing urgent right now."],
      },
    };
  },
};

export const dailyBriefingTool: ToolDef<typeof scopeInput> = {
  name: "goat_daily_briefing",
  title: "Daily Briefing",
  description:
    "The G.O.A.T. page briefing: greeting, Today's Schedule (new patients, seen, no-shows, rebook, canceled), the next open office day, New Patient Intake, new_patients (Booked Today plus In New Patient Intake, Not Booked: new-patient questions must include both), To-Do's & Alerts, Case Snapshot, and End of Day handoff. Owners and admins also get Appointment Check, Quick Biz, and Case Review. G.O.A.T. Mail is not in G.O.A.T.+ yet.",
  kind: "read",
  area: null,
  heavy: true,
  input: scopeInput,
  async run(caller, args, now) {
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const canPatients = caller.access.canView("patients");
    const canSchedule = caller.access.canView("appointments");
    const today = isoDateInZone(now, caller.timezone);
    const clock = officeClock(now, caller.timezone);
    const base = {
      greeting: goatGreeting(clock.hour),
      today: usDate(today),
      weekday: weekdayName(today),
      office: caller.office.officeName || "",
      location_scope: loc.scope.words,
      goat_mail: "G.O.A.T. Mail isn't available through G.O.A.T.+ yet. Check it on the G.O.A.T. page.",
    };
    if (!canPatients && !canSchedule) return { ok: true, data: { ...base, note: "Your NoteGoat role can't open the Patient List or the Schedule, so there's nothing else to brief." } };
    const world = await loadCaseWorld(caller, { appointments: true });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const kv = (await loadKv(caller, [KEYS.keyDates, KEYS.schedule])) ?? new Map();
    const patients = world.patients.filter((p) => inScope(caller, loc.scope, p.location_id));
    const byId = new Map(world.patients.map((p) => [p.id, p]));
    const appts = world.appts ? scopedAppts(caller, loc.scope, world.appts, world.patients) : null;
    const visits = appts ? briefAppts(appts, byId) : [];
    const keyDates = normalizeKeyDates(kv.get(KEYS.keyDates));
    const settings = normalizeScheduleSettings(kv.get(KEYS.schedule));
    const data: Record<string, unknown> = { ...base };

    if (appts) {
      const groups = todayVisitGroups(visits, today);
      const day = visits.filter((v) => v.date === today && v.status !== "Canceled");
      const closedToday = findClosedKeyDateForDate(keyDates, today);
      data.todays_schedule = {
        office_closed_today: closedToday ? closedToday.reason || "Closed" : "",
        visits: day.length,
        groups: groups.map((g) => ({ label: g.label, count: g.rows.length, patients: g.rows.slice(0, 20).map((r) => r.name) })),
        still_scheduled: day.filter((v) => v.status === "Scheduled").length,
        checked_in: day.filter((v) => v.status === "Check In").length,
      };
      const next = nextOpenOfficeDay(today, settings, keyDates);
      const nextVisits = visits.filter((v) => v.date === next.date && v.status !== "Canceled");
      data.next_open_day = next.closed
        ? { date: usDate(next.date), note: "No open office day found soon." }
        : { date: usDate(next.date), weekday: weekdayName(next.date), visits: nextVisits.length, new_patients: nextVisits.filter((v) => /new patient|initial/i.test(v.appointmentType || "")).length };
    } else {
      data.todays_schedule = { available: false, why: canSchedule ? "The schedule couldn't be read just now." : "Your role can't open the Schedule." };
    }

    if (canPatients) {
      const model = buildGoatPageModel({
        now: wallClockDate(now, caller.timezone),
        officeName: caller.office.officeName || "",
        patients: patients.map((p) => ({ id: p.id, fullName: displayName(p.full_name), phone: p.phone, attorney: p.attorney, caseStatus: p.case_status || "Active", isCashPatient: p.is_cash_patient === true, matrix: p.matrix ?? undefined })),
        appointments: (appts ?? []).map(toScheduleRecord),
        closedStatuses: caller.closedStatuses,
      });
      data.new_patient_intake = { count: model.intake.length, patients: model.intake.slice(0, 20).map((r) => ({ name: r.name, phone: r.detail })) };
      if (appts) data.new_patients = newPatientsForDay({ caller, scope: loc.scope, day: today, today, patients: world.patients, appts: world.appts ?? [] });
      data.case_snapshot = {
        open_cases: model.snapshot.openCases,
        awaiting_rb: model.snapshot.awaitingRb,
        missing_lien: model.snapshot.missingLien,
        in_intake: model.snapshot.inIntake,
      };
      if (!caller.access.sectionHidden("reExam")) {
        const tasks = openTasks(world).filter((t) => !t.done);
        data.todos_and_alerts = {
          overdue: tasks.filter((t) => t.dueDate && t.dueDate < today).slice(0, 15).map((t) => ({ title: t.title, due: usDate(t.dueDate) })),
          due_today: tasks.filter((t) => t.dueDate === today).slice(0, 15).map((t) => t.title),
          open_total: tasks.length,
          charts_with_alerts: patients.filter((p) => !isClosedish(caller, p) && (p.alerts ?? []).some((a) => a.trim())).slice(0, 15).map((p) => ({ patient: displayName(p.full_name), alerts: (p.alerts ?? []).filter((a) => a.trim()) })),
        };
      }
    }

    // End of Day handoff: unsigned notes need Encounters; openings need the Schedule.
    if (appts) {
      let notes: { id: string; patientId: string; patientName: string; encounterDate: string; signed: boolean }[] = [];
      if (caller.access.canView("encounters") && !caller.access.sectionHidden("appointments")) {
        const enc = await caller.reader.encounters(caller.workspaceId, {});
        if (enc.ok) notes = enc.data.map((e) => ({ id: e.id, patientId: e.patient_id, patientName: displayName(byId.get(e.patient_id)?.full_name ?? e.patient_name), encounterDate: e.encounter_date, signed: e.signed === true }));
      }
      const close = buildCloseout({ todayIso: today, appointments: visits, notes, settings });
      data.end_of_day = {
        unsigned_notes_today: close.unsigned.map((u) => u.name),
        seen_without_note: close.checkedInWithoutNote.map((v) => `${v.name} (${v.time})`),
        tomorrow_openings: close.tomorrowClosed ? "Office closed tomorrow." : close.openings.slice(0, 12),
      };
    }

    data.needs_attention = attentionItems({ caller, world, scope: loc.scope, today, nowHHMM: hhmm(clock.hour, clock.minute) });

    if (!caller.access.isAdmin) {
      data.admin_boxes = ADMIN_ONLY_REPLY.replace("I can still give you Today's Schedule.", "").trim();
    } else {
      const money = canSeeMoney(caller);
      const billing = money ? normalizeBilling(world.kv.get(KEYS.billing)) : new Map();
      let encAll: Awaited<ReturnType<McpCaller["reader"]["encounters"]>> | null = null;
      if (money) encAll = await caller.reader.encounters(caller.workspaceId, {});
      const brief: BriefData = {
        today,
        patients: patients.map((p) => {
          const mm = money && encAll?.ok ? patientMoney(p, billing.get(p.id), encAll.data.filter((e) => e.patient_id === p.id)) : null;
          return { id: p.id, fullName: displayName(p.full_name), caseStatus: p.case_status || "Active", locationId: p.location_id ?? undefined, firstVisit: p.matrix?.initialExam, cash: p.is_cash_patient === true, ...(mm ? { paid: mm.paid, paidDate: mm.paidDate } : {}) };
        }),
        appointments: visits,
        tasks: [],
        locations: loc.scope.id ? [] : (caller.office.multiLocation ? caller.office.locations : []).map((l) => ({ id: l.id, name: l.name, nickname: l.nickname })),
      };
      data.appointment_check = appts ? appointmentCheck(brief).text : "Needs the Schedule.";
      const biz = quickBiz(brief).text;
      data.quick_biz = money ? biz : biz.split("\n").filter((l) => !/collected/i.test(l)).join("\n");
      if (!caller.access.sectionHidden("reExam")) {
        const index = intakeIndexOf(world.appts ?? [], today);
        const items = caseFlowItems(caller, world, patients.filter((p) => isOpenCase(caller, p, index)));
        data.case_review = caseReviewAnswer(
          { mode: "summary" },
          { today, items, closedStatuses: caller.closedStatuses, patients: patients.map((p) => ({ id: p.id, fullName: p.full_name, caseStatus: p.case_status || "Active", cash: p.is_cash_patient === true })) },
        ).text;
      }
    }
    return { ok: true, data };
  },
};

// ---------------------------------------------------------------------------

const keyDatesInput = z.object({
  which: z.enum(["upcoming", "past", "all"]).optional().describe("upcoming (default: today on), past, or all."),
});

export const listKeyDatesTool: ToolDef<typeof keyDatesInput> = {
  name: "goat_list_key_dates",
  title: "Key Dates",
  description: "Office closures, covered days, and special hours from Key Dates.",
  kind: "read",
  area: "keyDates",
  input: keyDatesInput,
  async run(caller, args, now) {
    const kv = await loadKv(caller, [KEYS.keyDates]);
    if (!kv) return { ok: false, refusal: CANT_VERIFY };
    const today = isoDateInZone(now, caller.timezone);
    const which = args.which ?? "upcoming";
    const rows = normalizeKeyDates(kv.get(KEYS.keyDates))
      .filter((r) => which === "all" || (which === "upcoming" ? (r.endDate || r.startDate) >= today : (r.endDate || r.startDate) < today))
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
    return {
      ok: true,
      data: {
        which,
        today: usDate(today),
        count: rows.length,
        key_dates: rows.slice(0, LIST_CAP).map((r) => ({
          from: usDate(r.startDate),
          to: usDate(r.endDate || r.startDate),
          office: r.officeStatus,
          reason: r.reason,
          hours: formatKeyDateHours(r),
        })),
      },
    };
  },
};

const contactsInput = z.object({
  query: z.string().max(120).optional().describe("Name, phone, or email (contains)."),
  category: z.string().max(60).optional().describe("e.g. Attorney, Specialist, Imaging."),
});

export const listContactsTool: ToolDef<typeof contactsInput> = {
  name: "goat_list_contacts",
  title: "Contacts",
  description: "The office Contacts directory: attorneys, specialists, imaging centers and others, with phone, fax, email, and address.",
  kind: "read",
  area: "contacts",
  input: contactsInput,
  async run(caller, args) {
    const kv = await loadKv(caller, [KEYS.contacts]);
    if (!kv) return { ok: false, refusal: CANT_VERIFY };
    const q = (args.query ?? "").trim().toLowerCase();
    const cat = (args.category ?? "").trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    const rows = normalizeContacts(kv.get(KEYS.contacts))
      .filter((c) => !cat || c.category.toLowerCase().includes(cat) || c.subCategory.toLowerCase().includes(cat))
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || (digits.length >= 4 && c.phone.replace(/\D/g, "").includes(digits)))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      ok: true,
      data: {
        count: rows.length,
        contacts: rows.slice(0, LIST_CAP).map((c) => ({ name: c.name, category: c.category, specialty: c.subCategory, phone: c.phone, fax: c.fax, email: c.email, address: c.address })),
      },
    };
  },
};

const filesInput = z.object({ patient: z.string().min(1).max(120).describe("Patient id or name.") });

export const listFilesTool: ToolDef<typeof filesInput> = {
  name: "goat_list_files",
  title: "Patient Files",
  description: "The names of a patient's files (type, size, date added, folder). File contents are not shared.",
  kind: "read",
  area: "myFiles",
  input: filesInput,
  async run(caller, args) {
    if (!caller.access.canView("patients")) return { ok: false, reason: "area", refusal: "Your NoteGoat role can't open the Patient List, so G.O.A.T. can't look up a patient's files." };
    if (caller.access.sectionHidden("patientFiles")) return { ok: false, reason: "area", refusal: "The Patient Files panel is hidden for your NoteGoat role, so G.O.A.T. can't list files for you." };
    const world = await loadCaseWorld(caller, { appointments: false });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const pick = pickPatient(caller, world.patients, args.patient);
    if (!("patient" in pick)) return pick;
    const p = pick.patient;
    const [kv, files] = await Promise.all([loadKv(caller, [KEYS.files]), caller.reader.files(caller.workspaceId)]);
    if (!kv || !files.ok) return { ok: false, refusal: CANT_VERIFY };
    const folders = normalizeFolders(kv.get(KEYS.files));
    const ids = patientFolderIds(folders, p.id);
    const nameOf = new Map(folders.map((f) => [f.id, f.name]));
    const mine = files.data.filter((f) => !f.deleted && ids.has(f.folder_id)).sort((a, b) => (b.created_at_record ?? "").localeCompare(a.created_at_record ?? ""));
    return {
      ok: true,
      about: { id: p.id, name: displayName(p.full_name) },
      data: {
        patient: displayName(p.full_name),
        count: mine.length,
        contents_shared: false,
        files: mine.slice(0, 100).map((f) => ({
          name: f.name,
          type: f.mime_type,
          size_kb: f.size_bytes ? Math.max(1, Math.round(f.size_bytes / 1024)) : null,
          added: f.created_at_record ? usDate(f.created_at_record.slice(0, 10)) : "",
          folder: nameOf.get(f.folder_id) ?? "",
        })),
      },
    };
  },
};

export const OFFICE_TOOLS: ToolDef[] = [
  dailyBriefingTool as unknown as ToolDef,
  attentionTodayTool as unknown as ToolDef,
  listKeyDatesTool as unknown as ToolDef,
  listContactsTool as unknown as ToolDef,
  listFilesTool as unknown as ToolDef,
];

export { addDaysIso };
