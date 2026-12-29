/**
 * Shared loading for the case tools: patients (folder names applied), the
 * schedule, Case Flow rows built with the SAME rules as Patient List → Case
 * Flow, to-dos, and billing visibility. Read-only.
 */
import { buildFollowUpItems, type FollowUpItem } from "@/lib/follow-up-queue";
import { caseFlowOptions } from "@/lib/case-flow-options";
import { officeCaseReviewPatients } from "@/lib/case-review-set";
import { normalizeDashboardWorkspaceSettings } from "@/lib/dashboard-workspace-settings";
import { buildInitialExamIndex, patientInitialExamIso, type InitialExamIndex } from "@/lib/initial-exam-date";
import { buildNewPatientIntakeIndex, isInNewPatientIntake, type NewPatientIntakeIndex } from "@/lib/patient-list-intake";
import { loadKv, loadPatientData, type PatientData } from "@/lib/mcp/data";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { KEYS, normalizeClearedIds, normalizeOverrides, normalizeTasks, toPatientRecord, type TaskLite } from "@/lib/mcp/records";

/** Billing figures: Billing page access AND the Additional Details + Billing Figures panels not hidden (same as the patient page). */
export function canSeeMoney(caller: McpCaller): boolean {
  return caller.access.canView("billing") && !caller.access.sectionHidden("additionalDetails") && !caller.access.sectionHidden("billingFigures");
}

export const MONEY_HIDDEN = "Billing figures are hidden for your NoteGoat role, so G.O.A.T. can't share amounts.";

export function isClosed(caller: McpCaller, status: string): boolean {
  const s = (status || "Active").trim().toLowerCase();
  return caller.closedStatuses.some((c) => c.trim().toLowerCase() === s);
}

/** Who is still in New Patient Intake: the schedule index plus "today" in the office time zone (YYYY-MM-DD). */
export interface IntakeContext {
  index: NewPatientIntakeIndex;
  todayIso: string;
}

export function intakeIndexOf(appts: AppointmentRowLite[], todayIso: string): IntakeContext {
  return {
    index: buildNewPatientIntakeIndex(
      appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type || "", status: a.status, date: a.date, startTime: a.start_time || "" })),
    ),
    todayIso,
  };
}

export function inIntake(p: PatientRowLite, ctx: IntakeContext): boolean {
  return isInNewPatientIntake({ id: p.id, fullName: p.full_name, attorney: p.attorney, isCashPatient: p.is_cash_patient === true, matrix: p.matrix ?? undefined }, ctx.index, ctx.todayIso);
}

/** Open PI case: not cash, not a closed status, not still in New Patient Intake. */
export function isOpenCase(caller: McpCaller, p: PatientRowLite, ctx: IntakeContext): boolean {
  return !p.is_cash_patient && !isClosed(caller, p.case_status) && !inIntake(p, ctx);
}

export interface CaseWorld {
  data: PatientData;
  patients: PatientRowLite[];
  appts: AppointmentRowLite[] | null;
  kv: Map<string, unknown>;
}

/** null = couldn't read the patient list or office records. */
export async function loadCaseWorld(caller: McpCaller, opts: { appointments: boolean; patientIds?: string[]; includeUnlinked?: boolean; patientData?: PatientData }): Promise<CaseWorld | null> {
  const wantAppts = opts.appointments && caller.access.canView("appointments");
  const [data, kv, apptRes] = await Promise.all([
    opts.patientData ? Promise.resolve(opts.patientData) : loadPatientData(caller),
    loadKv(caller, [KEYS.tasks, KEYS.cleared, KEYS.overrides, KEYS.dashboard, KEYS.caseNotes, KEYS.legacyCaseNotes, KEYS.billing]),
    wantAppts ? caller.reader.appointments(caller.workspaceId, opts.patientIds ? { patientIds: opts.patientIds, includeUnlinked: opts.includeUnlinked } : {}) : Promise.resolve(null),
  ]);
  if (!data || !kv) return null;
  const appts: AppointmentRowLite[] | null = apptRes ? (apptRes.ok ? apptRes.data : null) : null;
  return { data, patients: data.patients, appts, kv };
}

/**
 * Office-wide Case Review rows: same Case Flow rules as the screen, limited to
 * the shared patient set (intake and Case Closed statuses left out). One
 * patient's snapshot still uses caseFlowItems so a lookup of that chart is
 * unchanged.
 */
export function officeCaseReviewItems(caller: McpCaller, world: CaseWorld, patients: PatientRowLite[], todayIso: string): FollowUpItem[] {
  const appts = (world.appts ?? []).map((a) => ({
    patientId: a.patient_id,
    patientName: a.patient_name,
    appointmentType: a.appointment_type || "",
    status: a.status,
    date: a.date,
    startTime: a.start_time || "",
  }));
  const open = officeCaseReviewPatients(
    patients.map((p) => ({
      id: p.id,
      fullName: p.full_name,
      attorney: p.attorney,
      caseStatus: p.case_status || "Active",
      isCashPatient: p.is_cash_patient === true,
      matrix: p.matrix ?? undefined,
    })),
    { appointments: appts, todayIso, closedStatuses: caller.closedStatuses },
  );
  const ids = new Set(open.map((p) => p.id));
  return caseFlowItems(caller, world, patients.filter((p) => ids.has(p.id)));
}

/** Case Flow rows, cleared ones left out, same options as the Case Flow screen. */
export function caseFlowItems(caller: McpCaller, world: CaseWorld, patients: PatientRowLite[]): FollowUpItem[] {
  const fu = normalizeDashboardWorkspaceSettings(world.kv.get(KEYS.dashboard)).patientFollowUp;
  const overrides = normalizeOverrides(world.kv.get(KEYS.overrides));
  const clearedIds = normalizeClearedIds(world.kv.get(KEYS.cleared));
  const appts = world.appts;
  let patientIdsWithVisit: Set<string> | undefined;
  let index: InitialExamIndex | null = null;
  if (appts) {
    patientIdsWithVisit = new Set();
    const names = new Set<string>();
    const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");
    for (const a of appts) {
      if (a.status === "Canceled" || a.status === "No Show") continue;
      if (a.patient_id) patientIdsWithVisit.add(a.patient_id);
      else if (a.patient_name) names.add(norm(a.patient_name));
    }
    for (const p of world.patients) if (names.has(norm(p.full_name))) patientIdsWithVisit.add(p.id);
    index = buildInitialExamIndex(appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type || "", status: a.status, date: a.date })));
  }
  const records = patients.filter((p) => !p.is_cash_patient).map(toPatientRecord);
  return buildFollowUpItems(records, {
    ...caseFlowOptions(fu, caller.closedStatuses, overrides),
    patientIdsWithVisit,
    effectiveInitialExam: index ? (p) => ((p.matrix?.initialExam ?? "").trim() ? p.matrix?.initialExam ?? "" : patientInitialExamIso(p, index!)) : undefined,
    clearedIds,
  });
}

export function caseFlowLine(i: FollowUpItem) {
  return {
    patient_id: i.patientId,
    category: i.category,
    stage: i.stage,
    since: i.anchorDate,
    days: i.daysFromAnchor,
    note: i.note,
  };
}

/** Open to-dos (not done, not cleared). Folder to-dos count for every case in the folder. */
export function openTasks(world: CaseWorld): TaskLite[] {
  const cleared = normalizeClearedIds(world.kv.get(KEYS.cleared));
  const tasks = normalizeTasks(world.kv.get(KEYS.tasks)).filter((t) => !cleared.has(`task:${t.id}`));
  const folderTasks: TaskLite[] = world.data.folders.todos
    .filter((t) => !t.deleted)
    .map((t) => {
      const caseId = [...world.data.folderOf.entries()].find(([, f]) => f === t.folderId)?.[0] ?? "";
      const p = world.patients.find((x) => x.id === caseId);
      return { id: t.id, title: t.title, priority: "Medium", done: t.done, dueDate: t.dueDate.slice(0, 10), patientId: caseId, patientName: p?.full_name ?? "", assignee: "" };
    });
  return [...tasks, ...folderTasks];
}

export function sameFolder(world: CaseWorld, a: string, b: string): boolean {
  if (a === b) return true;
  const fa = world.data.folderOf.get(a);
  return Boolean(fa && fa === world.data.folderOf.get(b));
}
