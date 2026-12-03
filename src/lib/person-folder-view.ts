/**
 * My Files display grouping: every patient gets ONE person folder named
 * "<MMDDYY><LA><FI> Last, First" (e.g. "090489GEAR Gevorgyan, Aram"). Files
 * like an ID go straight in it, and each case folder sits inside it.
 *
 * The person folder IS the Main folder from the folder page: same id
 * (SYSTEM-MAIN-<person key>), created lazily on the first upload or move.
 *
 * Display only. This returns a derived copy of the file state and never
 * writes. Files keep their folderId and storagePath; case folders keep
 * their stored parent (year / status), so new cases and status changes are
 * still filed the same way and still show up inside the person folder.
 */
import {
  PATIENT_FOLDERS_ROOT_ID,
  type FileFolder,
  type FileManagerState,
} from "@/lib/file-manager";
import {
  MAIN_FOLDER_ID_PREFIX,
  mainFolderIdForKey,
  personFileKey,
  personFolderName,
} from "@/lib/patient-main-folder";

type PersonRow = { id: string; fullName: string; dob?: string; deleted?: boolean };

export type PersonFolderInfo = { folderId: string; fullName: string; dob?: string; caseIds: string[]; name: string };

/** True for a person folder id (real or not stored yet). */
export function isPersonFolderId(folderId: string | null | undefined): boolean {
  return !!folderId && folderId.startsWith(MAIN_FOLDER_ID_PREFIX);
}

/**
 * Every person (name + DOB, the same key the Main folder uses) with their
 * case ids. A missing DOB gives the code "000000". Two different people whose
 * folder names would match get " (2)", " (3)" so the names stay distinct.
 */
export function personFolderIndex(patients: readonly PersonRow[]): Map<string, PersonFolderInfo> {
  const byFolder = new Map<string, PersonFolderInfo>();
  for (const row of patients) {
    if (row.deleted || !row.fullName?.trim()) continue;
    const folderId = mainFolderIdForKey(personFileKey(row.fullName, row.dob));
    const entry = byFolder.get(folderId);
    if (entry) entry.caseIds.push(row.id);
    else {
      byFolder.set(folderId, {
        folderId,
        fullName: row.fullName,
        dob: row.dob,
        caseIds: [row.id],
        name: personFolderName(row.fullName, row.dob),
      });
    }
  }
  const seen = new Map<string, number>();
  for (const info of [...byFolder.values()].sort((a, b) => a.folderId.localeCompare(b.folderId))) {
    const count = (seen.get(info.name) ?? 0) + 1;
    seen.set(info.name, count);
    if (count > 1) info.name = `${info.name} (${count})`;
  }
  return byFolder;
}

const YEAR_OR_STATUS = /^SYSTEM-(YEAR|STATUS)-/;

export function groupPersonFoldersForDisplay(
  state: FileManagerState,
  patients: readonly PersonRow[],
): FileManagerState {
  const people = personFolderIndex(patients);
  if (people.size === 0) return state;

  const hasRoot = state.folders.some((folder) => folder.id === PATIENT_FOLDERS_ROOT_ID);
  const parentId = hasRoot ? PATIENT_FOLDERS_ROOT_ID : null;
  const epoch = new Date(0).toISOString();

  const caseToPerson = new Map<string, string>();
  for (const info of people.values()) for (const caseId of info.caseIds) caseToPerson.set(caseId, info.folderId);

  const stored = new Map(state.folders.map((folder) => [folder.id, folder]));
  const personFolders: FileFolder[] = [];
  for (const info of people.values()) {
    const real = stored.get(info.folderId);
    personFolders.push({
      id: info.folderId,
      name: info.name,
      parentId,
      isSystemFolder: true,
      createdAt: real?.createdAt ?? epoch,
      updatedAt: real?.updatedAt ?? epoch,
      ...(real?.personKey ? { personKey: real.personKey } : {}),
    });
  }

  let folders: FileFolder[] = state.folders
    .filter((folder) => !people.has(folder.id))
    .map((folder) => {
      if (folder.deleted || !folder.isSystemFolder || !folder.id.startsWith("SYSTEM-PATIENT-")) return folder;
      const caseId = folder.patientId ?? folder.id.slice("SYSTEM-PATIENT-".length);
      const personId = caseToPerson.get(caseId);
      return personId ? { ...folder, parentId: personId } : folder;
    });
  folders = [...folders, ...personFolders];

  // Year / status folders that only held regrouped cases are now empty: hide them.
  const liveFileFolders = new Set(state.files.filter((file) => !file.deleted).map((file) => file.folderId));
  let changed = true;
  while (changed) {
    changed = false;
    const parents = new Set(folders.filter((folder) => !folder.deleted).map((folder) => folder.parentId));
    const next = folders.filter(
      (folder) =>
        folder.deleted ||
        !folder.isSystemFolder ||
        !YEAR_OR_STATUS.test(folder.id) ||
        parents.has(folder.id) ||
        liveFileFolders.has(folder.id),
    );
    if (next.length !== folders.length) {
      folders = next;
      changed = true;
    }
  }
  return { ...state, folders };
}
