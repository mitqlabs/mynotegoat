"use client";

import { useState } from "react";
import { appConfirm } from "@/components/app-dialog";
import { PatientCasePicker, type CasePickerCase } from "@/components/patient-case-picker";
import { logActivity } from "@/lib/activity-log";
import { displayFileName } from "@/lib/file-display-name";
import {
  addFileRecord,
  loadFileManagerState,
  saveFileManagerState,
  type FileManagerState,
  type FileRecord,
} from "@/lib/file-manager";
import { patientIdForFolder } from "@/lib/file-naming";
import { copyFileInStorage } from "@/lib/file-storage";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { getPatientById, patients as allPatients, type PatientRecord } from "@/lib/mock-data";
import { formatDobDisplay, groupPatientCases } from "@/lib/patient-folders";
import {
  alreadyCopied,
  caseSystemFolder,
  copiedFileName,
  copyToCaseLabel,
  newCaseSystemFolder,
} from "@/lib/patient-file-copy";

/** The other cases of the same person as this file's case. */
export function otherCasesForFile(file: FileRecord): { sourceCaseId: string | null; cases: CasePickerCase[] } {
  const sourceCaseId = patientIdForFolder(loadFileManagerState().folders, file.folderId);
  if (!sourceCaseId) return { sourceCaseId: null, cases: [] };
  const live = allPatients.filter((row) => !row.deleted);
  const grouping = groupPatientCases(
    live.map((row) => ({ id: row.id, fullName: row.fullName, dob: row.dob, phone: row.phone, address: row.address })),
  );
  const folder = grouping.folders.find((item) => item.caseIds.includes(sourceCaseId));
  const ids = folder ? folder.caseIds : [sourceCaseId];
  const siblings = ids
    .map((id) => live.find((row) => row.id === id) ?? getPatientById(id))
    .filter((row): row is PatientRecord => Boolean(row));
  const cases = siblings
    .filter((row) => row.id !== sourceCaseId)
    .map((row) => ({
      id: row.id,
      label: copyToCaseLabel(row, siblings, caseNumberOf(row)),
      kind: row.isCashPatient === true ? ("cash" as const) : ("pi" as const),
      date: formatDobDisplay(row.dateOfLoss) || row.dateOfLoss || "",
      firm: row.attorney || "",
    }));
  return { sourceCaseId, cases };
}

/**
 * Copy To: puts a copy of a Patient Files file into another case of the same
 * patient. The original stays where it is. The copy gets its own stored file.
 */
export function PatientFileCopyToDialog({
  file,
  onClose,
  onCopied,
}: {
  file: FileRecord;
  onClose: () => void;
  onCopied?: (state: FileManagerState) => void;
}) {
  const [{ sourceCaseId, cases }] = useState(() => otherCasesForFile(file));
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const copy = async (destinationCaseId: string) => {
    if (!destinationCaseId || busy) return;
    setBusy(true);
    setError("");
    try {
      const source = sourceCaseId ? getPatientById(sourceCaseId) : null;
      const destination = getPatientById(destinationCaseId);
      if (!destination) throw new Error("That case was not found.");

      let state = loadFileManagerState();
      let folder = caseSystemFolder(state, destinationCaseId);
      if (!folder) {
        folder = newCaseSystemFolder(state, destination, caseNumberOf(destination));
        saveFileManagerState({ ...state, folders: [...state.folders, folder] });
        state = loadFileManagerState();
      }
      const name = copiedFileName(
        file.name,
        source ? { caseNumber: caseNumberOf(source), fullName: source.fullName } : null,
        { caseNumber: caseNumberOf(destination), fullName: destination.fullName },
      );
      const destLabel = cases.find((row) => row.id === destinationCaseId)?.label ?? "that case";
      if (
        alreadyCopied(state, folder.id, name) &&
        !(await appConfirm(`"${displayFileName(name)}" is already in ${destLabel}. Copy it again?`))
      ) {
        return;
      }

      const { storagePath, error: copyError } = await copyFileInStorage(file.storagePath, folder.id, name);
      if (copyError || !storagePath) throw new Error("Could not copy the file. Please try again.");

      const next = addFileRecord(loadFileManagerState(), {
        folderId: folder.id,
        name,
        storagePath,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      });
      saveFileManagerState(next);
      onCopied?.(next);
      logActivity({
        category: "files",
        action: "file.copied",
        summary: `Copied "${displayFileName(file.name)}" to ${destLabel}`,
        patientId: destination.id,
        patientName: destination.fullName,
        details: { fromCaseId: sourceCaseId ?? "", toCaseId: destination.id, fromFileId: file.id },
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not copy the file. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (cases.length === 0) {
    return (
      <div className="modal-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/50 px-4 py-8">
        <div aria-modal="true" className="panel-card w-full max-w-md p-4" role="dialog">
          <h3 className="font-semibold text-[var(--text-main)]">Copy To</h3>
          <p className="mt-2 text-sm text-[var(--text-main)]">This patient has no other case.</p>
          <div className="mt-4 flex justify-end">
            <button className="btn btn-secondary btn-sm" onClick={onClose} type="button">
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PatientCasePicker
      busy={busy}
      cases={cases}
      confirmLabel={busy ? "Copying..." : "Copy To"}
      error={error}
      labels={Object.fromEntries(cases.map((row) => [row.id, row.label]))}
      onCancel={onClose}
      onConfirm={(id) => void copy(id)}
      onPick={setPicked}
      testIdPrefix="patient-copy-to-case"
      title={`Copy "${displayFileName(file.name)}" To`}
      value={picked}
    />
  );
}
