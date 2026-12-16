/**
 * Phase 1B read-only G.O.A.T. Connector tools: one case in depth, to-dos,
 * case lists, billing, and encounters (never SOAP text).
 * Nothing here writes. Hidden patient-page panels stay hidden.
 */
import { z } from "zod";
import { imagingToGoat, specialistToGoat } from "@/lib/goat-context";
import { usableLegacyMriFindings } from "@/lib/legacy-mri";
import { extraDoisFor, isoToLongUs } from "@/lib/additional-dois";
import { normalizeReviewStatus } from "@/lib/review-status";
import { buildDischargeIndex, patientDischargeInfo } from "@/lib/discharge-date";
import { apptStatus } from "@/lib/goat-appointments";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { McpCaller } from "@/lib/mcp/session";
import type { EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { KEYS, dollars, encounterChargeTotal, normalizeBilling, normalizeCaseNotes, normalizeOverrides, patientMoney, round2, toPatientRecord, toScheduleRecord } from "@/lib/mcp/records";
import { billingSummaryFor } from "@/lib/mcp/billing-summary";
import { canOpenNotes, chiefComplaintsFor, noteSectionText } from "@/lib/mcp/chief-complaints";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { LIST_CAP, locationArg, patientSummary, pickPatient } from "@/lib/mcp/tools/read-tools";
import {
  MONEY_HIDDEN,
  canSeeMoney,
  caseFlowItems,
  caseFlowLine,
  inIntake,
  intakeIndexOf,
  isOpenCase,
  loadCaseWorld,
  openTasks,
  sameFolder,
} from "@/lib/mcp/tools/case-context";
import { addDaysIso, attorneyWords, displayName, inScope, isoDateInZone, parseDateInput, resolveLocation, usDate, type ToolDef } from "@/lib/mcp/tools/shared";

const patientArg = z.string().min(1).max(120).describe("Patient id (from goat_search_patients) or a name.");

/** "12/01/2026" or "2026-12-01" → "2026-12-01"; "" otherwise. */
function toIso(raw: string | undefined): string {
  const v = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(v);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

const has = (v: string | undefined) => Boolean((v ?? "").trim()) && (v ?? "").trim() !== "-";

function notOnFile(v: string | undefined) {
  return has(v) ? (v ?? "").trim() : "";
}

function flagWords(f: { patientRefused: boolean; completedPriorCare: boolean; notNeeded: boolean }, noLabel: string): string[] {
  return [f.patientRefused ? "Patient Refused" : "", f.completedPriorCare ? "Completed Prior Care" : "", f.notNeeded ? noLabel : ""].filter(Boolean);
}

// ---------------------------------------------------------------------------

const caseInput = z.object({ ...patientLookupShape });

export const caseReadTool: ToolDef<typeof caseInput> = {
  name: "goat_case_read",
  title: "Case Details",
  description:
    "For questions about one patient, call goat_patient_snapshot first: it returns this plus the rest of the patient's summary in one call. One case in depth: General Notes, Case Flow rows and the patient's to-dos, X-Ray / MRI / specialist referrals with results and findings, Patient Refused / No X-Ray / No MRI / No Spcl / Completed Prior Care, discharge, R&B sent, lien, review, related cases, extra dates of injury, chief_complaints (the Chief Complaints section under Objective in the INITIAL visit's note, with its date, visit type and signed flag; complaint sections from later notes, if any, are listed separately as later_complaints; only for people who can open notes), and a billing_summary (total billed, total paid, balance owed, visits with charges, last payment date) for people who can see billing figures. Use it for discharge, case-status, and \"what happened with this case\" questions, and include the billing summary in the answer. Panels hidden for this person's role are left out. No SOAP text.",
  kind: "read",
  area: "patients",
  input: caseInput,
  async run(caller, args) {
    const world = await loadCaseWorld(caller, { appointments: true });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const who = patientArgOf(args);
    if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
    const pick = pickPatient(caller, world.patients, who);
    if (!("patient" in pick)) return pick;
    const p = pick.patient;
    const hidden = caller.access.sectionHidden;
    const m = p.matrix ?? {};
    const mine = (world.appts ?? []).filter((a) => a.patient_id === p.id);
    const hiddenPanels: string[] = [];

    let notes: unknown = null;
    if (hidden("notes")) hiddenPanels.push("General Notes");
    else {
      const entries = normalizeCaseNotes(world.kv.get(KEYS.caseNotes)).filter((n) => n.patientId === p.id);
      const folderId = world.data.folderOf.get(p.id);
      const folderNotes = folderId ? world.data.folders.notes.filter((n) => n.folderId === folderId && !n.deleted) : [];
      const rows = [
        ...entries.map((n) => ({ date: usDate(n.date), author: n.author, text: n.text, iso: n.date })),
        ...folderNotes.map((n) => ({ date: usDate(n.date), author: n.author, text: n.text, iso: n.date, folder_note: true })),
      ].sort((a, b) => b.iso.localeCompare(a.iso));
      notes = rows.length
        ? { count: rows.length, newest_first: rows.slice(0, 30).map((r) => ({ ...r, iso: undefined })) }
        : has(m.notes)
          ? { count: 1, newest_first: [{ date: "", author: "", text: m.notes }] }
          : { count: 0, newest_first: [] };
    }

    let caseFlow: unknown = null;
    let todos: unknown = null;
    if (hidden("reExam")) hiddenPanels.push("Case Flow & To-Do");
    else {
      caseFlow = caseFlowItems(caller, world, [p]).map(caseFlowLine);
      const t = openTasks(world).filter((x) => x.patientId && sameFolder(world, x.patientId, p.id));
      todos = {
        open: t.filter((x) => !x.done).map((x) => ({ title: x.title, due: usDate(x.dueDate), priority: x.priority, assignee: x.assignee })),
        done_count: t.filter((x) => x.done).length,
      };
    }

    const asList = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
    const mriCenters = asList(p.mri_referrals).map((r) => String(r.center ?? ""));
    const ov = normalizeOverrides(world.kv.get(KEYS.overrides))[p.id];
    const imaging = {
      xray: asList(p.xray_referrals).map((r) => imagingToGoat(r, "X-Ray")),
      mri_ct: asList(p.mri_referrals).map((r) => imagingToGoat(r, "MRI")),
      specialists: asList(p.specialist_referrals).map((r) => specialistToGoat(r)),
      xray_findings: notOnFile(m.xrayFindings),
      mri_ct_findings: usableLegacyMriFindings(m.mriCtFindings ?? "", mriCenters),
      specialist_recommendations: notOnFile(m.specialistRecommendations),
      marked: ov
        ? {
            xray: flagWords(ov.xray, "No X-Ray"),
            mri_ct: flagWords(ov.mriCt, "No MRI"),
            specialist: flagWords(ov.specialist, "No Spcl"),
          }
        : { xray: [], mri_ct: [], specialist: [] },
    };

    let details: unknown = null;
    if (hidden("additionalDetails")) hiddenPanels.push("Additional Details");
    else {
      const discharge = patientDischargeInfo(toPatientRecord(p), buildDischargeIndex(mine.map(toScheduleRecord)));
      details = {
        discharge: discharge.date,
        discharge_from: discharge.source === "visit" ? "the attended Discharge visit" : discharge.source === "manual" ? "the Discharge box" : "",
        rb_sent: usDate(toIso(m.rbSent)) || notOnFile(m.rbSent),
        lien: notOnFile(m.lien),
        review: normalizeReviewStatus(m.review),
        prior_care: notOnFile(m.priorCare),
      };
    }
    if (hidden("relatedCases")) hiddenPanels.push("Related Cases");
    const [billingSummary, chiefComplaints] = await Promise.all([billingSummaryFor(caller, p), chiefComplaintsFor(caller, p.id, (p.matrix ?? {}).initialExam)]);

    return {
      ok: true,
      about: { id: p.id, name: displayName(p.full_name) },
      data: {
        ...patientSummary(caller, p),
        alerts: (p.alerts ?? []).filter((a) => typeof a === "string" && a.trim()),
        additional_dates_of_injury: p.is_cash_patient ? [] : extraDoisFor(p.date_of_loss, m.additionalDois).map(isoToLongUs),
        initial_exam: notOnFile(m.initialExam),
        general_notes: notes,
        case_flow: caseFlow,
        todos,
        imaging_and_specialists: imaging,
        details,
        billing_summary: billingSummary,
        related_cases: hidden("relatedCases") ? null : (p.related_cases ?? []).map((r) => ({ patient_id: r.patientId, name: displayName(r.fullName), date_of_injury: r.dateOfLoss })),
        chief_complaints: chiefComplaints,
        hidden_for_your_role: hiddenPanels,
        schedule_known: world.appts !== null,
      },
    };
  },
};

// ---------------------------------------------------------------------------

const todosInput = z.object({
  which: z.enum(["open", "overdue", "today", "all"]).optional().describe("open (default), overdue, due today, or all (including done)."),
  assignee: z.string().max(80).optional().describe("Only to-dos assigned to this person."),
  patient: z.string().max(120).optional().describe("Only this patient's to-dos (id or name)."),
  include_alerts: z.boolean().optional().describe("Also list open cases with active chart alerts."),
});

export const listTodosTool: ToolDef<typeof todosInput> = {
  name: "goat_list_todos",
  title: "To-Do List",
  description: "The office To-Do list: open, overdue, due today, or all. Cleared items are left out. Can also list active chart alerts.",
  kind: "read",
  area: "patients",
  input: todosInput,
  async run(caller, args, now) {
    if (caller.access.sectionHidden("reExam")) return { ok: false, reason: "area", refusal: "The Case Flow & To-Do panel is hidden for your NoteGoat role, so G.O.A.T. can't list to-dos for you." };
    const world = await loadCaseWorld(caller, { appointments: false });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const today = isoDateInZone(now, caller.timezone);
    const which = args.which ?? "open";
    let tasks = openTasks(world);
    let patient: PatientRowLite | null = null;
    if (args.patient) {
      const pick = pickPatient(caller, world.patients, args.patient);
      if (!("patient" in pick)) return pick;
      patient = pick.patient;
      tasks = tasks.filter((t) => t.patientId && sameFolder(world, t.patientId, patient!.id));
    }
    const who = (args.assignee ?? "").trim().toLowerCase();
    if (who) tasks = tasks.filter((t) => t.assignee.toLowerCase().includes(who));
    if (which !== "all") tasks = tasks.filter((t) => !t.done);
    if (which === "overdue") tasks = tasks.filter((t) => t.dueDate && t.dueDate < today);
    if (which === "today") tasks = tasks.filter((t) => t.dueDate === today);
    tasks.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
    const byId = new Map(world.patients.map((p) => [p.id, p]));
    const alerts = args.include_alerts
      ? world.patients
          .filter((p) => (p.alerts ?? []).some((a) => typeof a === "string" && a.trim()))
          .filter((p) => !patient || p.id === patient.id)
          .slice(0, LIST_CAP)
          .map((p) => ({ patient_id: p.id, patient: displayName(p.full_name), alerts: (p.alerts ?? []).filter((a) => a.trim()) }))
      : undefined;
    return {
      ok: true,
      ...(patient ? { about: { id: patient.id, name: displayName(patient.full_name) } } : {}),
      data: {
        which,
        today: usDate(today),
        count: tasks.length,
        overdue: tasks.filter((t) => !t.done && t.dueDate && t.dueDate < today).length,
        todos: tasks.slice(0, LIST_CAP).map((t) => ({
          title: t.title,
          due: usDate(t.dueDate),
          overdue: !t.done && Boolean(t.dueDate) && t.dueDate < today,
          done: t.done,
          priority: t.priority,
          assignee: t.assignee,
          patient: t.patientId && byId.get(t.patientId) ? displayName(byId.get(t.patientId)!.full_name) : t.patientName ? displayName(t.patientName) : "",
        })),
        ...(alerts ? { alerts } : {}),
      },
    };
  },
};

// ---------------------------------------------------------------------------

const casesInput = z.object({
  kind: z
    .enum(["not_seen_in_days", "reexam_this_week", "discharged_not_submitted", "open_by_attorney", "discharged_owed_over", "owed_for_attorney"])
    .describe("Which list. discharged_owed_over and owed_for_attorney need billing access."),
  days: z.number().int().min(1).max(365).optional().describe("For not_seen_in_days (default 14)."),
  attorney: z.string().max(120).optional().describe("Attorney name (contains). Required for owed_for_attorney."),
  amount: z.number().min(0).max(10_000_000).optional().describe("For discharged_owed_over: dollars (default 0)."),
  location: locationArg,
});

export const listCasesTool: ToolDef<typeof casesInput> = {
  name: "goat_list_cases",
  title: "Case Lists",
  description:
    "Office case lists for owners and admins: open cases not seen in N days, re-exams this week, discharged but not submitted, open cases by attorney, discharged cases owing over an amount, and the total owed on one attorney's cases.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: casesInput,
  async run(caller, args, now) {
    if (!caller.access.isAdmin) {
      return { ok: false, reason: "area", refusal: "Office case lists are for the owner and admins. Ask the office owner or an admin if you need one." };
    }
    const needsMoney = args.kind === "discharged_owed_over" || args.kind === "owed_for_attorney";
    if (needsMoney && !canSeeMoney(caller)) return { ok: false, reason: "area", refusal: MONEY_HIDDEN };
    if (args.kind === "owed_for_attorney" && !(args.attorney ?? "").trim()) return { ok: false, reason: "input", refusal: "Which attorney? Say the attorney's name." };
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const needsSchedule = args.kind === "not_seen_in_days" || args.kind === "reexam_this_week";
    if (needsSchedule && !caller.access.canView("appointments")) return { ok: false, reason: "area", refusal: "That list needs the Schedule, which your NoteGoat role can't open." };
    const world = await loadCaseWorld(caller, { appointments: true });
    if (!world || (needsSchedule && !world.appts)) return { ok: false, refusal: CANT_VERIFY };
    const today = isoDateInZone(now, caller.timezone);
    const appts = world.appts ?? [];
    const index = intakeIndexOf(appts, today);
    const atty = (args.attorney ?? "").trim().toLowerCase();
    const scoped = world.patients.filter((p) => inScope(caller, loc.scope, p.location_id));
    const open = scoped.filter((p) => isOpenCase(caller, p, index));
    const line = (p: PatientRowLite, extra: Record<string, unknown> = {}) => ({ ...patientSummary(caller, p), ...extra });
    const base = { kind: args.kind, location_scope: loc.scope.words, today: usDate(today) };

    if (args.kind === "not_seen_in_days") {
      const days = args.days ?? 14;
      const cutoff = addDaysIso(today, -days);
      const rows = open
        .filter((p) => (p.case_status || "").toLowerCase() !== "discharged")
        .map((p) => {
          const seen = appts.filter((a) => a.patient_id === p.id && apptStatus(a.status) === "Checked Out" && a.date <= today).map((a) => a.date).sort().at(-1) ?? "";
          return { p, seen };
        })
        .filter((r) => !r.seen || r.seen < cutoff)
        .sort((a, b) => a.seen.localeCompare(b.seen));
      return { ok: true, data: { ...base, days, count: rows.length, cases: rows.slice(0, LIST_CAP).map((r) => line(r.p, { last_seen: r.seen ? usDate(r.seen) : "never checked out" })) } };
    }
    if (args.kind === "reexam_this_week") {
      const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
      const start = addDaysIso(today, -((dow + 6) % 7));
      const end = addDaysIso(start, 6);
      const ids = new Set(scoped.map((p) => p.id));
      const visits = appts.filter((a) => ids.has(a.patient_id) && a.date >= start && a.date <= end && /re-?\s?exam/i.test(a.appointment_type || "") && apptStatus(a.status) !== "Canceled");
      const byId = new Map(scoped.map((p) => [p.id, p]));
      return {
        ok: true,
        data: {
          ...base,
          week: `${usDate(start)} to ${usDate(end)}`,
          count: visits.length,
          visits: visits.slice(0, LIST_CAP).map((a) => ({ patient: displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name), patient_id: a.patient_id, date: usDate(a.date), type: a.appointment_type, status: apptStatus(a.status) })),
        },
      };
    }
    const dischargeIndex = buildDischargeIndex(appts.map(toScheduleRecord));
    const discharged = (p: PatientRowLite) => (p.case_status || "").toLowerCase() === "discharged" || Boolean(patientDischargeInfo(toPatientRecord(p), dischargeIndex).date);
    if (args.kind === "discharged_not_submitted") {
      const rows = scoped.filter((p) => !p.is_cash_patient && discharged(p) && !has(p.matrix?.rbSent) && !["submitted", "closed", "case closed", "paid"].includes((p.case_status || "").toLowerCase()));
      return { ok: true, data: { ...base, count: rows.length, cases: rows.slice(0, LIST_CAP).map((p) => line(p, { discharge: patientDischargeInfo(toPatientRecord(p), dischargeIndex).date })) } };
    }
    if (args.kind === "open_by_attorney") {
      const groups = new Map<string, PatientRowLite[]>();
      for (const p of open) {
        const a = attorneyWords(p.attorney).attorney || "No attorney on file";
        if (atty && !a.toLowerCase().includes(atty)) continue;
        groups.set(a, [...(groups.get(a) ?? []), p]);
      }
      const list = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
      return {
        ok: true,
        data: { ...base, attorneys: list.length, open_cases: list.reduce((s, [, ps]) => s + ps.length, 0), by_attorney: list.slice(0, LIST_CAP).map(([a, ps]) => ({ attorney: a, open_cases: ps.length, patients: atty ? ps.map((p) => displayName(p.full_name)) : undefined })) },
      };
    }
    // Money lists.
    const encRes = await caller.reader.encounters(caller.workspaceId, {});
    if (!encRes.ok) return { ok: false, refusal: CANT_VERIFY };
    const billing = normalizeBilling(world.kv.get(KEYS.billing));
    const encOf = (id: string) => encRes.data.filter((e) => e.patient_id === id);
    if (args.kind === "discharged_owed_over") {
      const over = args.amount ?? 0;
      const rows = scoped
        .filter((p) => !p.is_cash_patient && discharged(p))
        .map((p) => ({ p, money: patientMoney(p, billing.get(p.id), encOf(p.id)) }))
        .filter((r) => r.money.owed > over)
        .sort((a, b) => b.money.owed - a.money.owed);
      return { ok: true, data: { ...base, over: dollars(over), count: rows.length, total_owed: dollars(round2(rows.reduce((s, r) => s + r.money.owed, 0))), cases: rows.slice(0, LIST_CAP).map((r) => line(r.p, { billed: dollars(r.money.billed), paid: dollars(r.money.paid), owed: dollars(r.money.owed) })) } };
    }
    const rows = scoped.filter((p) => !p.is_cash_patient && (p.attorney || "").toLowerCase().includes(atty)).map((p) => ({ p, money: patientMoney(p, billing.get(p.id), encOf(p.id)) }));
    return {
      ok: true,
      data: {
        ...base,
        attorney: args.attorney,
        cases: rows.length,
        total_billed: dollars(round2(rows.reduce((s, r) => s + r.money.billed, 0))),
        total_paid: dollars(round2(rows.reduce((s, r) => s + r.money.paid, 0))),
        total_owed: dollars(round2(rows.reduce((s, r) => s + r.money.owed, 0))),
        owing: rows.filter((r) => r.money.owed > 0).sort((a, b) => b.money.owed - a.money.owed).slice(0, LIST_CAP).map((r) => line(r.p, { owed: dollars(r.money.owed) })),
      },
    };
  },
};

// ---------------------------------------------------------------------------

const billingInput = z.object({ patient: patientArg });

export const billingForPatientTool: ToolDef<typeof billingInput> = {
  name: "goat_billing_for_patient",
  title: "Patient Billing",
  description:
    "One patient's billed, paid, and owed amounts, using the patient page's rule (billed = encounter charges when there are any, else the billing record). Only for people who can see billing figures.",
  kind: "read",
  area: "billing",
  input: billingInput,
  async run(caller, args) {
    if (!canSeeMoney(caller)) return { ok: false, reason: "area", refusal: MONEY_HIDDEN };
    const world = await loadCaseWorld(caller, { appointments: false });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const pick = pickPatient(caller, world.patients, args.patient);
    if (!("patient" in pick)) return pick;
    const p = pick.patient;
    const enc = await caller.reader.encounters(caller.workspaceId, { patientIds: [p.id] });
    if (!enc.ok) return { ok: false, refusal: CANT_VERIFY };
    const mine = enc.data.filter((e) => e.patient_id === p.id);
    const money = patientMoney(p, normalizeBilling(world.kv.get(KEYS.billing)).get(p.id), mine);
    return {
      ok: true,
      about: { id: p.id, name: displayName(p.full_name) },
      data: {
        ...patientSummary(caller, p),
        billed: dollars(money.billed),
        paid: dollars(money.paid),
        owed: dollars(money.owed),
        paid_date: money.paidDate,
        billed_from: money.billedFrom,
        adjustments_total: dollars(money.adjustments),
        encounters_with_charges: mine.filter((e) => encounterChargeTotal(e) > 0).length,
      },
    };
  },
};

const totalsInput = z.object({
  location: locationArg,
  attorney: z.string().max(120).optional().describe("Only this attorney's cases (contains)."),
  status: z.string().max(40).optional().describe("Only this case status."),
});

export const billingTotalsTool: ToolDef<typeof totalsInput> = {
  name: "goat_billing_totals",
  title: "Billing Totals",
  description: "Office totals billed, paid, and owed across PI cases, plus what was collected this month. Only for people who can see billing figures.",
  kind: "read",
  area: "billing",
  heavy: true,
  input: totalsInput,
  async run(caller, args, now) {
    if (!canSeeMoney(caller)) return { ok: false, reason: "area", refusal: MONEY_HIDDEN };
    const loc = resolveLocation(caller, args.location);
    if (!loc.ok) return loc;
    const world = await loadCaseWorld(caller, { appointments: false });
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    const enc = await caller.reader.encounters(caller.workspaceId, {});
    if (!enc.ok) return { ok: false, refusal: CANT_VERIFY };
    const billing = normalizeBilling(world.kv.get(KEYS.billing));
    const atty = (args.attorney ?? "").trim().toLowerCase();
    const status = (args.status ?? "").trim().toLowerCase();
    const month = isoDateInZone(now, caller.timezone).slice(0, 7);
    const rows = world.patients
      .filter((p) => !p.is_cash_patient && inScope(caller, loc.scope, p.location_id))
      .filter((p) => !atty || (p.attorney || "").toLowerCase().includes(atty))
      .filter((p) => !status || (p.case_status || "Active").toLowerCase() === status)
      .map((p) => patientMoney(p, billing.get(p.id), enc.data.filter((e) => e.patient_id === p.id)));
    const sum = (f: (r: (typeof rows)[number]) => number) => dollars(round2(rows.reduce((s, r) => s + f(r), 0)));
    return {
      ok: true,
      data: {
        location_scope: loc.scope.words,
        cases: rows.length,
        total_billed: sum((r) => r.billed),
        total_paid: sum((r) => r.paid),
        total_owed: sum((r) => r.owed),
        collected_this_month: sum((r) => (toIso(r.paidDate).startsWith(month) ? r.paid : 0)),
      },
    };
  },
};

// ---------------------------------------------------------------------------

const encInput = z.object({
  patient: z.string().max(120).optional().describe("Only this patient (id or name)."),
  from: z.string().max(20).optional().describe("From date (YYYY-MM-DD, MM/DD/YYYY, today...). Default: 30 days ago."),
  to: z.string().max(20).optional().describe("To date. Default: today."),
  unsigned_only: z.boolean().optional().describe("Only notes not signed yet."),
});

function diagnosisList(e: EncounterRowLite) {
  return (Array.isArray(e.diagnoses) ? e.diagnoses : [])
    .map((d) => (d && typeof d === "object" ? (d as Record<string, unknown>) : {}))
    .map((d) => ({ code: String(d.code ?? ""), description: String(d.description ?? "") }))
    .filter((d) => d.code || d.description);
}

export const listEncountersTool: ToolDef<typeof encInput> = {
  name: "goat_list_encounters",
  title: "Encounters",
  description:
    "Visit notes (encounters) by date: patient, visit type, provider, signed or not, and diagnosis codes; charge totals only for people who can see billing. Never includes the note text. To read one note's text, call goat_read_encounter with that encounter's id (only for people who can open notes).",
  kind: "read",
  area: "encounters",
  input: encInput,
  async run(caller, args, now) {
    if (caller.access.sectionHidden("appointments")) return { ok: false, reason: "area", refusal: "The Appointments panel is hidden for your NoteGoat role, so G.O.A.T. can't list encounters for you." };
    const today = isoDateInZone(now, caller.timezone);
    const from = parseDateInput(args.from ?? addDaysIso(today, -30), today);
    const to = parseDateInput(args.to ?? today, today);
    if (!from || !to) return { ok: false, reason: "input", refusal: "G.O.A.T. couldn't read one of those dates. Try MM/DD/YYYY." };
    const patients = await loadCaseWorld(caller, { appointments: false });
    if (!patients) return { ok: false, refusal: CANT_VERIFY };
    let patient: PatientRowLite | null = null;
    if (args.patient) {
      const pick = pickPatient(caller, patients.patients, args.patient);
      if (!("patient" in pick)) return pick;
      patient = pick.patient;
    }
    const res = await caller.reader.encounters(caller.workspaceId, { patientIds: patient ? [patient.id] : undefined });
    if (!res.ok) return { ok: false, refusal: CANT_VERIFY };
    const allDates = Boolean(args.patient && !args.from);
    let rows = res.data
      .filter((e) => !patient || e.patient_id === patient.id)
      .filter((e) => {
        const d = toIso(e.encounter_date);
        return d && (allDates || d >= from) && d <= to;
      })
      .sort((a, b) => toIso(a.encounter_date).localeCompare(toIso(b.encounter_date)));
    if (args.unsigned_only) rows = rows.filter((e) => !e.signed);
    const money = canSeeMoney(caller);
    const byId = new Map(patients.patients.map((p) => [p.id, p]));
    return {
      ok: true,
      ...(patient ? { about: { id: patient.id, name: displayName(patient.full_name) } } : {}),
      data: {
        date_from: allDates ? "" : usDate(from),
        date_to: usDate(to),
        count: rows.length,
        unsigned: rows.filter((e) => !e.signed).length,
        soap_text_shared: false,
        charges_shown: money,
        encounters: rows.slice(-LIST_CAP).map((e) => ({
          encounter_id: e.id,
          date: usDate(toIso(e.encounter_date)),
          patient: displayName(byId.get(e.patient_id)?.full_name ?? e.patient_name),
          patient_id: e.patient_id,
          type: e.appointment_type,
          provider: e.provider,
          signed: e.signed === true,
          diagnoses: diagnosisList(e),
          ...(money ? { charges: dollars(round2(encounterChargeTotal(e))) } : {}),
        })),
      },
    };
  },
};

const readEncounterInput = z.object({
  encounter_id: z.string().min(1).max(120).describe("Encounter id from goat_list_encounters (or from chief_complaints)."),
});

export const readEncounterTool: ToolDef<typeof readEncounterInput> = {
  name: "goat_read_encounter",
  title: "Read Encounter Note",
  description:
    "One visit note's full text (Subjective, Objective, Assessment, Plan), with its date, visit type, provider, and whether it is signed or unsigned. Takes one encounter id from goat_list_encounters. Only for people who can open notes in NoteGoat. Read-only.",
  kind: "read",
  area: "encounters",
  input: readEncounterInput,
  gate(caller) {
    if (!caller.access.canView("encounters")) {
      return { reason: "role", message: "Your NoteGoat role can't open Encounters, so G.O.A.T. can't read notes for you." };
    }
    if (caller.access.sectionHidden("appointments")) {
      return { reason: "role", message: "Encounter notes are hidden for your NoteGoat role, so G.O.A.T. can't read notes for you." };
    }
    return null;
  },
  async run(caller, args) {
    if (!canOpenNotes(caller)) return { ok: false, reason: "role", refusal: "Your NoteGoat role can't open encounter notes, so G.O.A.T. can't read notes for you." };
    const [world, res] = await Promise.all([loadCaseWorld(caller, { appointments: false }), caller.reader.encounterNoteById(caller.workspaceId, args.encounter_id.trim())]);
    if (!world) return { ok: false, refusal: CANT_VERIFY };
    if (!res.ok) return { ok: false, refusal: CANT_VERIFY };
    const e = res.data;
    // Same office scoping as the other tools: the note's patient must be one this person can see.
    const patient = e ? world.patients.find((p) => p.id === e.patient_id) : undefined;
    if (!e || (e.patient_id && !patient)) return { ok: false, reason: "input", refusal: "G.O.A.T. couldn't find that encounter. Use an encounter id from goat_list_encounters." };
    const soap = e.soap ?? {};
    const sections: Record<string, string> = {};
    for (const k of ["subjective", "objective", "assessment", "plan"]) sections[k] = noteSectionText(typeof soap[k] === "string" ? (soap[k] as string) : "");
    for (const [k, v] of Object.entries(soap)) if (!(k in sections) && typeof v === "string") sections[k] = noteSectionText(v);
    const signed = e.signed === true;
    const name = displayName(patient?.full_name ?? e.patient_name);
    return {
      ok: true,
      about: { id: e.patient_id, name },
      data: {
        encounter_id: e.id,
        patient: name,
        patient_id: e.patient_id,
        date: usDate(toIso(e.encounter_date)) || e.encounter_date,
        visit_type: e.appointment_type,
        provider: e.provider,
        signed,
        status: signed ? "Signed" : "Unsigned",
        sections,
      },
    };
  },
};

export const CASE_TOOLS: ToolDef[] = [
  caseReadTool as unknown as ToolDef,
  listTodosTool as unknown as ToolDef,
  listCasesTool as unknown as ToolDef,
  billingForPatientTool as unknown as ToolDef,
  billingTotalsTool as unknown as ToolDef,
  listEncountersTool as unknown as ToolDef,
  readEncounterTool as unknown as ToolDef,
];

export { inIntake };
export type { McpCaller };
