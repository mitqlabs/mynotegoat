import {
  PATIENT_FOLDERS_ROOT_ID,
  type FileFolder,
  type FileManagerState,
  type FileRecord,
} from "@/lib/file-manager";
import { splitCaseNumberPrefix, withCaseNumberPrefix } from "@/lib/file-naming";

type CaseLike = {
  id: string;
  fullName: string;
  isCashPatient?: boolean;
};

/** Label shown for a case in the Copy To list, same style as the patient page Show list. */
export function copyToCaseLabel(target: CaseLike, siblings: readonly CaseLike[], caseNumber: string): string {
  if (target.isCashPatient === true) {
    const cash = siblings.filter((row) => row.isCashPatient === true);
    return cash.length > 1 ? `Cash ${cash.findIndex((row) => row.id === target.id) + 1}` : "Cash";
  }
  return caseNumber || target.id;
}

/**
 * Name for the copy in the destination case: the source case's locked
 * "<CASE#> <Last>, <First> - " prefix is swapped for the destination case's,
 * so the copy is named like a file uploaded to that case. Extension kept.
 */
export function copiedFileName(
  name: string,
  source: { caseNumber: string; fullName: string } | null,
  destination: { caseNumber: string; fullName: string } | null,
): string {
  let label = name;
  if (source) {
    const split = splitCaseNumberPrefix(name, source.caseNumber, source.fullName);
    if (split) label = split.label;
  }
  if (!destination) return label;
  return withCaseNumberPrefix(label, destination.caseNumber, destination.fullName);
}

/** The case's own (system) file folder, if it exists. */
export function caseSystemFolder(state: FileManagerState, caseId: string): FileFolder | null {
  return state.folders.find((folder) => folder.patientId === caseId && folder.isSystemFolder && !folder.deleted) ?? null;
}

/** Same folder the patient page creates on first upload to a case. */
export function newCaseSystemFolder(
  state: FileManagerState,
  patient: { id: string; fullName: string },
  caseNumber: string,
): FileFolder {
  const [lastName = "", firstName = ""] = patient.fullName.split(",").map((part) => part.trim());
  const now = new Date().toISOString();
  return {
    id: `SYSTEM-PATIENT-${patient.id}`,
    name: `${caseNumber} ${lastName}, ${firstName}`.trim(),
    parentId: state.folders.some((item) => item.id === PATIENT_FOLDERS_ROOT_ID) ? PATIENT_FOLDERS_ROOT_ID : null,
    isSystemFolder: true,
    patientId: patient.id,
    createdAt: now,
    updatedAt: now,
  };
}


export function alreadyCopied(state: FileManagerState, folderId: string, name: string): FileRecord | null {
  return (
    state.files.find(
      (file) => file.folderId === folderId && !file.deleted && file.name.toLowerCase() === name.toLowerCase(),
    ) ?? null
  );
}
