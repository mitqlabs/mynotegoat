/**
 * Builds a brand-new patient case record. Pure (no browser, storage or
 * Supabase), so the app's New Patient (mock-data.createPatientRecord) and the
 * G.O.A.T.+ connector's Add New Patient make the record the exact same way.
 * The caller supplies the id, the clock and the case-number settings.
 */
import { caseNumberStampFor } from "@/lib/case-number";
import type { CreatePatientDraft, PatientMatrixField, PatientRecord } from "@/lib/mock-data";

export function cleanString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return value.toString();
  return "";
}

/** "2026-12-14" or "12/14/2026" (or MM/DD/YY) → "2026-12-14". Anything else → "". */
export function toIsoDate(value: unknown): string {
  const raw = cleanString(value);
  if (!raw) return "";
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const usMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (usMatch) {
    const year = usMatch[3].length === 2 ? `20${usMatch[3]}` : usMatch[3];
    return `${year}-${usMatch[1].padStart(2, "0")}-${usMatch[2].padStart(2, "0")}`;
  }
  return "";
}

export interface NewPatientContext {
  id: string;
  /** Full ISO timestamp for createdAt. */
  createdAtIso: string;
  /** The office's "today" (YYYY-MM-DD) for lastUpdate. */
  todayIso: string;
  caseNumberFormat: string;
  /** matrix.caseSeq of every existing case, for the case-number counter. */
  existingCaseSeqs: (string | undefined)[];
}

export function buildNewPatientRecord(draft: CreatePatientDraft, ctx: NewPatientContext): PatientRecord | null {
  const firstName = cleanString(draft.firstName);
  const lastName = cleanString(draft.lastName);
  if (!firstName || !lastName) return null;

  const fullName = `${lastName}, ${firstName}`;
  const isCashPatient = draft.isCashPatient === true;
  // A new cash case does not get an invented date of injury. Existing cash
  // rows keep whatever date they already have. A PI patient can be added
  // before the case details are known: the Date Of Injury stays blank.
  const dateOfLoss = toIsoDate(draft.dateOfLoss) || "";
  const dob = toIsoDate(draft.dob);
  const matrix: Partial<Record<PatientMatrixField, string>> = {};
  const phone = cleanString(draft.phone) || "-";
  const initialExam = cleanString(draft.initialExam);
  const lienStatus = cleanString(draft.lienStatus);
  const priorCare = cleanString(draft.priorCare);
  const notes = cleanString(draft.notes);

  if (phone && phone !== "-") matrix.contact = phone;
  if (initialExam) matrix.initialExam = initialExam;
  if (lienStatus) matrix.lien = lienStatus;
  if (priorCare) matrix.priorCare = priorCare;
  if (notes) matrix.notes = notes;

  // A custom case number format applies to this new patient only; stamp it (and the
  // counter) so a later format change never renames an existing case.
  const stamp = caseNumberStampFor(ctx.caseNumberFormat, ctx.existingCaseSeqs);
  if (stamp.caseNumberFormat) matrix.caseNumberFormat = stamp.caseNumberFormat;
  if (stamp.caseSeq) matrix.caseSeq = stamp.caseSeq;

  return {
    id: ctx.id,
    fullName,
    dob,
    sex: draft.sex || undefined,
    maritalStatus: draft.maritalStatus || undefined,
    phone,
    email: cleanString(draft.email),
    address: cleanString(draft.address),
    attorney: isCashPatient ? cleanString(draft.attorney) : cleanString(draft.attorney) || "Self",
    caseStatus: draft.caseStatus ?? "Active",
    dateOfLoss,
    lastUpdate: ctx.todayIso,
    createdAt: ctx.createdAtIso,
    priority: "Normal",
    matrix: Object.keys(matrix).length > 0 ? matrix : undefined,
    isCashPatient: isCashPatient || undefined,
    locationId: cleanString(draft.locationId) || undefined,
  };
}
