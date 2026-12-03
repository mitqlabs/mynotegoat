"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PatientRecord } from "@/lib/mock-data";
import { logActivity } from "@/lib/activity-log";
import type { CaseStatusConfig } from "@/lib/case-statuses";
import {
  type FileManagerState,
  type FileRecord,
  addFolder,
  renameFolder,
  deleteFolder as deleteFolderOp,
  moveFile as moveFileOp,
  moveFolder as moveFolderOp,
  addFileRecord,
  removeFileRecord,
  renameFileRecord,
  restoreFileRecord as restoreFileOp,
  restoreFolderRecord as restoreFolderOp,
  permanentlyDeleteFileRecord,
  permanentlyDeleteFolderRecord,
  getDeletedFiles,
  getDeletedFolders,
  loadFileManagerState,
  saveFileManagerState,
  syncPatientFolders,
} from "@/lib/file-manager";
import { ensureMainFolder } from "@/lib/patient-main-folder";
import {
  uploadFileToStorage,
  deleteFilesFromStorage,
} from "@/lib/file-storage";

/**
 * Flag-gated: remove permanently-deleted files' rows from the patient_files
 * table so a hard delete doesn't resurrect on the next merge/hydrate. No-op
 * when the per-row table flag is off (default) — so normal deletes (soft
 * tombstones) are unaffected and this changes nothing until we opt in.
 */
async function purgeFileTableRows(ids: string[]) {
  if (!ids.length) return;
  try {
    const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
    if (!isCloudEntityEnabled("patientFiles")) return;
    const { deleteFilesFromTable } = await import("@/lib/files-cloud");
    await deleteFilesFromTable(ids);
  } catch (err) {
    console.error("[use-file-manager] patient_files row purge failed:", err);
  }
}

export function useFileManager(patients: PatientRecord[], caseStatuses: CaseStatusConfig[] = []) {
  const [state, setState] = useState<FileManagerState>(() => {
    const loaded = loadFileManagerState();
    return syncPatientFolders(loaded, patients, caseStatuses);
  });

  // Re-sync patient folders when patients OR case-status auto-folder
  // configuration meaningfully changes. Previously this effect's deps
  // were `[patients, caseStatuses]`, which compares array REFERENCES.
  // The default `caseStatuses = []` parameter creates a fresh array on
  // every call, so callers that omit it (e.g. PatientFilesPreviewPanel)
  // re-ran this effect on every parent re-render. With the patient
  // case file re-rendering on every SOAP keystroke, that produced
  // hundreds of saveFileManagerState() calls per second — each one
  // a Supabase workspace_kv upsert. The browser ran out of socket
  // file descriptors (ERR_INSUFFICIENT_RESOURCES) and the auth lock
  // was constantly being stolen ("Lock broken by another request
  // with the 'steal' option").
  //
  // Compute a stable content-signature instead and bail immediately
  // when nothing meaningful changed.
  const lastSyncSignatureRef = useRef<string>("");
  useEffect(() => {
    const signature = JSON.stringify({
      patientIds: patients
        .map((p) => `${p.id}|${p.deleted ? 1 : 0}|${p.caseStatus}|${p.fullName}|${p.dateOfLoss}`)
        .sort(),
      statusKeys: caseStatuses
        .map((s) => `${s.name.toLowerCase()}|${s.autoFolder ? 1 : 0}`)
        .sort(),
    });
    if (signature === lastSyncSignatureRef.current) return;
    lastSyncSignatureRef.current = signature;

    setState((current) => {
      const synced = syncPatientFolders(current, patients, caseStatuses);
      const folderChanged =
        synced.folders.length !== current.folders.length ||
        synced.folders.some((sf) => {
          const cf = current.folders.find((c) => c.id === sf.id);
          return (
            !cf ||
            cf.name !== sf.name ||
            cf.parentId !== sf.parentId ||
            cf.patientId !== sf.patientId ||
            !!cf.deleted !== !!sf.deleted
          );
        });
      const fileChanged =
        synced.files.length !== current.files.length ||
        synced.files.some((sf) => {
          const cf = current.files.find((c) => c.id === sf.id);
          return !cf || !!cf.deleted !== !!sf.deleted;
        });
      if (folderChanged || fileChanged) {
        saveFileManagerState(synced);
        return synced;
      }
      return current;
    });
  }, [patients, caseStatuses]);

  /** Activity Log entry for a file action, attributed to the folder's patient. */
  const logFile = useCallback(
    (action: string, verb: string, fileName: string, folderId: string) => {
      const folder = state.folders.find((f) => f.id === folderId);
      const patient = folder?.patientId ? patients.find((p) => p.id === folder.patientId) : undefined;
      logActivity({
        category: "files",
        action,
        summary: `${verb} "${fileName}"${folder && !patient ? ` in ${folder.name}` : ""}`,
        patientId: patient?.id,
        patientName: patient?.fullName,
        details: { folderId },
      });
    },
    [state.folders, patients],
  );
  const fileById = useCallback((fileId: string) => state.files.find((f) => f.id === fileId), [state.files]);

  const persist = useCallback((next: FileManagerState) => {
    saveFileManagerState(next);
    setState(next);
  }, []);

  // --- Folder operations ---

  const createFolder = useCallback(
    (name: string, parentId: string | null) => {
      if (!name.trim()) return;
      setState((current) => {
        const next = addFolder(current, name, parentId);
        saveFileManagerState(next);
        return next;
      });
    },
    [],
  );

  const updateFolderName = useCallback(
    (folderId: string, newName: string) => {
      if (!newName.trim()) return;
      setState((current) => {
        const next = renameFolder(current, folderId, newName);
        saveFileManagerState(next);
        return next;
      });
    },
    [],
  );

  const deleteUserFolder = useCallback(
    async (folderId: string) => {
      setState((current) => {
        const result = deleteFolderOp(current, folderId);
        // Soft-delete — no storage paths to delete
        saveFileManagerState(result.state);
        return result.state;
      });
    },
    [],
  );

  /** Create a person's folder (the Main folder) the first time a file goes into it. */
  const ensurePersonFolder = useCallback(
    (person: { fullName: string; dob?: string }, caseIds: readonly string[]) => {
      setState((current) => {
        const ensured = ensureMainFolder(current, person, caseIds);
        if (ensured.state === current) return current;
        saveFileManagerState(ensured.state);
        return ensured.state;
      });
    },
    [],
  );

  // --- File operations ---

  const uploadFile = useCallback(
    async (
      folderId: string,
      file: File,
    ): Promise<{ success: boolean; error?: string }> => {
      const { storagePath, name: savedName, error } = await uploadFileToStorage(folderId, file);
      if (error || !storagePath) {
        return { success: false, error: error ?? "Upload failed" };
      }

      setState((current) => {
        const next = addFileRecord(current, {
          folderId,
          name: savedName,
          storagePath,
          mimeType: file.type || "application/octet-stream",
          sizeBytes: file.size,
        });
        saveFileManagerState(next);
        return next;
      });
      logFile("file.uploaded", "Uploaded", savedName, folderId);

      return { success: true };
    },
    [logFile],
  );

  const renameFile = useCallback(
    (fileId: string, newName: string) => {
      const before = fileById(fileId);
      setState((current) => {
        const next = renameFileRecord(current, fileId, newName);
        saveFileManagerState(next);
        return next;
      });
      if (before && before.name !== newName) {
        logFile("file.renamed", `Renamed "${before.name}" to`, newName, before.folderId);
      }
    },
    [fileById, logFile],
  );

  /**
   * Move a single file into a different folder. Returns a result
   * the caller can inspect — if the underlying lib op rejects
   * (file not found, target folder missing), state is left
   * unchanged and the caller can surface the error to the user.
   */
  const moveFile = useCallback(
    (fileId: string, newFolderId: string): { ok: boolean; error?: string } => {
      let outcome: { ok: boolean; error?: string } = { ok: true };
      setState((current) => {
        const result = moveFileOp(current, fileId, newFolderId);
        if (!result.ok) {
          outcome = { ok: false, error: result.error };
          return current;
        }
        outcome = { ok: true };
        saveFileManagerState(result.state);
        return result.state;
      });
      return outcome;
    },
    [],
  );

  /**
   * Move a folder under a new parent (or to root when newParentId
   * is null). Validation against cycles + system folders lives in
   * the lib op.
   */
  const moveFolder = useCallback(
    (folderId: string, newParentId: string | null): { ok: boolean; error?: string } => {
      let outcome: { ok: boolean; error?: string } = { ok: true };
      setState((current) => {
        const result = moveFolderOp(current, folderId, newParentId);
        if (!result.ok) {
          outcome = { ok: false, error: result.error };
          return current;
        }
        outcome = { ok: true };
        saveFileManagerState(result.state);
        return result.state;
      });
      return outcome;
    },
    [],
  );

  const deleteFile = useCallback(
    async (fileId: string) => {
      const before = fileById(fileId);
      if (before) logFile("file.deleted", "Deleted (moved to trash)", before.name, before.folderId);
      setState((current) => {
        const result = removeFileRecord(current, fileId);
        // Soft-delete — storagePath is null, no storage deletion needed
        saveFileManagerState(result.state);
        return result.state;
      });
    },
    [fileById, logFile],
  );

  // --- Restore operations (trash) ---

  const restoreFile = useCallback(
    (fileId: string) => {
      const before = fileById(fileId);
      if (before) logFile("file.restored", "Restored", before.name, before.folderId);
      setState((current) => {
        const next = restoreFileOp(current, fileId);
        saveFileManagerState(next);
        return next;
      });
    },
    [fileById, logFile],
  );

  const restoreFolder = useCallback(
    (folderId: string) => {
      setState((current) => {
        const next = restoreFolderOp(current, folderId);
        saveFileManagerState(next);
        return next;
      });
    },
    [],
  );

  // --- Permanent-delete operations (irreversible — drops the metadata row
  //     AND removes the underlying object from Supabase Storage). Only
  //     succeeds against items already in the trash. ---

  const permanentlyDeleteFile = useCallback(
    async (fileId: string) => {
      const before = fileById(fileId);
      if (before) logFile("file.permanently_deleted", "Permanently deleted", before.name, before.folderId);
      let toCleanUp: string | null = null;
      setState((current) => {
        const result = permanentlyDeleteFileRecord(current, fileId);
        toCleanUp = result.storagePath;
        if (toCleanUp) saveFileManagerState(result.state);
        return result.state;
      });
      // Fire the storage delete after the state write so the UI updates
      // immediately. Failure here doesn't restore the metadata row — the
      // file is gone from the user's view either way; the worst case is a
      // dangling blob in the bucket which can be reaped server-side.
      if (toCleanUp) {
        void purgeFileTableRows([fileId]);
        await deleteFilesFromStorage([toCleanUp]);
      }
    },
    [fileById, logFile],
  );

  const permanentlyDeleteFolder = useCallback(
    async (folderId: string) => {
      let toCleanUp: string[] = [];
      let removedFileIds: string[] = [];
      setState((current) => {
        const result = permanentlyDeleteFolderRecord(current, folderId);
        toCleanUp = result.storagePaths;
        removedFileIds = current.files
          .filter((f) => !result.state.files.some((g) => g.id === f.id))
          .map((f) => f.id);
        // Always save — the helper returns the original state if it
        // refused (e.g. system folder), so no harm.
        saveFileManagerState(result.state);
        return result.state;
      });
      if (removedFileIds.length > 0) {
        void purgeFileTableRows(removedFileIds);
      }
      if (toCleanUp.length > 0) {
        await deleteFilesFromStorage(toCleanUp);
      }
    },
    [],
  );

  // --- Trash queries ---

  const deletedFiles = getDeletedFiles(state);
  const deletedFolders = getDeletedFolders(state);

  return {
    state,
    createFolder,
    updateFolderName,
    deleteUserFolder,
    uploadFile,
    ensurePersonFolder,
    renameFile,
    deleteFile,
    moveFile,
    moveFolder,
    restoreFile,
    restoreFolder,
    permanentlyDeleteFile,
    permanentlyDeleteFolder,
    deletedFiles,
    deletedFolders,
  };
}
