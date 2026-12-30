/**
 * One patient's case pieces (General Notes, Case Flow + to-dos, imaging and
 * specialist referrals, Additional Details), built exactly the way
 * goat_case_read builds them, so goat_patient_snapshot can return the same
 * answers in its one call. Hidden panels stay hidden. Read-only.
 */
import { imagingToGoat, specialistToGoat } from "@/lib/goat-context";
import { usableLegacyMriFindings } from "@/lib/legacy-mri";
import { normalizeReviewStatus } from "@/lib/review-status";
import { buildDischargeIndex, patientDischargeInfo } from "@/lib/discharge-date";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { KEYS, caseNoteEntriesForCleanup, normalizeCaseNotes, normalizeOverrides, toPatientRecord, toScheduleRecord } from "@/lib/mcp/records";
import { stripDatedNoteCopies } from "@/lib/legacy-case-notes";
import { caseFlowItems, caseFlowLine, openTasks, sameFolder, type CaseWorld } from "@/lib/mcp/tools/case-context";
import { usDate } from "@/lib/mcp/tools/shared";

const has = (v: string | undefined) => Boolean((v ?? "").trim()) && (v ?? "").trim() !== "-";
const notOnFile = (v: string | undefined) => (has(v) ? (v ?? "").trim() : "");

function toIso(raw: string | undefined): string {
  const v = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(v);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}

function flagWords(f: { patientRefused: boolean; completedPriorCare: boolean; notNeeded: boolean }, noLabel: string): string[] {
  return [f.patientRefused ? "Patient Refused" : "", f.completedPriorCare ? "Completed Prior Care" : "", f.notNeeded ? noLabel : ""].filter(Boolean);
}

/** General Notes (case notes + folder notes), newest first. */
export function generalNotesFor(caller: McpCaller, world: CaseWorld, p: PatientRowLite, cap = 30): unknown {
  if (caller.access.sectionHidden("notes")) return { available: false, why: "General Notes are hidden for your NoteGoat role." };
  const m = p.matrix ?? {};
  const entries = normalizeCaseNotes(world.kv.get(KEYS.caseNotes)).filter((n) => n.patientId === p.id);
  const folderId = world.data.folderOf.get(p.id);
  const folderNotes = folderId ? world.data.folders.notes.filter((n) => n.folderId === folderId && !n.deleted) : [];
  const rows = [
    ...entries.map((n) => ({ date: usDate(n.date), author: n.author, text: n.text, iso: n.date })),
    ...folderNotes.map((n) => ({ date: usDate(n.date), author: n.author, text: n.text, iso: n.date, folder_note: true })),
  ].sort((a, b) => b.iso.localeCompare(a.iso));
  // The old free-form Notes text, shown on the patient page as "Earlier Notes":
  // casemate.case-notes.v1[patientId] once saved there, else the legacy matrix.notes.
  // It stays listed even after dated notes (e.g. a referral Auto-Note) exist.
  const legacyMap = world.kv.get(KEYS.legacyCaseNotes);
  const legacyStored = legacyMap && typeof legacyMap === "object" && !Array.isArray(legacyMap) && Object.prototype.hasOwnProperty.call(legacyMap, p.id)
    ? String((legacyMap as Record<string, unknown>)[p.id] ?? "")
    : null;
  const earlierRaw = legacyStored !== null ? legacyStored : (m.notes ?? "");
  const earlier = stripDatedNoteCopies(earlierRaw, caseNoteEntriesForCleanup(world.kv.get(KEYS.caseNotes)), p.id).trim();
  const earlierRows = has(earlier) ? [{ date: "", author: "", text: earlier, earlier_notes: true }] : [];
  if (rows.length || earlierRows.length) {
    return {
      count: rows.length + earlierRows.length,
      newest_first: [...rows.slice(0, cap).map((r) => ({ ...r, iso: undefined })), ...earlierRows],
    };
  }
  return { count: 0, newest_first: [] };
}

/** Case Flow rows and the patient's to-dos. */
export function caseFlowAndTodosFor(caller: McpCaller, world: CaseWorld, p: PatientRowLite): { case_flow: unknown; todos: unknown } {
  if (caller.access.sectionHidden("reExam")) {
    const why = "The Case Flow & To-Do panel is hidden for your NoteGoat role.";
    return { case_flow: { available: false, why }, todos: { available: false, why } };
  }
  const t = openTasks(world).filter((x) => x.patientId && sameFolder(world, x.patientId, p.id));
  return {
    case_flow: caseFlowItems(caller, world, [p]).map(caseFlowLine),
    todos: {
      open: t.filter((x) => !x.done).map((x) => ({ title: x.title, due: usDate(x.dueDate), priority: x.priority, assignee: x.assignee })),
      done_count: t.filter((x) => x.done).length,
    },
  };
}

/** X-Ray / MRI / CT / specialist referrals with dates, findings, and the marked flags. */
export function imagingAndSpecialistsFor(world: CaseWorld, p: PatientRowLite) {
  const m = p.matrix ?? {};
  const asList = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const mriCenters = asList(p.mri_referrals).map((r) => String(r.center ?? ""));
  const ov = normalizeOverrides(world.kv.get(KEYS.overrides))[p.id];
  return {
    xray: asList(p.xray_referrals).map((r) => imagingToGoat(r, "X-Ray")),
    mri_ct: asList(p.mri_referrals).map((r) => imagingToGoat(r, "MRI")),
    specialists: asList(p.specialist_referrals).map((r) => specialistToGoat(r)),
    xray_findings: notOnFile(m.xrayFindings),
    mri_ct_findings: usableLegacyMriFindings(m.mriCtFindings ?? "", mriCenters),
    specialist_recommendations: notOnFile(m.specialistRecommendations),
    marked: ov
      ? {
          xray: flagWords(ov.xray, "No X-Ray"),
          mri_ct: flagWords(ov.mriCt, "No MRI"),
          specialist: flagWords(ov.specialist, "No Spcl"),
        }
      : { xray: [], mri_ct: [], specialist: [] },
  };
}

/** Additional Details: discharge (attended Discharge visit, else the Discharge box), R&B sent, lien, review, prior care. */
export function detailsFor(caller: McpCaller, p: PatientRowLite, mine: AppointmentRowLite[]): unknown {
  if (caller.access.sectionHidden("additionalDetails")) return { available: false, why: "Additional Details are hidden for your NoteGoat role." };
  const m = p.matrix ?? {};
  const discharge = patientDischargeInfo(toPatientRecord(p), buildDischargeIndex(mine.map(toScheduleRecord)));
  return {
    discharge: discharge.date,
    discharge_from: discharge.source === "visit" ? "the attended Discharge visit" : discharge.source === "manual" ? "the Discharge box" : "",
    rb_sent: usDate(toIso(m.rbSent)) || notOnFile(m.rbSent),
    lien: notOnFile(m.lien),
    claim_document: caller.office.claimDocument === "lop" ? "LOP" : "Lien",
    review: normalizeReviewStatus(m.review),
    prior_care: notOnFile(m.priorCare),
  };
}
