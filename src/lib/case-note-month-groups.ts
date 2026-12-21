/**
 * Patient Notes list — display-only grouping of dated notes by Month + Year.
 *
 * Pure presentation helper: it never changes a note, its date, or the stored
 * format. Notes arrive newest first (entriesForPatient) and keep that order
 * inside each month. Months run newest first, e.g. "November 2026",
 * "September 2026", "July 2026". Notes whose date can't be read go to a final
 * "Undated" group so nothing is ever hidden.
 */

export interface NoteMonthGroup<T> {
  /** "YYYY-MM", or "undated". */
  key: string;
  /** Title Case label, e.g. "July 2026". */
  label: string;
  notes: T[];
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export const UNDATED_MONTH_KEY = "undated";

function validMonthDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2999) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Reads a note date in the formats NoteGoat uses — ISO "YYYY-MM-DD" (stored),
 * "MM/DD/YY" (displayed), "MM/DD/YYYY", and ISO timestamps — and returns
 * "YYYY-MM", or null when it can't be read.
 */
export function noteMonthKey(date: string | null | undefined): string | null {
  const s = (date ?? "").trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    return validMonthDay(y, mo, d) ? `${y}-${String(mo).padStart(2, "0")}` : null;
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mo = Number(m[1]), d = Number(m[2]);
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return validMonthDay(y, mo, d) ? `${y}-${String(mo).padStart(2, "0")}` : null;
  }
  return null;
}

/** "2026-07" → "July 2026". */
export function monthGroupLabel(key: string): string {
  if (key === UNDATED_MONTH_KEY) return "Undated";
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return key;
  return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}

/** Groups notes by Month + Year, newest month first; order inside a month is kept. */
export function groupNotesByMonth<T extends { date: string }>(notes: readonly T[]): NoteMonthGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const n of notes) {
    const key = noteMonthKey(n.date) ?? UNDATED_MONTH_KEY;
    const list = byKey.get(key);
    if (list) list.push(n);
    else byKey.set(key, [n]);
  }
  const keys = [...byKey.keys()].filter((k) => k !== UNDATED_MONTH_KEY).sort((a, b) => b.localeCompare(a));
  if (byKey.has(UNDATED_MONTH_KEY)) keys.push(UNDATED_MONTH_KEY);
  return keys.map((key) => ({ key, label: monthGroupLabel(key), notes: byKey.get(key)! }));
}

/**
 * Default open state: every month open when there are 2 or fewer months;
 * otherwise only the newest month is open and older months start collapsed.
 */
export function defaultMonthOpen(index: number, monthCount: number): boolean {
  return monthCount <= 2 || index === 0;
}
