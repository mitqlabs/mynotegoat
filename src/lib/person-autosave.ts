/**
 * Person auto-save (Mike, 12/17): DOB, Sex, Marital Status, Phone, Email,
 * Name and Address typed on the case page or the Patient Page save by
 * themselves a moment after typing stops, and again before the page is
 * left. Before this, those boxes only saved on Save (or the small
 * Patient Info Save), so typing them and then opening a case, going back,
 * or refreshing dropped them with no warning.
 *
 * Date of Injury is a case-row field, not a person-folder field. It autosaves
 * only a complete valid date, on its own, so a DOI write cannot rebuild
 * person fields from a blank case row. Clearing it waits for Save or Close.
 *
 * Shared by the case page (patient-case-file.tsx) and the Patient Page
 * (patient-folder-views.tsx) so both behave the same.
 */

/** Wait this long after the last keystroke before saving. */
export const PERSON_AUTOSAVE_DELAY_MS = 800;

/** Patient (person) fields the case page writes. Everything else is case data. */
export const PERSON_AUTOSAVE_KEYS = ["fullName", "dob", "sex", "maritalStatus", "phone", "email", "address"] as const;

/**
 * A half-typed DOB ("01/0") must never auto-save: it would clear the saved
 * date. Blank is fine (nothing to save) and so is a full MM/DD/YYYY date.
 */
export function personAutosaveReady(dobUs: string): boolean {
  const dob = (dobUs ?? "").trim();
  if (!dob) return true;
  const m = dob.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return false;
  const month = Number(m[1]);
  const day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * Date of Injury autosave waits for a complete real MM/DD/YYYY date.
 * Blank and half-typed values stay on screen until Save or Close.
 */
export function dateAutosaveReady(dateUs: string): boolean {
  const value = (dateUs ?? "").trim();
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return false;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * What an explicit Save / Close may write for Date of Injury.
 * A finished date becomes YYYY-MM-DD. A blank clears the saved date.
 * A partial or impossible date returns null so the save can stop.
 */
export function dateOfLossForExplicitSave(dateUs: string): string | null {
  const value = (dateUs ?? "").trim();
  if (!value) return "";
  if (!dateAutosaveReady(value)) return null;
  const [month, day, year] = value.split("/");
  return `${year}-${month}-${day}`;
}

/** Keep only Date of Injury (plus lastUpdate) from an edited-fields patch. */
export function pickDateOfLossPatch<T extends Record<string, unknown>>(patch: T | null | undefined): Partial<T> | null {
  if (!patch || !("dateOfLoss" in patch)) return null;
  const out: Record<string, unknown> = { dateOfLoss: patch.dateOfLoss };
  if ("lastUpdate" in patch) out.lastUpdate = patch.lastUpdate;
  return out as Partial<T>;
}

/** Keep only person fields (plus lastUpdate) from an edited-fields patch. */
export function pickPersonPatch<T extends Record<string, unknown>>(patch: T | null | undefined): Partial<T> | null {
  if (!patch) return null;
  const out: Record<string, unknown> = {};
  let hasPerson = false;
  for (const key of PERSON_AUTOSAVE_KEYS) {
    if (key in patch) {
      out[key] = patch[key];
      hasPerson = true;
    }
  }
  if (!hasPerson) return null;
  if ("lastUpdate" in patch) out.lastUpdate = patch.lastUpdate;
  return out as Partial<T>;
}

function personValueBlank(value: unknown): boolean {
  const text = value === undefined || value === null ? "" : String(value).trim();
  return text === "" || text === "-";
}

/**
 * Drop blank person fields that the case page opened with. Those blanks came
 * from the case row, not from the user, and must not overwrite the folder.
 * A real clear starts from the value the page showed, so it stays in the patch.
 */
export function dropStaleBlankPersonFields<T extends Record<string, unknown>>(
  patch: T,
  saved: Record<string, unknown>,
  baseline: Record<string, string>,
  decode: (value: string) => unknown,
): T {
  const next = { ...patch };
  for (const key of PERSON_AUTOSAVE_KEYS) {
    if (!(key in next)) continue;
    const openedBlank = !(key in baseline) || personValueBlank(decode(baseline[key]));
    if (personValueBlank(next[key]) && !personValueBlank(saved[key]) && openedBlank) {
      delete next[key];
    }
  }
  return next;
}

/** Stable key for "did the person boxes change since the last save?". */
export function personDraftKey(draft: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(draft)
      .sort()
      .map((key) => [key, draft[key]]),
  );
}
