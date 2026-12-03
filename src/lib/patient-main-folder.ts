/**
 * Person-level Main folder for general files (ID, insurance, etc.).
 * Created only when someone first uploads or moves a file to Main.
 * Existing case files are never moved automatically.
 */
import {
  PATIENT_FOLDERS_ROOT_ID,
  type FileFolder,
  type FileManagerState,
  type FileRecord,
} from "@/lib/file-manager";
import { nameKey, dobKey } from "@/lib/patient-folders";

export const MAIN_FOLDER_ID_PREFIX = "SYSTEM-MAIN-";
export const MAIN_DEST_ID = "main";

/** Stable person key from the same name + DOB rules used to group folders. */
export function personFileKey(fullName: string, dob?: string): string {
  return `${nameKey(fullName)}::${dobKey(dob)}`;
}

/** Path-safe id derived from the exact person key, so a regroup cannot orphan it. */
export function mainFolderIdForKey(personKey: string): string {
  return `${MAIN_FOLDER_ID_PREFIX}${toBase64Url(personKey)}`;
}

function toBase64Url(value: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(value, "utf8").toString("base64url");
  }
  const bytes = new TextEncoder().encode(value);
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function isMainFolder(folder: Pick<FileFolder, "id" | "isSystemFolder" | "personKey"> | null | undefined): boolean {
  if (!folder || !folder.isSystemFolder) return false;
  if (folder.personKey) return true;
  return folder.id.startsWith(MAIN_FOLDER_ID_PREFIX);
}

export function findMainFolder(state: FileManagerState, personKey: string): FileFolder | null {
  if (!personKey) return null;
  const byKey = state.folders.find((folder) => isMainFolder(folder) && !folder.deleted && folder.personKey === personKey);
  if (byKey) return byKey;
  const id = mainFolderIdForKey(personKey);
  return state.folders.find((folder) => folder.id === id && !folder.deleted) ?? null;
}

function caseSystemFolder(state: FileManagerState, caseId: string): FileFolder | null {
  return (
    state.folders.find(
      (folder) =>
        folder.patientId === caseId &&
        folder.isSystemFolder &&
        !folder.deleted &&
        !isMainFolder(folder),
    ) ?? null
  );
}

function parentNearNewestCase(state: FileManagerState, caseIds: readonly string[]): string | null {
  for (const caseId of caseIds) {
    const folder = caseSystemFolder(state, caseId);
    if (folder?.parentId) return folder.parentId;
  }
  return state.folders.some((folder) => folder.id === PATIENT_FOLDERS_ROOT_ID) ? PATIENT_FOLDERS_ROOT_ID : null;
}

function lettersOf(value: string, count: number): string {
  return value.replace(/[^A-Za-z]/g, "").slice(0, count).toUpperCase();
}

/** MMDDYY from the date of birth; "000000" when it is missing or unreadable. */
export function personFolderCode(dob?: string): string {
  const key = dobKey(dob);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return match ? `${match[2]}${match[3]}${match[1].slice(2)}` : "000000";
}

/** "090489GEAR Gevorgyan, Aram": birthday, first 2 letters of last and first name, then the name. */
export function personFolderName(fullName: string, dob?: string): string {
  const [last = "", first = ""] = fullName.split(",").map((part) => part.trim());
  const who = last && first ? `${last}, ${first}` : fullName.trim();
  return `${personFolderCode(dob)}${lettersOf(last || who, 2)}${lettersOf(first, 2)} ${who}`.trim();
}

/** "Last, First" back out of a person folder name (also reads older "Main — Last, First" names). */
export function personNameFromFolderName(folderName: string): string {
  return folderName.replace(/^(?:\d{6}[A-Za-z]{0,4}\s+|Main\s+[\u2014\u2013-]\s+)/, "");
}

/**
 * Return the person's Main folder, creating it if it does not exist yet.
 * Does not move or rewrite any existing files.
 */
export function ensureMainFolder(
  state: FileManagerState,
  person: { fullName: string; dob?: string },
  caseIds: readonly string[] = [],
): { state: FileManagerState; folderId: string } {
  const key = personFileKey(person.fullName, person.dob);
  const existing = findMainFolder(state, key);
  if (existing) return { state, folderId: existing.id };

  const now = new Date().toISOString();
  const folder: FileFolder = {
    id: mainFolderIdForKey(key),
    name: personFolderName(person.fullName, person.dob),
    parentId: parentNearNewestCase(state, caseIds),
    isSystemFolder: true,
    personKey: key,
    createdAt: now,
    updatedAt: now,
  };
  return { state: { ...state, folders: [...state.folders, folder] }, folderId: folder.id };
}

/** Default upload destination: Main when All (or Main) is shown, otherwise the shown case. */
export function defaultUploadDest(filter: string): string {
  if (filter === "all" || filter === MAIN_DEST_ID) return MAIN_DEST_ID;
  return filter;
}

export function caseFolderId(state: FileManagerState, caseId: string): string | null {
  return caseSystemFolder(state, caseId)?.id ?? null;
}

/** Map a file's folder to a move/upload destination id (main or a case id). */
export function destIdForFile(
  state: FileManagerState,
  file: Pick<FileRecord, "folderId">,
  caseIds: readonly string[],
): string {
  const folder = state.folders.find((item) => item.id === file.folderId);
  if (folder && isMainFolder(folder)) return MAIN_DEST_ID;
  let current: FileFolder | undefined = folder;
  const byId = new Map(state.folders.map((item) => [item.id, item]));
  for (let i = 0; current && i < 50; i++) {
    if (current.patientId && caseIds.includes(current.patientId) && !isMainFolder(current)) {
      return current.patientId;
    }
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return file.folderId;
}

export type FileMoveTarget = { id: string; label: string };

export function personMoveTargets(
  cases: readonly { id: string; label: string }[],
): FileMoveTarget[] {
  return [{ id: MAIN_DEST_ID, label: "Main" }, ...cases.map((row) => ({ id: row.id, label: row.label }))];
}
