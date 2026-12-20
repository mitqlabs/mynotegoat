import type { EncounterNoteTextRow } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
/**
 * G.O.A.T.+ chief complaints: pulls ONLY the "Chief Complaints" section out of
 * an encounter note's Objective (or another SOAP section if it sits there).
 * The rest of the note text is never returned.
 */

export interface ChiefComplaintSection {
  /** The section's text as written in the note. */
  text: string;
  /** The complaint list, e.g. ["neck", "upper back", "low back"]. */
  complaints: string[];
}

const BLOCK_END = /<\/(?:p|div|blockquote|li|h[1-6]|tr|td|section|article)\s*>|<br\s*\/?>/gi;

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/[\u200b\ufeff]/g, "");
}

interface Line {
  text: string;
  html: string;
}

/** Note HTML → visible lines, one per block / line break. */
export function noteLines(html: string): Line[] {
  const marked = (html ?? "").replace(BLOCK_END, "\n");
  const out: Line[] = [];
  for (const piece of marked.split("\n")) {
    const text = decodeEntities(piece.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (text) out.push({ text, html: piece });
  }
  return out;
}

const HEADING = /^chief\s+complaints?\s*:?$/i;

/** A later section heading: short, underlined or bold, and not a sentence. */
function isSectionHeading(line: Line): boolean {
  if (line.text.length > 60 || /[.;]$/.test(line.text)) return false;
  if (/<(?:u|b|strong|h[1-6])\b/i.test(line.html)) return true;
  if (/font-weight\s*:\s*(?:bolder|bold|[6-9]00)/i.test(line.html)) return true;
  return /\b(?:exam|assessment|history|vitals|plan|diagnos\w*|impression|palpation|range of motion)\b\s*[-:]?$/i.test(line.text);
}

/** The complaints listed after "as the following:" (or the whole text), split into items. */
export function splitComplaints(text: string): string[] {
  let list = text;
  const m = /(?:following|complaints?(?:\s+of)?)\s*:\s*(.+)$/i.exec(text);
  if (m) list = m[1];
  // Only the first sentence is the list; later sentences are other remarks.
  list = list.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
  list = list.replace(/[.;\s]+$/, "");
  return list
    .split(/\s*[,;]\s*|\s+and\s+/i)
    .map((s) => s.replace(/^and\s+/i, "").trim())
    .filter(Boolean);
}

/** Find the Chief Complaints section in one note section's HTML. null when there isn't one. */
export function extractChiefComplaints(html: string): ChiefComplaintSection | null {
  const lines = noteLines(html);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let body: string[] = [];
    if (HEADING.test(line.text)) {
      for (let j = i + 1; j < lines.length; j++) {
        if (HEADING.test(lines[j].text)) break;
        if (isSectionHeading(lines[j])) break;
        body.push(lines[j].text);
      }
    } else {
      // "Chief Complaints: neck, low back" written on one line.
      const inline = /^chief\s+complaints?\s*:\s*(.+)$/i.exec(line.text);
      if (!inline) continue;
      body = [inline[1].trim()];
    }
    const text = body.join(" ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    return { text, complaints: splitComplaints(text) };
  }
  return null;
}

/** A whole note section as plain text, one line per block / line break. */
export function noteSectionText(html: string): string {
  return noteLines(html ?? "")
    .map((l) => l.text)
    .join("\n");
}

/** Can this person open notes in NoteGoat? Same rule as the patient page's encounter list. */
export function canOpenNotes(caller: { access: { canView: (f: "encounters") => boolean; sectionHidden: (k: string) => boolean } }): boolean {
  return caller.access.canView("encounters") && !caller.access.sectionHidden("appointments");
}


function isoOf(raw: string): string {
  const v = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(v);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

function usOf(iso: string, raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : raw;
}

const SECTION_ORDER = ["objective", "subjective", "assessment", "plan"];

function sectionHtml(soap: Record<string, unknown> | null, key: string): string {
  const v = soap?.[key];
  return typeof v === "string" ? v : "";
}

/**
 * chief_complaints for goat_case_read / goat_get_patient.
 * Reads only this patient's notes, and only for people who can open notes.
 * Returns the Chief Complaints section only, never the rest of the note.
 */
const INITIAL_TYPE = /new\s*patient|initial/i;

/**
 * The initial visit's note: the encounter on the Initial Exam date when that
 * is set (a new-patient / initial type first if several share the date),
 * else the earliest new-patient / initial encounter, else the earliest encounter.
 */
export function pickInitialVisit<T extends { encounter_date: string; appointment_type: string }>(rows: { r: T; iso: string }[], initialExam: string | undefined): { r: T; iso: string } | null {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.iso.localeCompare(b.iso));
  const want = isoOf(initialExam ?? "");
  if (want) {
    const sameDay = sorted.filter((x) => x.iso === want);
    if (sameDay.length) return sameDay.find((x) => INITIAL_TYPE.test(x.r.appointment_type ?? "")) ?? sameDay[0];
  }
  return sorted.find((x) => INITIAL_TYPE.test(x.r.appointment_type ?? "")) ?? sorted[0];
}

/**
 * chief_complaints for goat_patient_snapshot, goat_case_read and goat_get_patient.
 * The main result is the INITIAL visit's Chief Complaints section, from the
 * Objective part of that note. Later notes' complaint sections go in
 * later_complaints. Reads only this patient's notes, and only for people who
 * can open notes. Never returns the rest of the note.
 */
export async function chiefComplaintsFor(caller: McpCaller, patientId: string, initialExam?: string, preloaded?: EncounterNoteTextRow[]): Promise<Record<string, unknown>> {
  if (!canOpenNotes(caller)) {
    return { available: false, why: "Your NoteGoat role can't open encounter notes, so G.O.A.T. can't read chief complaints for you." };
  }
  const res = preloaded ? { ok: true as const, data: preloaded } : await caller.reader.encounterNotesForPatient(caller.workspaceId, patientId);
  if (!res.ok) return { available: false, why: "The notes couldn't be read just now." };
  const rows = res.data
    .filter((r) => r.patient_id === patientId)
    .map((r) => ({ r, iso: isoOf(r.encounter_date) }))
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
  let main: Record<string, unknown> | null = null;
  let initialInfo: Record<string, unknown> | null = null;
  if (initial) {
    const { r, iso } = initial;
    const date = usOf(iso, r.encounter_date);
    initialInfo = { encounter_id: r.id, date, visit_type: r.appointment_type, signed: r.signed === true };
    const hit = extractChiefComplaints(sectionHtml(r.soap, "objective"));
    if (hit) main = { found: true, from: "initial visit", ...describe(r, iso, hit), section: "objective" };
  }
  const later: Record<string, unknown>[] = [];
  for (const { r, iso } of rows) {
    if (initial && r.id === initial.r.id) continue;
    const hit = extractChiefComplaints(sectionHtml(r.soap, "objective"));
    if (!hit) continue;
    const d = describe(r, iso, hit);
    later.push({ encounter_id: d.encounter_id, date: d.date, visit_type: d.visit_type, signed: d.signed, from_unsigned_note: d.from_unsigned_note, complaints: d.complaints });
  }
  return {
    available: true,
    found: Boolean(main),
    source: "The Chief Complaints section of the initial visit's note (Objective).",
    ...(main ?? {
      from: "initial visit",
      ...(initialInfo ? { initial_visit: initialInfo } : {}),
      why: initial ? "The initial visit's note has no Chief Complaints section." : "This patient has no encounter notes.",
    }),
    ...(later.length ? { later_complaints: { label: "Chief Complaints sections in later notes (not the initial visit)", entries: later } } : {}),
  };
}
