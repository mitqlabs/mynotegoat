/**
 * goat_patient_snapshot: everything a front-desk question about one patient
 * needs, in ONE call. Read-only. The lookups run in parallel.
 */
import { z } from "zod";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { AppointmentRowLite, EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { loadPatients } from "@/lib/mcp/data";
import { billingSummaryFor } from "@/lib/mcp/billing-summary";
import { canOpenNotes, chiefComplaintsFor } from "@/lib/mcp/chief-complaints";
import { apptStatus } from "@/lib/goat-appointments";
import { displayName, isoDateInZone, usDate, type ToolDef } from "@/lib/mcp/tools/shared";
import { LIST_CAP, patientSummary, pickPatient, visitLine, visitsFor } from "@/lib/mcp/tools/read-tools";

/** "12/01/2026" or "2026-12-01" → "2026-12-01"; "" otherwise. */
export function anyToIso(raw: string | undefined | null): string {
  const v = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return [m[1], m[2], m[3]].join("-");
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(v);
  if (m) return [(m[3].length === 2 ? "20" + m[3] : m[3]), m[1].padStart(2, "0"), m[2].padStart(2, "0")].join("-");
  return "";
}

const has = (v: string | undefined) => Boolean((v ?? "").trim()) && (v ?? "").trim() !== "-";

/**
 * Initial Exam date: the saved Initial Exam box wins. When it is blank, fall
 * back to the first visit: the earliest encounter note or checked-out visit.
 */
export function initialExamWithFallback(
  manual: string | undefined,
  encounters: { encounter_date: string }[],
  visits: AppointmentRowLite[],
): { date: string; source: "initial_exam_box" | "fallback_first_visit" | "none"; fallback: boolean; fallback_from?: string } {
  if (has(manual)) {
    const iso = anyToIso(manual);
    return { date: iso ? usDate(iso) : (manual ?? "").trim(), source: "initial_exam_box", fallback: false };
  }
  const candidates: { iso: string; from: string }[] = [];
  for (const e of encounters) {
    const iso = anyToIso(e.encounter_date);
    if (iso) candidates.push({ iso, from: "earliest encounter note" });
  }
  for (const v of visits) {
    if (apptStatus(v.status) !== "Checked Out") continue;
    const iso = anyToIso(v.date);
    if (iso) candidates.push({ iso, from: "earliest checked-out visit" });
  }
  candidates.sort((a, b) => a.iso.localeCompare(b.iso));
  const first = candidates[0];
  if (!first) return { date: "", source: "none", fallback: false };
  return { date: usDate(first.iso), source: "fallback_first_visit", fallback: true, fallback_from: first.from };
}

function diagnosisList(e: EncounterRowLite) {
  return (Array.isArray(e.diagnoses) ? e.diagnoses : [])
    .map((d) => (d && typeof d === "object" ? (d as Record<string, unknown>) : {}))
    .map((d) => ({ code: String(d.code ?? ""), description: String(d.description ?? "") }))
    .filter((d) => d.code || d.description);
}

const snapshotInput = z.object({ ...patientLookupShape });

export const patientSnapshotTool: ToolDef<typeof snapshotInput> = {
  name: "goat_patient_snapshot",
  title: "Patient Snapshot",
  description:
    "START HERE for any question about one patient (by patient id or name). In one call: patient basics, the case summary (status, attorney, date of injury, case number, key dates including discharge and R&B sent), the initial exam date (falls back to the first visit date, labeled as a fallback, when the Initial Exam box is blank), the encounter list (encounter id, date, type, provider, signed or not, diagnoses; no note text), chief_complaints (the Chief Complaints section under Objective in the initial visit's note, with date, visit type and signed flag; later notes' complaint sections go in later_complaints), the last checked-out and next scheduled appointment, and billing_summary (balance owed etc.) only for people who can see billing. If the name matches several patients, it returns a short candidate list (id, name, DOB): ask which one. For one note's full text, call goat_read_encounter with its encounter id.",
  kind: "read",
  area: "patients",
  input: snapshotInput,
  async run(caller, args, now) {
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, refusal: CANT_VERIFY };
    const who = patientArgOf(args);
    if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
    const pick = pickPatient(caller, patients, who);
    if (!("patient" in pick)) {
      const d = pick.ok ? (pick.data as { needs_choice?: boolean; question?: string; matches?: Record<string, unknown>[] }) : null;
      if (d?.needs_choice) {
        const matches = (d.matches ?? []).map((x) => ({ id: x.patient_id, name: x.name, dob: x.dob }));
        return { ok: true, data: { needs_choice: true, question: d.question ?? "", matches } };
      }
      return pick;
    }
    const p: PatientRowLite = pick.patient;
    const today = isoDateInZone(now, caller.timezone);
    const canSchedule = caller.access.canView("appointments");
    const canNotes = canOpenNotes(caller);
    const [apptRes, encRes, billing, complaints] = await Promise.all([
      caller.reader.appointments(caller.workspaceId, { patientIds: [p.id] }),
      caller.reader.encounters(caller.workspaceId, { patientIds: [p.id] }),
      billingSummaryFor(caller, p),
      chiefComplaintsFor(caller, p.id, (p.matrix ?? {}).initialExam),
    ]);
    const m = p.matrix ?? {};
    const hidden = caller.access.sectionHidden;
    const visits = apptRes && apptRes.ok ? visitsFor(p, apptRes.data) : [];
    const encounters = encRes && encRes.ok ? encRes.data.filter((e) => e.patient_id === p.id) : [];
    const sorted = [...encounters].sort((a, b) => anyToIso(a.encounter_date).localeCompare(anyToIso(b.encounter_date)));

    const caseDates: Record<string, string> = {};
    const put = (key: string, label: string) => {
      const v = (m[key] ?? "").trim();
      if (v && v !== "-") caseDates[label] = v;
    };
    if (!hidden("reExam")) {
      put("reExam1", "re_exam_1");
      put("reExam2", "re_exam_2");
      put("reExam3", "re_exam_3");
    }
    if (!hidden("additionalDetails")) {
      put("discharge", "discharge");
      put("rbSent", "rb_sent");
    }

    const summary = patientSummary(caller, p);
    const lastSeen = visits.filter((v) => apptStatus(v.status) === "Checked Out" && v.date <= today).at(-1);
    const next = visits.find((v) => apptStatus(v.status) === "Scheduled" && v.date >= today);

    return {
      ok: true,
      about: { id: p.id, name: displayName(p.full_name) },
      data: {
        patient: {
          ...summary,
          sex: p.sex || "",
          alerts: (p.alerts ?? []).filter((a) => typeof a === "string" && a.trim()),
        },
        case_summary: {
          status: p.case_status || "Active",
          attorney: summary.attorney,
          date_of_injury: p.is_cash_patient ? "" : p.date_of_loss || "",
          key_dates: caseDates,
        },
        initial_exam: initialExamWithFallback(m.initialExam, encounters, visits),
        encounters: !canNotes
          ? { available: false, why: "Encounter notes are hidden for your NoteGoat role." }
          : !encRes || !encRes.ok
            ? { available: false, why: "The encounters couldn't be read just now." }
            : {
                available: true,
                count: sorted.length,
                unsigned: sorted.filter((e) => !e.signed).length,
                list: sorted.slice(-LIST_CAP).map((e) => ({
                  encounter_id: e.id,
                  date: usDate(anyToIso(e.encounter_date)) || e.encounter_date,
                  type: e.appointment_type,
                  provider: e.provider,
                  signed: e.signed === true,
                  diagnoses: diagnosisList(e),
                })),
              },
        chief_complaints: complaints,
        appointments: !canSchedule
          ? { available: false, why: "This person can't open the Schedule." }
          : !apptRes || !apptRes.ok
            ? { available: false, why: "The schedule couldn't be read just now." }
            : {
                available: true,
                last_checked_out: lastSeen ? visitLine(caller, lastSeen, today, p) : null,
                next_scheduled: next ? visitLine(caller, next, today, p) : null,
              },
        billing_summary: billing,
      },
    };
  },
};
