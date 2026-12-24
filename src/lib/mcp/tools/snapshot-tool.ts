/**
 * goat_patient_snapshot: everything a phone-call question about one patient
 * needs, in ONE call. Read-only. The lookups run in parallel, and the
 * patient's encounters are read once (with their text) and reused for the
 * encounter list, billing, and chief complaints.
 */
import { z } from "zod";
import { attorneyContactIsEditable, readSelfRepresentedContact } from "@/lib/self-represented-contact";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { AppointmentRowLite, EncounterNoteTextRow, EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { foldersOn, loadPatientById, loadPatientData, type PatientData } from "@/lib/mcp/data";
import { billingSummaryFor } from "@/lib/mcp/billing-summary";
import { canOpenNotes, chiefComplaintsFor } from "@/lib/mcp/chief-complaints";
import { patientFilesFor } from "@/lib/mcp/patient-files";
import { caseFlowAndTodosFor, detailsFor, generalNotesFor, imagingAndSpecialistsFor } from "@/lib/mcp/patient-case-parts";
import { loadCaseWorld } from "@/lib/mcp/tools/case-context";
import { visitSummary } from "@/lib/mcp/visit-summary";
import { displayName, isoDateInZone, usDate, type ToolDef } from "@/lib/mcp/tools/shared";
import { LIST_CAP, patientSummary, pickPatient, visitsFor } from "@/lib/mcp/tools/read-tools";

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
 * back to the first visit: the earliest encounter note or attended visit
 * (Checked In or Checked Out).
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
    const s = (v.status ?? "").trim().toLowerCase();
    if (!["checked out", "check out", "seen", "checked in", "check in"].includes(s)) continue;
    const iso = anyToIso(v.date);
    if (iso) candidates.push({ iso, from: "earliest attended visit" });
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

/** Note rows (with text) → the encounter list rows (no text is kept). */
function asEncounterRows(rows: EncounterNoteTextRow[]): EncounterRowLite[] {
  return rows.map((r) => ({
    id: r.id,
    patient_id: r.patient_id,
    patient_name: r.patient_name,
    provider: r.provider,
    appointment_type: r.appointment_type,
    encounter_date: r.encounter_date,
    start_time: r.start_time ?? "",
    diagnoses: r.diagnoses ?? null,
    charges: r.charges ?? null,
    signed: r.signed,
    signed_at: r.signed_at,
  }));
}

const snapshotInput = z.object({ ...patientLookupShape });

export const patientSnapshotTool: ToolDef<typeof snapshotInput> = {
  name: "goat_patient_snapshot",
  title: "Patient Snapshot",
  description:
    "START HERE for any question about one patient (by patient id or name), including during phone calls with an attorney, doctor, imaging center, or patient. In one call: patient basics (DOB, phone, attorney, date of injury, case number), the case summary (status, key dates), details (discharge, including from an attended Discharge visit when the Discharge box is blank; R&B sent; lien / LOP; review; prior care), visits (counts of attended = checked in + checked out, checked in, checked out, upcoming, never checked in, no-shows, canceled, rescheduled; last attended, last checked-out, next scheduled, and the upcoming visits list), the initial exam date, the encounter list (encounter id, date, type, provider, signed or not, diagnoses; no note text), chief_complaints, imaging_and_specialists (X-Ray / MRI / CT / specialist referrals with sent, scheduled, done, report dates, findings / recommendations, and Refused / No X-Ray / No MRI / No Spcl / Completed Prior Care), patient_files (file names, dates, folders), general_notes (newest first), case_flow open items, todos, and billing_summary (balance owed etc.) for people who can see billing. Panels hidden for this person's role are left out. If the name matches several patients, it returns a short candidate list (id, name, DOB): ask which one. For one note's full text, call goat_read_encounter with its encounter id.",
  kind: "read",
  area: "patients",
  input: snapshotInput,
  async run(caller, args, now) {
    const who = patientArgOf(args);
    if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
    let data0: PatientData | null = null;
    if (!foldersOn(caller) && caller.reader.patientById && (args.patient_id || /^PT-/i.test(who))) {
      const single = await loadPatientById(caller, who);
      if (single === undefined) return { ok: false, refusal: CANT_VERIFY };
      if (single) {
        data0 = { patients: [single], folderOf: new Map(), folders: { people: {}, notes: [], todos: [] } };
      }
    }
    if (!data0) {
      data0 = await loadPatientData(caller);
    }
    if (!data0) return { ok: false, refusal: CANT_VERIFY };
    const patients = data0.patients;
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

    // ONE read of this patient's encounters. With notes access it includes the note text
    // (used only for chief complaints); otherwise the list columns only.
    const notesPromise: Promise<{ ok: boolean; notes: EncounterNoteTextRow[] | null; list: EncounterRowLite[] | null }> = canNotes
      ? caller.reader.encounterNotesForPatient(caller.workspaceId, p.id).then((r) => (r.ok ? { ok: true, notes: r.data, list: asEncounterRows(r.data) } : { ok: false, notes: null, list: null }))
      : caller.reader.encounters(caller.workspaceId, { patientIds: [p.id] }).then((r) => (r.ok ? { ok: true, notes: null, list: r.data } : { ok: false, notes: null, list: null }));

    const [enc, world, files] = await Promise.all([
      notesPromise,
      // Case records + this patient's visits (plus visits saved without a patient id, matched by name).
      loadCaseWorld(caller, { appointments: true, patientIds: [p.id], includeUnlinked: true, patientData: data0 }),
      patientFilesFor(caller, p),
    ]);
    const apptOk = Boolean(world && world.appts);
    const visits = world?.appts ? visitsFor(p, world.appts) : [];
    const encounters = enc.list ? enc.list.filter((e) => e.patient_id === p.id) : [];
    const [billing, complaints] = await Promise.all([
      billingSummaryFor(caller, p, { ...(world ? { kv: world.kv } : {}), ...(enc.list ? { encounters } : {}) }),
      chiefComplaintsFor(caller, p.id, (p.matrix ?? {}).initialExam, enc.notes ? enc.notes.filter((n) => n.patient_id === p.id) : enc.ok ? [] : undefined),
    ]);

    const m = p.matrix ?? {};
    const hidden = caller.access.sectionHidden;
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
    const vs = visitSummary(caller, p, visits, today);
    // Backwards compatible: the last visit that was checked out.
    const lastSeen = vs.last_checked_out;

    const flowTodos = world ? caseFlowAndTodosFor(caller, world, p) : null;
    const hiddenWhy = "The case records couldn't be read just now.";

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
          // Self Represented: this patient's own Attorney Phone / Email saved on the case page.
          ...(attorneyContactIsEditable(p.attorney) && !p.is_cash_patient
            ? {
                attorney_phone: readSelfRepresentedContact(p.matrix).phone,
                attorney_email: readSelfRepresentedContact(p.matrix).email,
              }
            : {}),
          date_of_injury: p.is_cash_patient ? "" : p.date_of_loss || "",
          key_dates: caseDates,
        },
        details: world ? detailsFor(caller, p, visits) : { available: false, why: hiddenWhy },
        initial_exam: initialExamWithFallback(m.initialExam, encounters, visits),
        visits: !canSchedule
          ? { available: false, why: "This person can't open the Schedule." }
          : !apptOk
            ? { available: false, why: "The schedule couldn't be read just now." }
            : { available: true, ...vs },
        encounters: !canNotes
          ? { available: false, why: "Encounter notes are hidden for your NoteGoat role." }
          : !enc.ok
            ? { available: false, why: "The encounters couldn't be read just now." }
            : {
                available: true,
                count: encounters.length,
                unsigned: encounters.filter((e) => !e.signed).length,
                list: [...encounters]
                  .sort((a, b) => anyToIso(a.encounter_date).localeCompare(anyToIso(b.encounter_date)))
                  .slice(-LIST_CAP)
                  .map((e) => ({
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
          : !apptOk
            ? { available: false, why: "The schedule couldn't be read just now." }
            : {
                available: true,
                last_checked_out: lastSeen,
                last_attended: vs.last_attended,
                next_scheduled: vs.next_scheduled,
              },
        imaging_and_specialists: world ? imagingAndSpecialistsFor(world, p) : { available: false, why: hiddenWhy },
        patient_files: files,
        general_notes: world ? generalNotesFor(caller, world, p, 5) : { available: false, why: hiddenWhy },
        case_flow: flowTodos ? flowTodos.case_flow : { available: false, why: hiddenWhy },
        todos: flowTodos ? flowTodos.todos : { available: false, why: hiddenWhy },
        billing_summary: billing,
      },
    };
  },
};

