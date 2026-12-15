/**
 * Pure file-index helpers (no browser): new file ids, adding a file record,
 * and which folder holds a patient's files. Shared by the Files page / case
 * page (src/lib/file-manager.ts re-exports these) and the G.O.A.T.+ MRI
 * referral, so a file saved by either lands in the same place the same way.
 */
import type { FileFolder, FileManagerState, FileRecord } from "@/lib/file-manager";

export function createFileId() {
  return `FILE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function addFileRecord(
  state: FileManagerState,
  record: Omit<FileRecord, "id" | "createdAt" | "updatedAt">,
  id: string = createFileId(),
  now: string = new Date().toISOString(),
): FileManagerState {
  const file: FileRecord = {
    ...record,
    id,
    createdAt: now,
    updatedAt: now,
  };
  return { ...state, files: [...state.files, file] };
}

/** The patient's own (system) folder, or the id it gets when the Files page creates it. */
export function patientFolderIdFor(folders: ReadonlyArray<Pick<FileFolder, "id" | "patientId" | "isSystemFolder" | "deleted">>, patientId: string): string {
  const folder = folders.find((f) => f.patientId === patientId && f.isSystemFolder && !f.deleted);
  return folder?.id ?? `SYSTEM-PATIENT-${patientId}`;
}

/** Storage object name for an upload: "<login>/<folder>/<timestamp>-<safe name>" (same as the upload button). */
export function uploadStoragePath(userId: string, folderId: string, fileName: string, nowMs: number): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${userId}/${folderId}/${nowMs}-${safeName}`;
}
