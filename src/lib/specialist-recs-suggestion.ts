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
import { classifyDoc, fileFromDoctor, isImagingFileName, isImagingReport, isPmPerson, pmProviders, recommendationsFromFiles, unreadFilesFromDoctors, type GoatFile, type GoatPerson } from "@/lib/goat-docs";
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
      /** Picked because the file NAME says "PM REPORT"; the doctor's name isn't in the file. */
      nameOnly?: boolean;
    }
  | { status: "no-report"; message: string; /** Files in Patient Files not read yet (or being read). */ unread?: number }
  | { status: "no-recs"; message: string; file?: { name: string }; unread?: number };

const nameKey = (n: string) =>
  (n ?? "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").replace(/\b(dr|md|do|dc|np|pa|phd)\b/g, " ").replace(/\s+/g, " ").trim();

/**
 * The report is a doctor's report, not an MRI / X-ray / CT (those have their own
 * "Recommended clinical correlation" lines). A PM report often lists the patient's
 * earlier MRI studies ("Imaging: MRI L-SPINE – Jan 05, 2026"), so the report text
 * alone doesn't make it an imaging report: only an imaging file name, or imaging
 * content when the file isn't from this specialist, does.
 */
const isDoctorReport = (f: GoatFile, specialist: string, pm: boolean) =>
  classifyDoc(f) !== "referral" && !isImagingFileName(f.name) && (!isImagingReport(f, []) || (specialist ? fileFromDoctor(f, specialist, pm) : false));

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
  // The specialist is a known person even when they aren't in Contacts yet.
  const people: GoatPerson[] = [...(input.people ?? [])];
  if (specialist && !people.some((p) => nameKey(p.name) === nameKey(specialist))) {
    people.push({ name: specialist, specialty: "", referred: true });
  }
  const person = specialist ? people.find((p) => nameKey(p.name) === nameKey(specialist)) : undefined;
  // A file named "PM REPORT" counts as theirs when they are a pain-management doctor
  // (saved as PM, or a referred specialist with no specialty saved).
  const pm = person ? isPmPerson(person) : true;
  const files = all.filter((f) => isDoctorReport(f, specialist, pm));
  const unread = all.filter((f) => f.status === "unread" || f.status === "needsOcr" || f.status === "reading").length;
  const unreadBit = unread ? ` ${unread} file${unread === 1 ? " isn't" : "s aren't"} read yet.` : "";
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
      ...(rec.nameOnly ? { nameOnly: true } : {}),
    };
  }
  const who = specialist || "the PM";
  // The reader's own note says it checked this doctor's report(s) but found no recommendation sentences.
  if (rec?.notes.some((n) => /no recommendation sentences/i.test(n))) {
    return { status: "no-recs", message: `No recommendations found in ${who}'s report.${unreadBit}`, unread };
  }
  const unreadTheirs = unreadFilesFromDoctors(all, person ? [person] : pmProviders(people));
  if (unreadTheirs.length) {
    return { status: "no-report", message: `${unreadTheirs[0].name} looks like ${who}'s report but isn't read yet. Use Read files, then check again.`, unread };
  }
  return { status: "no-report", message: `No PM report found for ${who} in Patient Files.${unreadBit}`, unread };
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
