import type { EncounterNoteTextRow } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import {
  caseChiefComplaints,
  extractChiefComplaintsFromSoap,
  isoOfDate,
  pickInitialVisit,
} from "@/lib/chief-complaints";

/**
 * G.O.A.T.+ chief complaints: pulls ONLY the "Chief Complaints" section out of
 * an encounter note. The rest of the note text is never returned.
 * The parsing itself lives in src/lib/chief-complaints.ts, shared with the
 * Patient Page's Quick Glance, so both always show the same complaints.
 */
export {
  extractChiefComplaints,
  noteLines,
  noteSectionText,
  pickInitialVisit,
  splitComplaints,
  type ChiefComplaintSection,
} from "@/lib/chief-complaints";

/** Can this person open notes in NoteGoat? Same rule as the patient page's encounter list. */
export function canOpenNotes(caller: { access: { canView: (f: "encounters") => boolean; sectionHidden: (k: string) => boolean } }): boolean {
  return caller.access.canView("encounters") && !caller.access.sectionHidden("appointments");
}

function usOf(iso: string, raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : raw;
}

/**
 * chief_complaints for goat_patient_snapshot, goat_case_read and goat_get_patient.
 * The main result is the INITIAL visit's Chief Complaints section (Objective
 * first, then the other SOAP sections). When the initial visit's note has none,
 * the earliest other note that has the section is used (marked as a fallback).
 * Later notes' complaint sections go in later_complaints. Reads only this
 * patient's notes, and only for people who can open notes. Never returns the
 * rest of the note.
 */
export async function chiefComplaintsFor(caller: McpCaller, patientId: string, initialExam?: string, preloaded?: EncounterNoteTextRow[]): Promise<Record<string, unknown>> {
  if (!canOpenNotes(caller)) {
    return { available: false, why: "Your NoteGoat role can't open encounter notes, so G.O.A.T. can't read chief complaints for you." };
  }
  const res = preloaded ? { ok: true as const, data: preloaded } : await caller.reader.encounterNotesForPatient(caller.workspaceId, patientId);
  if (!res.ok) return { available: false, why: "The notes couldn't be read just now." };
  const mine = res.data.filter((r) => r.patient_id === patientId);
  const rows = mine
    .map((r) => ({ r, iso: isoOfDate(r.encounter_date) }))
    .sort((a, b) => a.iso.localeCompare(b.iso));
  const initial = pickInitialVisit(rows, initialExam);
  const describe = (r: EncounterNoteTextRow, iso: string, hit: { complaints: string[]; text: string }) => {
    const signed = r.signed === true;
    const date = usOf(iso, r.encounter_date);
    return {
      encounter_id: r.id,
      date,
      visit_type: r.appointment_type,
      provider: r.provider,
      signed,
      from_unsigned_note: !signed,
      note_status: signed ? "From the signed " + date + " note" : "From the unsigned " + date + " note",
      complaints: hit.complaints,
      text: hit.text,
    };
  };
  // Same shared pick the Patient Page Quick Glance uses.
  const picked = caseChiefComplaints(
    mine.map((r) => ({ id: r.id, encounterDate: r.encounter_date, appointmentType: r.appointment_type, soap: r.soap })),
    initialExam,
  );
  let main: Record<string, unknown> | null = null;
  let initialInfo: Record<string, unknown> | null = null;
  if (initial) {
    const { r, iso } = initial;
    const date = usOf(iso, r.encounter_date);
    initialInfo = { encounter_id: r.id, date, visit_type: r.appointment_type, signed: r.signed === true };
  }
  if (picked) {
    const row = rows.find((x) => x.r.id === picked.noteId)!;
    main = {
      found: true,
      from: picked.fallback ? "earlier/later note (the initial visit's note has no Chief Complaints section)" : "initial visit",
      ...describe(row.r, row.iso, picked),
      section: picked.section,
      ...(picked.fallback && initialInfo ? { initial_visit: initialInfo } : {}),
    };
  }
  const later: Record<string, unknown>[] = [];
  for (const { r, iso } of rows) {
    if (picked && r.id === picked.noteId) continue;
    if (initial && r.id === initial.r.id) continue;
    const hit = extractChiefComplaintsFromSoap(r.soap);
    if (!hit) continue;
    const d = describe(r, iso, hit);
    later.push({ encounter_id: d.encounter_id, date: d.date, visit_type: d.visit_type, signed: d.signed, from_unsigned_note: d.from_unsigned_note, complaints: d.complaints });
  }
  return {
    available: true,
    found: Boolean(main),
    source: "The Chief Complaints section of the initial visit's note (Objective first, then the other note sections).",
    ...(main ?? {
      from: "initial visit",
      ...(initialInfo ? { initial_visit: initialInfo } : {}),
      why: initial ? "No note on this case has a Chief Complaints section." : "This patient has no encounter notes.",
    }),
    ...(later.length ? { later_complaints: { label: "Chief Complaints sections in later notes (not the initial visit)", entries: later } } : {}),
  };
}

