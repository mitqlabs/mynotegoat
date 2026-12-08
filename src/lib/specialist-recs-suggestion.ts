/**
 * G.O.A.T. Suggestion for the Edit Specialist Referral → Recommendations box.
 *
 * Uses the same reader G.O.A.T. uses when you ask "what did dr armen recommend":
 * recommendationsFromFiles (src/lib/goat-docs.ts) picks the specialist's newest
 * REPORT in Patient Files (referral forms and imaging reports skipped) and lays
 * its Plan out as regions → Alternatives → Medications → Follow up → Costs.
 * The text is the same plain text as G.O.A.T.'s Copy button, so the box and the
 * G.O.A.T. card match. Pure, no I/O, no AI call.
 */
import { classifyDoc, fileFromDoctor, isImagingReport, pmProviders, recommendationsFromFiles, unreadFilesFromDoctors, type GoatFile, type GoatPerson } from "@/lib/goat-docs";
import { parseRegionQuery } from "@/lib/goat-regions";
import { groupsInQuestion, type GoatTermGroup } from "@/lib/goat-terms";
import type { RecBlock, RecFormatOptions } from "@/lib/goat-recs";

export type SpecialistRecsSuggestion =
  | {
      status: "found";
      /** Plain text to put in Recommendations (same as G.O.A.T.'s Copy text). */
      text: string;
      blocks: RecBlock[];
      file: { id: string; name: string; date: string; dateLabel: "dated" | "uploaded" };
      /** Who G.O.A.T. matched the report to (the specialist), if named. */
      who: string[];
    }
  | { status: "no-report"; message: string }
  | { status: "no-recs"; message: string; file?: { name: string } };

const nameKey = (n: string) =>
  (n ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").replace(/\b(dr|md|do|dc|np|pa|phd)\b/g, " ").replace(/\s+/g, " ").trim();

/** The file name itself says MRI / X-ray / CT (the same name check that decides which scans are read first). */
const IMAGING_FILE_NAME = /mri|x[\s_-]?rays?|\bxr\b|radiograph|\bct\b|cat[\s_-]?scan/i;

/**
 * The report is a doctor's report, not an MRI / X-ray / CT (those have their own
 * "Recommended clinical correlation" lines). A PM report often lists the patient's
 * earlier MRI studies ("Imaging: MRI L-SPINE – Jan 05, 2026"), so the report text
 * alone doesn't make it an imaging report: only an imaging file name, or imaging
 * content when the file isn't from this specialist, does.
 */
const isDoctorReport = (f: GoatFile, specialist: string) =>
  classifyDoc(f) !== "referral" && !IMAGING_FILE_NAME.test(f.name) && (!isImagingReport(f, []) || (specialist ? fileFromDoctor(f, specialist) : false));

export function specialistRecsSuggestion(input: {
  files: GoatFile[] | null | undefined;
  /** The specialist on this referral (Edit Specialist Referral → Specialist). */
  specialist: string;
  people?: GoatPerson[] | null;
  termGroups?: GoatTermGroup[] | null;
  recFormat?: RecFormatOptions;
}): SpecialistRecsSuggestion {
  const specialist = (input.specialist ?? "").trim();
  const all = input.files ?? [];
  const files = all.filter((f) => isDoctorReport(f, specialist));
  const unread = all.filter((f) => f.status === "unread" || f.status === "needsOcr" || f.status === "reading").length;
  const unreadBit = unread ? ` ${unread} file${unread === 1 ? " isn't" : "s aren't"} read yet.` : "";

  // The specialist is a known person even when they aren't in Contacts yet.
  const people: GoatPerson[] = [...(input.people ?? [])];
  if (specialist && !people.some((p) => nameKey(p.name) === nameKey(specialist))) {
    people.push({ name: specialist, specialty: "", referred: true });
  }
  const groups = input.termGroups ?? [];
  const question = specialist ? `recommendations from ${specialist}` : "PM recommendations";
  const asked = groupsInQuestion(question, groups);
  const rec = files.length
    ? recommendationsFromFiles(files, { question, words: [], asked, allGroups: groups, people, region: parseRegionQuery(question, asked) }, input.recFormat)
    : null;

  if (rec?.file && rec.blocks.length && rec.text.trim()) {
    return {
      status: "found",
      text: rec.text.trim(),
      blocks: rec.blocks,
      file: { id: rec.file.id, name: rec.file.name, date: rec.file.date, dateLabel: rec.file.dateLabel },
      who: rec.who,
    };
  }
  const who = specialist || "the PM";
  // The reader's own note says it checked this doctor's report(s) but found no recommendation sentences.
  if (rec?.notes.some((n) => /no recommendation sentences/i.test(n))) {
    return { status: "no-recs", message: `No recommendations found in ${who}'s report.${unreadBit}` };
  }
  const unreadTheirs = unreadFilesFromDoctors(all, specialist ? [{ name: specialist }] : pmProviders(people));
  if (unreadTheirs.length) {
    return { status: "no-report", message: `${unreadTheirs[0].name} looks like ${who}'s report but isn't read yet. Use Read files, then check again.` };
  }
  return { status: "no-report", message: `No PM report found for ${who} in Patient Files.${unreadBit}` };
}

/** Put the suggestion in the Recommendations box: fill it when empty, add it below when there's already text. */
export function applyRecsSuggestion(current: string, suggestion: string): string {
  const cur = (current ?? "").replace(/\s+$/, "");
  const sug = (suggestion ?? "").trim();
  if (!sug) return current;
  if (!cur.trim()) return sug;
  if (cur.includes(sug)) return current;
  return `${cur}\n\n${sug}`;
}
