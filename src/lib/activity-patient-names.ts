/**
 * Activity Log viewer: turn a stored patient id into the patient's name
 * ("Last, First") at display time. The log itself keeps only the id.
 * Looks only at the office's patients already loaded in this browser.
 */

import { groupPatientCases, splitFullName } from "@/lib/patient-folders";
import { loadFolderCloud } from "@/lib/patient-folder-store";
import { patients } from "@/lib/mock-data";

/** "Alvarez, Maya" from either "Alvarez, Maya" or "Maya Alvarez". */
export function lastFirstName(fullName: string): string {
  const { firstName, lastName } = splitFullName(fullName ?? "");
  if (lastName && firstName) return `${lastName}, ${firstName}`;
  return (lastName || firstName || "").trim();
}

type CaseRow = { id: string; fullName: string; deleted?: boolean };

/**
 * Map of patient id (case id or profile folder id "pf-…") → "Last, First".
 * Folder names use the folder's saved person record when there is one.
 */
export function buildActivityPatientNames(
  rows: readonly CaseRow[] = patients,
  folderPeople: Record<string, { fullName?: string }> = safeFolderPeople(),
): Map<string, string> {
  const names = new Map<string, string>();
  for (const p of rows) {
    const name = lastFirstName(p.fullName ?? "");
    if (p.id && name) names.set(p.id, name);
  }
  try {
    const grouping = groupPatientCases(
      rows.map((p) => ({ id: p.id, fullName: p.fullName })) as Parameters<typeof groupPatientCases>[0],
    );
    for (const folder of grouping.folders) {
      const override = folderPeople[folder.id]?.fullName;
      const name = lastFirstName(override || folder.person.fullName || "");
      if (name) names.set(folder.id, name);
    }
  } catch {
    // grouping unavailable: case ids still resolve
  }
  for (const [folderId, person] of Object.entries(folderPeople)) {
    if (!names.has(folderId) && person?.fullName) names.set(folderId, lastFirstName(person.fullName));
  }
  return names;
}

function safeFolderPeople(): Record<string, { fullName?: string }> {
  try {
    return loadFolderCloud().people ?? {};
  } catch {
    return {};
  }
}

/** Name for display; the stored name if present; otherwise the id itself. */
export function activityPatientDisplay(
  entry: { patientId: string; patientName: string },
  names: Map<string, string>,
): string {
  if (entry.patientName) return entry.patientName;
  if (!entry.patientId) return "";
  return names.get(entry.patientId) ?? entry.patientId;
}
