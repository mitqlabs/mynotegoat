/**
 * Earlier Notes must not repeat dated Notes-log lines.
 * Made-up names only.
 * Run: npx tsx scripts/tests/legacy-case-notes.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { caseNotesPlainText, deleteEntry, makeEntry, updateEntry, type CaseNoteEntry } from "../../src/lib/case-note-entries";
import { cleanLegacyNotesText, readCleanLegacyNotes } from "../../src/lib/case-notes";
import { datedNoteCopyLine, stripDatedNoteCopies } from "../../src/lib/legacy-case-notes";

let n = 0;
const t = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok - ${name}`);
};

const at = (iso: string) => new Date(iso);
const mk = (text: string, author: string, when: string, pid = "p-riley"): CaseNoteEntry =>
  makeEntry({ patientId: pid, text, author, authorUserId: "u-demo", now: at(when) })!;

const riley = mk("Called the attorney about records.", "Dr. Avery Chen", "2026-12-29T15:00:00");
const jordan = mk("Left a voicemail for the patient.", "Hannah M.", "2026-12-28T15:00:00");
const multiline = mk("Spoke with imaging.\nReport is still pending.", "Dr. Avery Chen", "2026-12-27T15:00:00");
const otherPatient = mk("Records arrived from the other chart.", "Dr. Avery Chen", "2026-12-29T16:00:00", "p-other");

t("copy line matches the combined Notes format", () => {
  assert.equal(datedNoteCopyLine(riley), "12/29/26 - Called the attorney about records. -Dr. Avery Chen");
});

t("strips one exact copy and keeps genuine Earlier Notes", () => {
  const genuine = "Prefers morning visits.\nAllergic to latex.";
  const polluted = `${datedNoteCopyLine(riley)}\n${genuine}`;
  assert.equal(stripDatedNoteCopies(polluted, [riley], "p-riley"), genuine);
});

t("strips stacked copies from later saves", () => {
  const genuine = "Chart kept open for the file.";
  const copy = datedNoteCopyLine(riley);
  const polluted = `${copy}\n${copy}\n${jordanCopy()}\n${copy}\n${genuine}`;
  function jordanCopy() {
    return datedNoteCopyLine(jordan);
  }
  assert.equal(stripDatedNoteCopies(polluted, [riley, jordan], "p-riley"), genuine);
});

t("keeps a line that only resembles a dated entry", () => {
  const genuine = "12/29/26 - Called the attorney about records. -Someone Else";
  assert.equal(stripDatedNoteCopies(genuine, [riley], "p-riley"), genuine);
  const almost = "Called the attorney about records.";
  assert.equal(stripDatedNoteCopies(almost, [riley], "p-riley"), almost);
});

t("does not strip another patient's copy line", () => {
  const copy = datedNoteCopyLine(otherPatient);
  assert.equal(stripDatedNoteCopies(copy, [riley, otherPatient], "p-riley"), copy);
});

t("handles a multi-line dated entry stored as one flattened copy", () => {
  const genuine = "Bring MRI disc next visit.";
  const polluted = `${datedNoteCopyLine(multiline)}\n${genuine}`;
  assert.equal(datedNoteCopyLine(multiline), "12/27/26 - Spoke with imaging. Report is still pending. -Dr. Avery Chen");
  assert.equal(stripDatedNoteCopies(polluted, [multiline], "p-riley"), genuine);
});

t("handles a multi-line dated entry copied with its original line breaks", () => {
  const genuine = "Bring MRI disc next visit.";
  const block = "12/27/26 - Spoke with imaging.\nReport is still pending. -Dr. Avery Chen";
  const polluted = `${block}\n${genuine}`;
  assert.equal(stripDatedNoteCopies(polluted, [multiline], "p-riley"), genuine);
});

t("deleted dated entry still hides its stale copy", () => {
  const gone = { ...riley, deleted: true };
  const genuine = "Prefers morning visits.";
  const polluted = `${datedNoteCopyLine(gone)}\n${genuine}`;
  assert.equal(stripDatedNoteCopies(polluted, [gone], "p-riley"), genuine);
});

t("editing a dated entry keeps the previous copy hidden", () => {
  const edited = updateEntry([riley], riley.id, { text: "Called the attorney about records and the lien." }, "Dr. Avery Chen")[0];
  const stale = datedNoteCopyLine(riley);
  const genuine = "Prefers morning visits.";
  assert.ok(edited.priorCopies?.includes(stale), "edit remembers the previous copy line");
  assert.equal(stripDatedNoteCopies(`${stale}\n${genuine}`, [edited], "p-riley"), genuine);
});

t("changing a dated entry's date keeps the previous copy hidden", () => {
  const edited = updateEntry([riley], riley.id, { date: "2026-12-30" }, "Dr. Avery Chen")[0];
  const stale = datedNoteCopyLine(riley);
  assert.equal(stripDatedNoteCopies(stale, [edited], "p-riley"), "");
});

t("deleting an edited dated entry still hides the old copy", () => {
  const edited = updateEntry([riley], riley.id, { text: "Called the attorney about records and the lien." }, "Dr. Avery Chen");
  const gone = deleteEntry(edited, riley.id, "Dr. Avery Chen")[0];
  const stale = datedNoteCopyLine(riley);
  const genuine = "Prefers morning visits.";
  assert.equal(gone.deleted, true);
  assert.equal(stripDatedNoteCopies(`${stale}\n${genuine}`, [gone], "p-riley"), genuine);
});

t("editing a dated note does not rewrite the legacy notes store", () => {
  const hook = readFileSync("src/hooks/use-case-note-entries.ts", "utf8");
  const store = readFileSync("src/lib/case-notes.ts", "utf8");
  assert.equal(hook.includes("retireLegacyCopiesOfEntry"), false);
  assert.equal(store.includes("retireLegacyCopiesOfEntry"), false);
  assert.equal(hook.includes("setCaseNote"), false);
});

t("cleanup returns genuine text unchanged when no copy is removed", () => {
  const genuine = "\r\nPrefers morning visits.\r\nAllergic to latex.\r\n";
  assert.equal(stripDatedNoteCopies(genuine, [riley], "p-riley"), genuine);
  const unrelated = "Chart kept open for the file.";
  assert.equal(stripDatedNoteCopies(unrelated, [otherPatient], "p-riley"), unrelated);
});

t("multiline copy removal only drops whole lines", () => {
  const genuine = "Bring MRI disc next visit.";
  const embedded = `Please read: 12/27/26 - Spoke with imaging.\nReport is still pending. -Dr. Avery Chen and call back.`;
  assert.equal(stripDatedNoteCopies(`${embedded}\n${genuine}`, [multiline], "p-riley"), `${embedded}\n${genuine}`);
});

t("combined plain text lists each dated note once", () => {
  const genuine = "Prefers morning visits.";
  const polluted = `${datedNoteCopyLine(riley)}\n${datedNoteCopyLine(jordan)}\n${genuine}`;
  const txt = caseNotesPlainText([riley, jordan], polluted);
  assert.equal(txt, `${datedNoteCopyLine(riley)}\n${datedNoteCopyLine(jordan)}\n${genuine}`);
  assert.equal(txt.split(datedNoteCopyLine(riley)).length - 1, 1);
});

t("save path persists cleaned Earlier Notes, not the combined log", () => {
  const mem = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const genuine = "Prefers morning visits.";
  const copy = datedNoteCopyLine(riley);
  mem.set("casemate.case-note-entries.v1", JSON.stringify([riley]));
  mem.set("casemate.case-notes.v1", JSON.stringify({ "p-riley": `${copy}\n${genuine}` }));
  const saved = readCleanLegacyNotes("p-riley", `${copy}\n${datedNoteCopyLine(jordan)}\n${genuine}`).trim();
  assert.equal(saved, genuine);
  assert.equal(saved.includes(copy), false);
});

t("open case save cannot write a stale copy back after an edit", () => {
  const mem = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const genuine = "Prefers morning visits.";
  const stale = datedNoteCopyLine(riley);
  const edited = updateEntry([riley], riley.id, { text: "Called the attorney about records and the lien." }, "Dr. Avery Chen")[0];
  mem.set("casemate.case-note-entries.v1", JSON.stringify([edited]));
  const saved = cleanLegacyNotesText("p-riley", `${stale}\n${genuine}`).trim();
  assert.equal(saved, genuine);
});

t("case save writes Earlier Notes, not the combined dated log", () => {
  const src = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.ok(src.includes("notes: cleanLegacyNotesText(patient.id, earlierNotes).trim()"), "save writes cleaned Earlier Notes");
  assert.equal(src.includes("notes: patientNotes.trim()"), false, "save no longer writes combined patientNotes");
});

t("MCP Earlier Notes and folder view clean copies on read", () => {
  const mcp = readFileSync("src/lib/mcp/patient-case-parts.ts", "utf8");
  const folder = readFileSync("src/components/patient-folder-live.tsx", "utf8");
  const reports = readFileSync("src/lib/mcp/tools/report-pdf-tools.ts", "utf8");
  assert.ok(mcp.includes("stripDatedNoteCopies"), "MCP general notes clean Earlier Notes");
  assert.ok(folder.includes("stripDatedNoteCopies"), "folder view cleans Earlier Notes");
  assert.ok(reports.includes("stripDatedNoteCopies"), "MCP reports keep dated notes and cleaned Earlier Notes");
  const entriesHook = readFileSync("src/hooks/use-case-note-entries.ts", "utf8");
  assert.ok(entriesHook.includes("notifyChange(CASE_NOTE_ENTRIES_KEY)"), "cloud note arrival notifies cleanup");
  const merge = readFileSync("src/components/merge-patients-modal.tsx", "utf8");
  assert.ok(merge.includes("matrixValueFor(winner, field)"), "merge default choice uses cleaned notes");
  assert.ok(merge.includes("matrixValueFor(p, key).trim()"), "merge rows use cleaned notes");
  assert.equal(entriesHook.includes("retireLegacyCopiesOfEntry"), false, "edit does not rewrite the legacy notes map");
});

console.log(`\n${n} passed`);
