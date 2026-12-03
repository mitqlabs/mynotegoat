/**
 * Where a patient-page file should go. Display-only routing: it does not
 * change how a file is stored once a case is chosen. One case uploads
 * straight into that case. Two or more cases asks first. Cancel uploads
 * nothing. The file then uses the same casemate.files.v1 row and
 * user-files path as an upload from that case's own page.
 */

export type PatientUploadPlan =
  | { action: "none" }
  | { action: "direct"; caseId: string }
  | { action: "ask"; preselect: string };

/** Decide whether to upload now or ask which case. `showFilter` is the Patient Files Show dropdown. */
export function planPatientPageUpload(caseIds: readonly string[], showFilter: string): PatientUploadPlan {
  if (caseIds.length === 0) return { action: "none" };
  if (caseIds.length === 1) return { action: "direct", caseId: caseIds[0]! };
  const preselect = showFilter !== "all" && caseIds.includes(showFilter) ? showFilter : "";
  return { action: "ask", preselect };
}

export function patientFilesDropHint(options: { caseCount: number; onlyLabel?: string; dragging?: boolean }): string {
  if (options.dragging) return "Drop files here to upload";
  if (options.caseCount === 0) return "This patient has no case to upload into.";
  if (options.caseCount === 1) return `Drop files to upload into ${options.onlyLabel || "this case"}.`;
  return "Drop files, then pick which case to upload into.";
}
