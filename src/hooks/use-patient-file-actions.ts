"use client";

import { useCallback, useState } from "react";
import { appConfirm } from "@/components/app-dialog";
import { loadEmailSettings, renderEmailTemplate } from "@/lib/email-settings";
import {
  loadFileManagerState,
  renameFileRecord,
  removeFileRecord,
  saveFileManagerState,
  type FileManagerState,
  type FileRecord,
} from "@/lib/file-manager";
import { joinCaseNumberPrefix, patientIdForFolder, splitCaseNumberPrefix } from "@/lib/file-naming";
import { logPatientFileAccess } from "@/lib/activity-log";
import { caseNamePrefixFor, deleteFileFromStorage, downloadFile, getSignedUrl } from "@/lib/file-storage";
import { displayFileName, downloadFileName, withRealFileExtension } from "@/lib/file-display-name";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { getPatientById, type PatientRecord } from "@/lib/mock-data";
import { loadOfficeSettings } from "@/lib/office-settings";


function toUsDate(value: string) {
  const trimmed = (value || "").trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${month}/${day}/${year}`;
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
  return trimmed;
}

function patientForFile(file: FileRecord, fallback?: PatientRecord | null): PatientRecord | null {
  try {
    const patientId = patientIdForFolder(loadFileManagerState().folders, file.folderId);
    const fromFolder = patientId ? getPatientById(patientId) : null;
    return fromFolder ?? fallback ?? null;
  } catch {
    return fallback ?? null;
  }
}

/**
 * Rename, email (compose only), share, delete, and preview for a Patient
 * Files row. Both the case-page table and the folder-page list use this
 * so the buttons do the same thing in both places.
 */
export function usePatientFileActions(options?: {
  patient?: PatientRecord | null;
  onStateChange?: (state: FileManagerState) => void;
}) {
  const fallbackPatient = options?.patient ?? null;
  const onStateChange = options?.onStateChange;

  const commit = useCallback(
    (produce: (current: FileManagerState) => FileManagerState) => {
      const next = produce(loadFileManagerState());
      saveFileManagerState(next);
      onStateChange?.(next);
    },
    [onStateChange],
  );

  const handlePatientFileDelete = useCallback(
    async (file: FileRecord) => {
      if (
        !(await appConfirm(
          `Permanently delete "${displayFileName(file.name)}"?\n\nThis file will be removed from the cloud forever and cannot be recovered.`,
        ))
      ) {
        return;
      }
      commit((current) => removeFileRecord(current, file.id).state);
      await deleteFileFromStorage(file.storagePath);
    },
    [commit],
  );

  const handlePatientFilePreview = useCallback(async (file: FileRecord) => {
    logPatientFileAccess("file.viewed", file);
    const { url, error } = await getSignedUrl(file.storagePath);
    if (!error && url) window.open(url, "_blank");
  }, []);

  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamePrefix, setRenamePrefix] = useState<string | null>(null);

  const startRenameFile = useCallback(
    (file: FileRecord) => {
      setRenamingFileId(file.id);
      const patient = patientForFile(file, fallbackPatient);
      const [lastName = "", firstName = ""] = (patient?.fullName ?? "").split(",").map((part) => part.trim());
      const split =
        caseNamePrefixFor(file.folderId, file.name) ??
        (patient ? splitCaseNumberPrefix(file.name, caseNumberOf(patient), `${lastName}, ${firstName}`) : null);
      setRenamePrefix(split ? split.prefix : null);
      setRenameDraft(displayFileName(split ? split.label : file.name));
    },
    [fallbackPatient],
  );

  const commitRenameFile = useCallback(() => {
    const original = loadFileManagerState().files.find((f) => f.id === renamingFileId);
    const edited = original
      ? withRealFileExtension(renameDraft, original.name, original.storagePath)
      : renameDraft.trim();
    const trimmed = renamePrefix ? joinCaseNumberPrefix(renamePrefix, edited) : edited;
    if (!renamingFileId || !trimmed) {
      setRenamingFileId(null);
      return;
    }
    commit((current) => renameFileRecord(current, renamingFileId, trimmed));
    setRenamingFileId(null);
  }, [commit, renameDraft, renamePrefix, renamingFileId]);

  const [emailingFileId, setEmailingFileId] = useState<string | null>(null);
  const [emailToast, setEmailToast] = useState("");

  const handleEmailPatientFile = useCallback(
    async (file: FileRecord) => {
      setEmailingFileId(file.id);
      try {
        const patient = patientForFile(file, fallbackPatient);
        const settings = loadEmailSettings();
        const today = new Date().toLocaleDateString("en-US", {
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
        });
        const [ptLastName = "", ptFirstName = ""] = (patient?.fullName ?? "").split(",").map((part) => part.trim());
        const ctx: Record<string, string> = {
          FILE_NAME: file.name,
          TODAY: today,
          OFFICE_NAME: loadOfficeSettings().officeName || "",
          FIRST_NAME: ptFirstName,
          LAST_NAME: ptLastName,
          FULL_NAME: `${ptFirstName} ${ptLastName}`.trim(),
          DOB: toUsDate(patient?.dob ?? ""),
          INJURY_DATE: toUsDate(patient?.dateOfLoss ?? ""),
        };
        const subject = encodeURIComponent(renderEmailTemplate(settings.subjectTemplate, ctx));
        const body = encodeURIComponent(renderEmailTemplate(settings.bodyTemplate, ctx));

        logPatientFileAccess("file.downloaded", file);
        await downloadFile(file.storagePath, file.name);

        setEmailToast(`"${displayFileName(file.name)}" downloaded — check your Downloads folder to attach it.`);
        setTimeout(() => setEmailToast(""), 6000);

        // Compose only — open the user's mail app. Never send on its own.
        setTimeout(() => {
          window.location.href = `mailto:?subject=${subject}&body=${body}`;
        }, 600);
      } finally {
        setTimeout(() => setEmailingFileId(null), 1500);
      }
    },
    [fallbackPatient],
  );

  const [copyToFile, setCopyToFile] = useState<FileRecord | null>(null);

  const canShare = typeof navigator !== "undefined" && !!navigator.share;
  const [sharingFileId, setSharingFileId] = useState<string | null>(null);

  const handleSharePatientFile = useCallback(async (file: FileRecord) => {
    setSharingFileId(file.id);
    try {
      const { url, error } = await getSignedUrl(file.storagePath);
      if (error || !url) return;
      logPatientFileAccess("file.downloaded", file);
      const response = await fetch(url);
      const blob = await response.blob();
      const shareFile = new File([blob], downloadFileName(file.name, file.storagePath), { type: file.mimeType });
      const shareData: ShareData = { title: file.name, files: [shareFile] };
      if (navigator.canShare && navigator.canShare(shareData)) {
        await navigator.share(shareData);
      } else {
        await navigator.share({ title: file.name, text: `File: ${file.name}`, url });
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
    } finally {
      setSharingFileId(null);
    }
  }, []);

  return {
    renamingFileId,
    renameDraft,
    setRenameDraft,
    renamePrefix,
    startRenameFile,
    commitRenameFile,
    cancelRenameFile: () => setRenamingFileId(null),
    emailingFileId,
    emailToast,
    handleEmailPatientFile,
    canShare,
    sharingFileId,
    handleSharePatientFile,
    handlePatientFileDelete,
    handlePatientFilePreview,
    copyToFile,
    startCopyToFile: (file: FileRecord) => setCopyToFile(file),
    closeCopyToFile: () => setCopyToFile(null),
    downloadPatientFile: (file: FileRecord) => {
      logPatientFileAccess("file.downloaded", file);
      void downloadFile(file.storagePath, file.name);
    },
  };
}
