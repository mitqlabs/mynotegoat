/**
 * Cash / Non-PI case type. The rest of the app stores this as
 * `isCashPatient` on the patient (or case) record. The Case List tab
 * label lives here so it can be renamed in one place later (e.g. to "Cash").
 */

import { sumPackagePayments, type PatientPackage } from "@/lib/patient-packages";

export const NON_PI_LABEL = "Non-PI";

export function isNonPiPatient(
  patient: { isCashPatient?: boolean } | null | undefined,
): boolean {
  return Boolean(patient?.isCashPatient);
}

/** Package balance still due, or null when the patient has no packages. */
export function nonPiPackageBalance(packages: PatientPackage[] | undefined): number | null {
  if (!packages?.length) return null;
  let any = false;
  let balance = 0;
  for (const pkg of packages) {
    if (pkg.status === "refunded") continue;
    any = true;
    balance += Math.max(0, pkg.snapshot.discountedPrice - sumPackagePayments(pkg));
  }
  return any ? balance : null;
}

const NOT_A_VISIT = /^(cancell?ed|cancel|no[\s-]?show)$/i;

function visitDateToIso(value: string): string {
  const t = (value ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/.exec(t);
  if (!m) return "";
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/** Earliest appointment date that still counts as a visit (not canceled or no-show). */
export function earliestOpenVisitDate(dates: Array<{ date: string; status?: string }>): string {
  let bestIso = "";
  let bestRaw = "";
  for (const row of dates) {
    if (NOT_A_VISIT.test((row.status ?? "").trim())) continue;
    const iso = visitDateToIso(row.date);
    if (!iso) continue;
    if (!bestIso || iso < bestIso) {
      bestIso = iso;
      bestRaw = row.date;
    }
  }
  return bestRaw;
}

/** Saved Initial Exam, or the first real visit when that box is empty. */
export function nonPiExamOrFirstVisit(
  initialExam: string,
  appointments: Array<{ date: string; status?: string }>,
): string {
  const exam = initialExam.trim();
  if (exam) return exam;
  return earliestOpenVisitDate(appointments);
}
