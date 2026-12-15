/**
 * The patient parameter for one-patient tools. "patient" is the main name,
 * but AI apps sometimes send "query" (the name goat_search_patients uses),
 * "patient_id" or "id". All four are accepted and mean the same thing.
 */
import { z } from "zod";

const alias = (text: string) => z.string().min(1).max(120).optional().describe(text);

export const patientLookupShape = {
  patient: alias("Patient id (from goat_search_patients) or a name. You may also send it as query, patient_id, or id."),
  query: alias("Same as patient: a patient id or a name."),
  patient_id: alias("Same as patient: a patient id or a name."),
  id: alias("Same as patient: a patient id or a name."),
};

export interface PatientLookupArgs {
  patient?: string;
  query?: string;
  patient_id?: string;
  id?: string;
}

/** The patient id or name from whichever of the four names was sent ("" if none). */
export function patientArgOf(args: PatientLookupArgs): string {
  for (const v of [args.patient, args.query, args.patient_id, args.id]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export const MISSING_PATIENT = 'That request is missing something: patient (a patient id or a name).';
