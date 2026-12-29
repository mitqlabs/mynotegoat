/**
 * One Case Review patient set for G.O.A.T. views and G.O.A.T.+ tools.
 *
 * Office Case Flow rules (settings, overrides, cleared tasks, schedule,
 * Initial Exam) stay in buildFollowUpItems / caseFlowOptions. This file only
 * decides WHO is in the set: not cash, not deleted, not still in New Patient
 * Intake, and not a Case Closed status. No calendar-year filter.
 *
 * The Patient List → Case Flow screen is unchanged and does not use this.
 */
import { caseFlowOptions } from "@/lib/case-flow-options";
import type { DashboardWorkspaceSettings } from "@/lib/dashboard-workspace-settings";
import { buildFollowUpItems, type FollowUpItem } from "@/lib/follow-up-queue";
import { buildInitialExamIndex, patientInitialExamIso, type InitialExamIndex } from "@/lib/initial-exam-date";
import type { PatientRecord } from "@/lib/mock-data";
import { isInNewPatientIntake, type NewPatientIntakeVisit } from "@/lib/patient-list-intake";
import type { PatientFollowUpOverrideMap } from "@/lib/patient-follow-up-overrides";

export type CaseReviewAppointment = NewPatientIntakeVisit & {
  appointmentType?: string;
  status?: string;
  date?: string;
};

export type CaseReviewPatient = {
  id: string;
  fullName?: string;
  attorney?: string;
  caseStatus?: string;
  isCashPatient?: boolean;
  deleted?: boolean;
  matrix?: { initialExam?: string } | null;
};

const normStatus = (status: string) => (status || "Active").trim().toLowerCase();

export function isClosedCaseStatus(status: string, closedStatuses: readonly string[]): boolean {
  const key = normStatus(status);
  return closedStatuses.some((s) => s.trim().toLowerCase() === key);
}

/** True when this chart belongs on office-wide Case Review lists. */
export function isOfficeCaseReviewPatient(
  patient: CaseReviewPatient,
  opts: {
    appointments: readonly CaseReviewAppointment[];
    todayIso: string;
    closedStatuses: readonly string[];
  },
): boolean {
  if (patient.deleted || patient.isCashPatient) return false;
  if (isClosedCaseStatus(patient.caseStatus ?? "Active", opts.closedStatuses)) return false;
  const visits = [...opts.appointments];
  return !isInNewPatientIntake(
    {
      id: patient.id,
      fullName: patient.fullName,
      attorney: patient.attorney,
      isCashPatient: Boolean(patient.isCashPatient),
      matrix: patient.matrix ?? undefined,
    },
    visits,
    opts.todayIso,
  );
}

export function officeCaseReviewPatients<T extends CaseReviewPatient>(
  patients: readonly T[],
  opts: {
    appointments: readonly CaseReviewAppointment[];
    todayIso: string;
    closedStatuses: readonly string[];
  },
): T[] {
  return patients.filter((p) => isOfficeCaseReviewPatient(p, opts));
}

function visitIdsAndExamIndex(
  patients: readonly PatientRecord[],
  appointments: readonly CaseReviewAppointment[],
): { patientIdsWithVisit: Set<string>; index: InitialExamIndex } {
  const patientIdsWithVisit = new Set<string>();
  const names = new Set<string>();
  const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");
  for (const a of appointments) {
    if (a.status === "Canceled" || a.status === "No Show") continue;
    if (a.patientId) patientIdsWithVisit.add(a.patientId);
    else if (a.patientName) names.add(norm(a.patientName));
  }
  for (const p of patients) if (names.has(norm(p.fullName))) patientIdsWithVisit.add(p.id);
  const index = buildInitialExamIndex(
    appointments.map((a) => ({
      patientId: a.patientId ?? "",
      patientName: a.patientName ?? "",
      appointmentType: a.appointmentType ?? "",
      status: a.status ?? "",
      date: a.date ?? "",
    })),
  );
  return { patientIdsWithVisit, index };
}

/** Case Flow rows for the shared Case Review patient set. */
export function buildOfficeCaseReviewItems(input: {
  patients: readonly PatientRecord[];
  appointments: readonly CaseReviewAppointment[];
  todayIso: string;
  followUp: DashboardWorkspaceSettings["patientFollowUp"];
  closedStatuses: readonly string[];
  overrides: PatientFollowUpOverrideMap;
  clearedIds: Set<string>;
}): FollowUpItem[] {
  const open = officeCaseReviewPatients(input.patients, input);
  const { patientIdsWithVisit, index } = visitIdsAndExamIndex(input.patients, input.appointments);
  return buildFollowUpItems(open as PatientRecord[], {
    ...caseFlowOptions(input.followUp, [...input.closedStatuses], input.overrides),
    patientIdsWithVisit,
    effectiveInitialExam: (p) => ((p.matrix?.initialExam ?? "").trim() ? p.matrix?.initialExam ?? "" : patientInitialExamIso(p, index)),
    clearedIds: input.clearedIds,
  });
}

export function uniquePatientCount(items: ReadonlyArray<{ patientId: string }>): number {
  return new Set(items.map((i) => i.patientId)).size;
}

export function uniquePatientCountsByCategory(items: ReadonlyArray<{ patientId: string; category: string }>): Record<string, number> {
  const sets = new Map<string, Set<string>>();
  for (const item of items) {
    const set = sets.get(item.category) ?? new Set<string>();
    set.add(item.patientId);
    sets.set(item.category, set);
  }
  return Object.fromEntries([...sets.entries()].map(([category, ids]) => [category, ids.size]));
}
