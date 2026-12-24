/**
 * Chief Complaints — ONE shared extraction helper for the Patient Page
 * Quick Glance and for G.O.A.T.+ (goat_patient_snapshot, goat_case_read,
 * goat_get_patient), so both always show the exact same Chief Complaints.
 *
 * Mike's Chief Complaints macro (Objective, Initial Exam) writes:
 *   <blockquote><span style="font-weight: bolder;"><u>Chief Complaints</u></span></blockquote>
 *   <blockquote>Mr. Smith stated their chief complaints as the following: [[what_are_your_chief_complaints]].</blockquote>
 * Pure text helpers only (no server imports), so the browser can use them too.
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
  /** This line came from a list item (<li>). */
  li: boolean;
}

/** Note HTML → visible lines, one per block / line break. */
export function noteLines(html: string): Line[] {
  const marked = (html ?? "").replace(BLOCK_END, "\n");
  const out: Line[] = [];
  for (const piece of marked.split("\n")) {
    const text = decodeEntities(piece.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (text) out.push({ text, html: piece, li: /<li\b/i.test(piece) });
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

/** An unanswered macro placeholder ("[[what_are_your_chief_complaints]]") is not a complaint. */
const PLACEHOLDER = /\[\[[^\]]*\]\]|\{\{[^}]*\}\}/g;

function cleanItem(s: string): string {
  return s
    .replace(PLACEHOLDER, "")
    .replace(/^[\s\-–—•*·\d.)]+/, "")
    .replace(/^and\s+/i, "")
    .replace(/[.;,\s]+$/, "")
    .trim();
}

/** The complaints listed after "as the following:" (or the whole text), split into items. */
export function splitComplaints(text: string, opts: { lines?: string[] } = {}): string[] {
  // Bullet / one-per-line lists: each line is one complaint.
  if (opts.lines && opts.lines.length > 1) {
    const items = opts.lines.flatMap((l) => splitComplaints(l));
    return dedupe(items);
  }
  let list = text.replace(PLACEHOLDER, " ");
  const m = /(?:following|complaints?(?:\s+of)?)\s*:\s*(.+)$/i.exec(list);
  if (m) list = m[1];
  else if (/chief\s+complaints?\b/i.test(list) && /:\s*$/.test(list)) return [];
  // Only the first sentence is the list; later sentences are other remarks.
  list = list.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
  list = list.replace(/[.;\s]+$/, "");
  return dedupe(
    list
      .split(/\s*[,;•]\s*|\s+and\s+/i)
      .map(cleanItem)
      .filter(Boolean),
  );
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    const k = it.toLowerCase();
    if (!it || seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}

/** Find the Chief Complaints section in one note section's HTML. null when there isn't one. */
export function extractChiefComplaints(html: string): ChiefComplaintSection | null {
  const lines = noteLines(html);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let body: Line[] = [];
    if (HEADING.test(line.text)) {
      for (let j = i + 1; j < lines.length; j++) {
        if (HEADING.test(lines[j].text)) break;
        if (isSectionHeading(lines[j]) && !lines[j].li) break;
        body.push(lines[j]);
      }
    } else {
      // "Chief Complaints: neck, low back" written on one line.
      const inline = /^chief\s+complaints?\s*:\s*(.+)$/i.exec(line.text);
      if (!inline) continue;
      body = [{ ...line, text: inline[1].trim() }];
      // Bullets right under an inline "Chief Complaints:" line.
      if (!inline[1].replace(PLACEHOLDER, "").trim()) {
        body = [];
        for (let j = i + 1; j < lines.length; j++) {
          if (isSectionHeading(lines[j]) && !lines[j].li) break;
          body.push(lines[j]);
        }
      }
    }
    const text = body
      .map((l) => l.text)
      .join(" ")
      .replace(PLACEHOLDER, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const bulletLines = body.filter((l) => l.li || /^[\-–—•*·]\s*/.test(l.text)).map((l) => l.text);
    const complaints =
      bulletLines.length >= 1 && bulletLines.length === body.length
        ? splitComplaints(text, { lines: bulletLines })
        : body.length > 1 && body.every((l) => !/[.!]$/.test(l.text)) && !/following|complaints?\s*:/i.test(body[0].text)
          ? splitComplaints(text, { lines: body.map((l) => l.text) })
          : splitComplaints(text);
    if (!complaints.length) continue;
    return { text, complaints: orderComplaints(complaints) };
  }
  return null;
}

/** A whole note section as plain text, one line per block / line break. */
export function noteSectionText(html: string): string {
  return noteLines(html ?? "")
    .map((l) => l.text)
    .join("\n");
}

const SECTION_ORDER = ["objective", "subjective", "assessment", "plan"];

function sectionHtml(soap: Record<string, unknown> | null | undefined, key: string): string {
  const v = soap?.[key];
  return typeof v === "string" ? v : "";
}

/** Chief Complaints in a whole note: Objective first (where Mike's macro puts it), then the other SOAP sections. */
export function extractChiefComplaintsFromSoap(
  soap: Record<string, unknown> | null | undefined,
): (ChiefComplaintSection & { section: string }) | null {
  for (const key of SECTION_ORDER) {
    const hit = extractChiefComplaints(sectionHtml(soap, key));
    if (hit) return { ...hit, section: key };
  }
  return null;
}

export function isoOfDate(raw: string): string {
  const v = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(v);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

const INITIAL_TYPE = /new\s*patient|initial/i;

/**
 * The initial visit's note: the encounter on the Initial Exam date when that
 * is set (a new-patient / initial type first if several share the date),
 * else the earliest new-patient / initial encounter, else the earliest encounter.
 */
export function pickInitialVisit<T extends { encounter_date: string; appointment_type: string }>(
  rows: { r: T; iso: string }[],
  initialExam: string | undefined,
): { r: T; iso: string } | null {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.iso.localeCompare(b.iso));
  const want = isoOfDate(initialExam ?? "");
  if (want) {
    const sameDay = sorted.filter((x) => x.iso === want);
    if (sameDay.length) return sameDay.find((x) => INITIAL_TYPE.test(x.r.appointment_type ?? "")) ?? sameDay[0];
  }
  return sorted.find((x) => INITIAL_TYPE.test(x.r.appointment_type ?? "")) ?? sorted[0];
}

export interface ChiefComplaintNote {
  id: string;
  encounterDate: string;
  appointmentType: string;
  soap: Record<string, unknown> | null | undefined;
  /** False when the note's SOAP isn't loaded yet (browser summary rows). */
  hydrated?: boolean;
}

export interface CaseChiefComplaints {
  complaints: string[];
  text: string;
  noteId: string;
  date: string;
  visitType: string;
  section: string;
  /** True when the Initial Exam note had none and an earlier/later note supplied them. */
  fallback: boolean;
}

/**
 * The case's Chief Complaints: from the Initial Exam / New Patient note when it
 * has the section; otherwise from the earliest other note that has one
 * (e.g. a copied-forward or late-added Initial Exam). null when no note has one.
 */
export function caseChiefComplaints(notes: ChiefComplaintNote[], initialExam?: string): CaseChiefComplaints | null {
  const rows = notes
    .filter((n) => n.hydrated !== false)
    .map((n) => ({ r: { ...n, encounter_date: n.encounterDate, appointment_type: n.appointmentType }, iso: isoOfDate(n.encounterDate) }))
    .sort((a, b) => a.iso.localeCompare(b.iso));
  const initial = pickInitialVisit(rows, initialExam);
  const order = initial ? [initial, ...rows.filter((x) => x.r.id !== initial.r.id)] : rows;
  for (const { r } of order) {
    const hit = extractChiefComplaintsFromSoap(r.soap);
    if (!hit) continue;
    return {
      complaints: hit.complaints,
      text: hit.text,
      noteId: r.id,
      date: r.encounterDate,
      visitType: r.appointmentType,
      section: hit.section,
      fallback: Boolean(initial && r.id !== initial.r.id),
    };
  }
  return null;
}

/**
 * Top-down anatomical order for Chief Complaints, matching NoteGoat's diagnosis
 * ordering (mcp/diagnosis-order.ts): Head → Neck → Upper/Mid Back → Low Back →
 * Shoulder → Elbow/Arm → Wrist/Hand → Hip → Knee/Thigh → Ankle/Foot.
 */
const COMPLAINT_REGION_PATTERNS: Array<[number, RegExp]> = [
  [0, /\b(headaches?|head|migraines?|tmj|jaw|face|facial)\b/i],
  [1, /\b(neck|cervical)\b/i],
  [2, /\b(upper[\s-]*back|mid[\s-]*back|middle[\s-]*back|thoracic|ribs?)\b/i],
  [3, /\b(low(er)?[\s-]*back|lumbar|sacrum|sacral|sacroiliac|si joint|tailbone|coccyx)\b/i],
  [4, /\bshoulders?\b/i],
  [5, /\b(elbows?|arms?|forearms?)\b/i],
  [6, /\b(wrists?|hands?|fingers?|thumbs?)\b/i],
  [7, /\b(hips?|pelvi\w*|groin|buttocks?)\b/i],
  [8, /\b(knees?|thighs?|legs?)\b/i],
  [9, /\b(ankles?|foot|feet|toes?|cal(f|ves)|heels?)\b/i],
];

/** Region rank for one complaint; unrecognized complaints rank after every region. */
export function complaintRegionRank(complaint: string): number {
  for (const [rank, re] of COMPLAINT_REGION_PATTERNS) if (re.test(complaint)) return rank;
  return COMPLAINT_REGION_PATTERNS.length;
}

/** Stable top-down sort: same-region items (e.g. Right / Left Shoulder) and unrecognized items keep their original order. */
export function sortComplaintsTopDown(complaints: string[]): string[] {
  return complaints
    .map((c, i) => ({ c, i, r: complaintRegionRank(c) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}

const COMPLAINT_ACRONYMS = new Set(["TMJ", "SI", "MRI", "CT"]);
const TITLE_SMALL_WORDS = new Set(["of", "the", "and", "in", "on", "to", "a", "an", "with"]);

/** Clean Title Case for one complaint; all-caps acronyms like TMJ are kept. */
export function titleCaseComplaint(complaint: string): string {
  let wordIndex = 0;
  return complaint.replace(/[A-Za-z][A-Za-z']*/g, (word) => {
    if (COMPLAINT_ACRONYMS.has(word.toUpperCase())) return word.toUpperCase();
    const idx = wordIndex++;
    if (word.length >= 2 && word === word.toUpperCase()) return word;
    const lower = word.toLowerCase();
    if (idx > 0 && TITLE_SMALL_WORDS.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  });
}

/** Sort top-down, then Title Case. Used for every Chief Complaints list the helper returns. */
export function orderComplaints(complaints: string[]): string[] {
  return sortComplaintsTopDown(complaints).map(titleCaseComplaint);
}
