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
  /** Exact copy lines from earlier versions of this entry, kept after an edit. */
  priorCopies?: string[];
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

export function copyForms(entry: DatedNoteCopySource): string[] {
  const flat = datedNoteCopyLine(entry);
  const forms = [flat];
  if (entry.text.includes("\n")) {
    const author = (entry.author ?? "").trim();
    const multi = `${formatCopyDate(entry.date)} - ${entry.text.trim()}${author ? ` -${author}` : ""}`;
    if (multi !== flat) forms.push(multi);
  }
  for (const prior of entry.priorCopies ?? []) {
    const line = prior.trim();
    if (line && !forms.includes(line) && !forms.includes(prior)) forms.push(prior.includes("\n") ? prior : line);
  }
  return forms.filter((form) => form.trim());
}

function entriesForCleanup(entries: readonly DatedNoteCopySource[], patientId?: string): DatedNoteCopySource[] {
  const pid = (patientId ?? "").trim();
  if (!pid) return [...entries];
  return entries.filter((entry) => !entry.patientId || entry.patientId.trim() === pid);
}

function lineMatches(line: string, copies: Set<string>): boolean {
  if (!line.trim()) return false;
  return copies.has(line) || copies.has(line.trim());
}

/** Remove a multi-line copy only when it occupies consecutive whole lines. */
function dropWholeLineBlocks(lines: string[], block: string): string[] {
  const needle = block.split("\n");
  if (needle.length < 2) return lines;
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const slice = lines.slice(i, i + needle.length);
    const matched =
      slice.length === needle.length &&
      slice.every((line, idx) => line === needle[idx] || line.trim() === needle[idx] || line.trim() === needle[idx].trim());
    if (matched) {
      i += needle.length;
      continue;
    }
    out.push(lines[i]);
    i += 1;
  }
  return out;
}

/**
 * Drop whole lines (and whole multi-line blocks) that are exact copies of a
 * dated entry for this patient. Other text is kept, including a line that only
 * resembles a copy or contains a copy as a substring. Stacked copies are all
 * removed.
 */
export function stripDatedNoteCopies(
  legacy: string,
  entries: readonly DatedNoteCopySource[],
  patientId?: string,
): string {
  if (!legacy) return legacy;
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

  const newline = legacy.includes("\r\n") ? "\r\n" : "\n";
  const originalLines = legacy.replace(/\r\n/g, "\n").split("\n");
  let lines = originalLines;
  multi.sort((a, b) => b.length - a.length);
  for (const block of multi) {
    if (block) lines = dropWholeLineBlocks(lines, block);
  }

  const kept = lines.filter((line) => !lineMatches(line, copies) || !line.trim());
  if (kept.length === originalLines.length && kept.every((line, i) => line === originalLines[i])) return legacy;

  const cleaned = kept.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
  return newline === "\r\n" ? cleaned.replace(/\n/g, "\r\n") : cleaned;
}
