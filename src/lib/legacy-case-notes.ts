/**
 * Earlier Notes cleanup.
 *
 * Saving a case used to write the combined Notes text (dated log lines plus
 * the old free-form box) into patient.matrix.notes. That seed then showed the
 * dated lines again under Earlier Notes, and later saves stacked more copies.
 *
 * This module strips only exact copies of that patient's own dated entries.
 * Genuine Earlier Notes text stays. Nothing is rewritten on load; a later
 * user save may persist the cleaned value.
 */
export type DatedNoteCopySource = {
  patientId?: string;
  date: string;
  text: string;
  author?: string;
};

/** "2026-10-27" → "10/27/26", matching the dated Notes log. */
function formatCopyDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : iso;
}

/** Same one-line form `caseNotesPlainText` writes for a dated entry. */
export function datedNoteCopyLine(entry: DatedNoteCopySource): string {
  const text = entry.text.replace(/\s*\n\s*/g, " ").trim();
  const author = (entry.author ?? "").trim();
  return `${formatCopyDate(entry.date)} - ${text}${author ? ` -${author}` : ""}`;
}

function copyForms(entry: DatedNoteCopySource): string[] {
  const flat = datedNoteCopyLine(entry);
  const forms = [flat];
  if (entry.text.includes("\n")) {
    const author = (entry.author ?? "").trim();
    const multi = `${formatCopyDate(entry.date)} - ${entry.text.trim()}${author ? ` -${author}` : ""}`;
    if (multi !== flat) forms.push(multi);
  }
  return forms.filter((form) => form.trim());
}

function entriesForCleanup(entries: readonly DatedNoteCopySource[], patientId?: string): DatedNoteCopySource[] {
  const pid = (patientId ?? "").trim();
  if (!pid) return [...entries];
  return entries.filter((entry) => !entry.patientId || entry.patientId.trim() === pid);
}

/**
 * Drop lines (and multi-line blocks) that are exact copies of a dated entry
 * for this patient. Other text is kept, including a line that only resembles
 * a copy. Stacked copies are all removed.
 */
export function stripDatedNoteCopies(
  legacy: string,
  entries: readonly DatedNoteCopySource[],
  patientId?: string,
): string {
  if (!legacy) return "";
  const mine = entriesForCleanup(entries, patientId);
  const copies = new Set<string>();
  const multi: string[] = [];
  for (const entry of mine) {
    for (const form of copyForms(entry)) {
      copies.add(form);
      if (form.includes("\n")) multi.push(form);
    }
  }
  if (copies.size === 0) return legacy;

  let remaining = legacy.replace(/\r\n/g, "\n");
  multi.sort((a, b) => b.length - a.length);
  for (const block of multi) {
    if (!block) continue;
    remaining = remaining.split(block).join("");
  }

  const kept = remaining.split("\n").filter((line) => {
    if (!line.trim()) return true;
    return !copies.has(line) && !copies.has(line.trim());
  });

  return kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
}
