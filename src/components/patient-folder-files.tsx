"use client";

import { displayFileName } from "@/lib/file-display-name";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { onLocalChange } from "@/lib/local-sync";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { getPatientById } from "@/lib/mock-data";
import {
  PATIENT_FOLDERS_ROOT_ID,
  addFileRecord,
  getFilesInFolder,
  getFoldersInParent,
  loadFileManagerState,
  saveFileManagerState,
  type FileFolder,
  type FileManagerState,
  type FileRecord,
} from "@/lib/file-manager";
import { formatFileSize, uploadFileToStorage } from "@/lib/file-storage";
import { fileShowChoices } from "@/lib/patient-folders";
import { planPatientPageUpload, patientFilesDropHint } from "@/lib/patient-page-upload";
import { PatientFileActionButtons, PatientFileRenameEditor } from "@/components/patient-file-action-buttons";
import { usePatientFileActions } from "@/hooks/use-patient-file-actions";

const DocumentScannerModal = dynamic(
  () => import("@/components/document-scanner-modal").then((mod) => ({ default: mod.DocumentScannerModal })),
  { ssr: false },
);

type CaseGroup = {
  id: string;
  label: string;
  kind?: "pi" | "cash";
  /** ISO day, used only to keep a vanished Show filter from sticking. */
  sortAt?: string;
  /** Date of injury, shown in the upload picker. */
  date?: string;
  /** Attorney / firm, shown in the upload picker. */
  firm?: string;
};

type PendingUpload =
  | { kind: "pick" }
  | { kind: "scan" }
  | { kind: "files"; files: File[] };

function latestCaseId(cases: CaseGroup[]): string {
  const ranked = [...cases].sort((a, b) => (b.sortAt || "").localeCompare(a.sortAt || "") || b.id.localeCompare(a.id));
  return ranked[0]?.id ?? "";
}

const FILES_KEY = "casemate.files.v1";
const FILE_ACCEPT = "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt";

function systemFolder(state: FileManagerState, caseId: string): FileFolder | null {
  return (
    state.folders.find((folder) => folder.patientId === caseId && folder.isSystemFolder && !folder.deleted) ?? null
  );
}

function folderTitle(state: FileManagerState, folderId: string, rootId: string): string {
  const names: string[] = [];
  let current: string | null = folderId;
  while (current && current !== rootId) {
    const folder = state.folders.find((item) => item.id === current);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parentId;
  }
  return names.join(" / ");
}

function childFolders(state: FileManagerState, parentId: string): { id: string; name: string; files: FileRecord[] }[] {
  const out: { id: string; name: string; files: FileRecord[] }[] = [];
  const walk = (id: string) => {
    for (const child of getFoldersInParent(state, id)) {
      out.push({ id: child.id, name: folderTitle(state, child.id, parentId), files: getFilesInFolder(state, child.id) });
      walk(child.id);
    }
  };
  walk(parentId);
  return out;
}

/**
 * Case-page Patient Files for every case on this person. Uploads use the same
 * storage path as uploading on that case. Rename, email, share, and delete
 * use the same actions as the Patient Files table on the case page.
 */
export function PatientFolderFiles({ cases, className = "" }: { cases: CaseGroup[]; className?: string }) {
  const [state, setState] = useState<FileManagerState>({ folders: [], files: [] });
  const [filter, setFilter] = useState("all");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<PendingUpload | null>(null);
  const [pickedCaseId, setPickedCaseId] = useState("");
  const [uploadCaseId, setUploadCaseId] = useState("");
  const fileActions = usePatientFileActions({ onStateChange: setState });

  useEffect(() => {
    const reload = () => setState(loadFileManagerState());
    reload();
    return onLocalChange(FILES_KEY, reload);
  }, []);

  useEffect(() => {
    if (filter !== "all" && !cases.some((item) => item.id === filter)) setFilter(latestCaseId(cases));
  }, [cases, filter]);
  const showOptions = fileShowChoices(cases);
  const caseIds = cases.map((row) => row.id);
  const plan = planPatientPageUpload(caseIds, filter);
  const onlyLabel = cases.length === 1 ? (showOptions.find((item) => item.id === cases[0].id)?.label || cases[0].label) : "";
  const canUpload = plan.action !== "none";

  const groups = useMemo(() => {
    const labels = new Map(fileShowChoices(cases).map((item) => [item.id, item.label]));
    return cases.map((item) => {
      const root = systemFolder(state, item.id);
      return {
        ...item,
        label: labels.get(item.id) ?? item.label,
        rootFiles: root ? getFilesInFolder(state, root.id) : [],
        folders: root ? childFolders(state, root.id) : [],
      };
    });
  }, [cases, state]);

  const ensureFolder = (patientId: string): string | null => {
    const current = loadFileManagerState();
    const existing = systemFolder(current, patientId);
    if (existing) return existing.id;
    const patient = getPatientById(patientId);
    if (!patient) return null;
    const [lastName = "", firstName = ""] = patient.fullName.split(",").map((part) => part.trim());
    const now = new Date().toISOString();
    const folder: FileFolder = {
      id: `SYSTEM-PATIENT-${patient.id}`,
      name: `${caseNumberOf(patient)} ${lastName}, ${firstName}`.trim(),
      parentId: current.folders.some((item) => item.id === PATIENT_FOLDERS_ROOT_ID) ? PATIENT_FOLDERS_ROOT_ID : null,
      isSystemFolder: true,
      patientId: patient.id,
      createdAt: now,
      updatedAt: now,
    };
    saveFileManagerState({ ...current, folders: [...current.folders, folder] });
    return folder.id;
  };

  const uploadFiles = async (list: FileList | File[] | null, caseId: string) => {
    const files = list ? Array.from(list) : [];
    if (!caseId || files.length === 0) return;
    setUploading(true);
    setMessage("");
    const folderId = ensureFolder(caseId);
    if (!folderId) {
      setMessage("That case has no file folder yet.");
      setUploading(false);
      return;
    }
    let failed = 0;
    for (const file of files) {
      const { storagePath, name, error } = await uploadFileToStorage(folderId, file);
      if (error || !storagePath) {
        failed += 1;
        continue;
      }
      const next = addFileRecord(loadFileManagerState(), {
        folderId,
        name,
        storagePath,
        mimeType: file.type || "application/octet-stream",
        sizeBytes: file.size,
      });
      saveFileManagerState(next);
      setState(next);
    }
    if (failed > 0) setMessage(failed === files.length ? "Upload failed." : `${failed} file${failed === 1 ? "" : "s"} did not upload.`);
    setUploading(false);
  };

  const pickFiles = (caseId: string) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = FILE_ACCEPT;
    input.onchange = () => void uploadFiles(input.files, caseId);
    input.click();
  };

  const begin = (next: PendingUpload) => {
    if (plan.action === "none") return;
    if (plan.action === "direct") {
      finish(plan.caseId, next);
      return;
    }
    setPickedCaseId(plan.preselect);
    setPending(next);
  };

  const finish = (caseId: string, next: PendingUpload) => {
    setPending(null);
    setPickedCaseId("");
    if (!caseId) return;
    if (next.kind === "pick") {
      pickFiles(caseId);
      return;
    }
    if (next.kind === "scan") {
      setUploadCaseId(caseId);
      setScannerOpen(true);
      return;
    }
    void uploadFiles(next.files, caseId);
  };

  const cancelPending = () => {
    setPending(null);
    setPickedCaseId("");
  };

  return (
    <section
      className={`panel-card flex min-w-0 flex-col p-3 ${className} ${dragOver ? "ring-2 ring-[var(--brand-primary)] ring-inset" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
      }}
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length === 0) return;
        begin({ kind: "files", files });
      }}
    >
      <h3 className="font-semibold">Patient Files</h3>
      <label className="mt-2 grid gap-1">
        <span className="text-xs font-semibold text-[var(--text-muted)]">Show</span>
        <select
          className="rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 text-sm text-[var(--text-main)]"
          data-testid="patient-files-show"
          onChange={(event) => setFilter(event.target.value)}
          value={filter}
        >
          {showOptions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn btn-primary btn-sm" disabled={uploading || !canUpload} onClick={() => begin({ kind: "pick" })} type="button">
          {uploading ? "Uploading..." : "Upload"}
        </button>
        <button className="btn btn-secondary btn-sm" disabled={uploading || !canUpload} onClick={() => begin({ kind: "scan" })} type="button">
          Scan
        </button>
      </div>
      <p className={`mt-2 rounded-xl border-2 border-dashed px-2 py-2 text-center text-xs ${dragOver ? "border-[var(--brand-primary)] text-[var(--brand-primary)]" : "border-[var(--line-soft)] text-[var(--text-muted)]"}`}>
        {patientFilesDropHint({ caseCount: cases.length, onlyLabel, dragging: dragOver })}
      </p>
      {message && <p className="mt-1 text-xs font-semibold text-[#b43b34]">{message}</p>}
      {fileActions.emailToast && (
        <div className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700">
          {fileActions.emailToast}
        </div>
      )}
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto text-sm">
        {(filter === "all" ? groups : groups.filter((group) => group.id === filter)).map((group) => (
          <div className="border-t border-[var(--line-soft)] pt-1" key={group.id}>
            <p className="text-xs font-semibold text-[var(--text-muted)]">{group.label}</p>
            {group.rootFiles.length === 0 && group.folders.length === 0 && (
              <p className="py-1 text-[var(--text-muted)]">No files.</p>
            )}
            <FileList actions={fileActions} files={group.rootFiles} />
            {group.folders.map((folder) => (
              <div className="pl-2" key={folder.id}>
                <p className="pt-1 text-xs font-semibold">{folder.name}</p>
                {folder.files.length === 0 ? (
                  <p className="py-1 text-[var(--text-muted)]">No files.</p>
                ) : (
                  <FileList actions={fileActions} files={folder.files} />
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {scannerOpen && (
        <DocumentScannerModal
          onCapture={(file) => {
            const caseId = uploadCaseId;
            setScannerOpen(false);
            setUploadCaseId("");
            if (caseId) void uploadFiles([file], caseId);
          }}
          onClose={() => {
            setScannerOpen(false);
            setUploadCaseId("");
          }}
          open={scannerOpen}
        />
      )}
      {pending && (
        <UploadCasePicker
          cases={cases}
          labels={Object.fromEntries(showOptions.map((item) => [item.id, item.label]))}
          onCancel={cancelPending}
          onConfirm={(caseId) => finish(caseId, pending)}
          onPick={setPickedCaseId}
          value={pickedCaseId}
        />
      )}
    </section>
  );
}


function TypeBadge({ kind }: { kind: "pi" | "cash" }) {
  const cash = kind === "cash";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide text-white ${cash ? "bg-[#157bbf]" : "bg-[#1f9d60]"}`}
    >
      {cash ? "CASH" : "PI"}
    </span>
  );
}

/** Small dark list of this patient's cases. Cancel uploads nothing. */
function UploadCasePicker({
  cases,
  labels,
  value,
  onPick,
  onConfirm,
  onCancel,
}: {
  cases: CaseGroup[];
  labels: Record<string, string>;
  value: string;
  onPick: (id: string) => void;
  onConfirm: (id: string) => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="modal-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/50 px-4 py-8"
      data-testid="patient-upload-case-picker"
    >
      <div
        aria-labelledby="patient-upload-case-title"
        aria-modal="true"
        className="panel-card w-full max-w-md p-4"
        role="dialog"
      >
        <h3 className="font-semibold text-[var(--text-main)]" id="patient-upload-case-title">
          Upload to which case?
        </h3>
        <ul className="mt-3 grid gap-2">
          {cases.map((row) => {
            const selected = value === row.id;
            const date = (row.date ?? "").trim();
            const firm = (row.firm ?? "").trim();
            const label = labels[row.id] || row.label;
            return (
              <li key={row.id}>
                <button
                  className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm text-[var(--text-main)] ${
                    selected
                      ? "border-[var(--brand-primary)] bg-[var(--bg-soft)]"
                      : "border-[var(--line-soft)] bg-[var(--bg-panel)]"
                  }`}
                  data-testid={`patient-upload-case-${row.id}`}
                  onClick={() => onPick(row.id)}
                  type="button"
                >
                  <TypeBadge kind={row.kind === "cash" ? "cash" : "pi"} />
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">{label}</span>
                    {date && date !== "—" && <span className="ml-2 text-[var(--text-muted)]">{date}</span>}
                    {firm && firm !== "—" && <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">{firm}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-secondary btn-sm" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="btn btn-primary btn-sm" disabled={!value} onClick={() => onConfirm(value)} type="button">
            Upload
          </button>
        </div>
      </div>
    </div>
  );
}

function FileList({
  files,
  actions,
}: {
  files: FileRecord[];
  actions: ReturnType<typeof usePatientFileActions>;
}) {
  if (files.length === 0) return null;
  return (
    <ul>
      {files.map((file) => (
        <li className="flex items-center justify-between gap-2 border-b border-[var(--line-soft)] py-1 last:border-0" key={file.id}>
          <span className="min-w-0">
            {actions.renamingFileId === file.id ? (
              <PatientFileRenameEditor
                onCancel={actions.cancelRenameFile}
                onChange={actions.setRenameDraft}
                onCommit={actions.commitRenameFile}
                prefix={actions.renamePrefix}
                value={actions.renameDraft}
              />
            ) : (
              <span className="block truncate" title={displayFileName(file.name)}>{displayFileName(file.name)}</span>
            )}
            <span className="text-xs text-[var(--text-muted)]">{formatFileSize(file.sizeBytes)}</span>
          </span>
          <span className="inline-flex shrink-0">
            <PatientFileActionButtons
              canShare={actions.canShare}
              emailing={actions.emailingFileId === file.id}
              file={file}
              onDelete={actions.handlePatientFileDelete}
              onDownload={actions.downloadPatientFile}
              onEmail={actions.handleEmailPatientFile}
              onPreview={actions.handlePatientFilePreview}
              onRename={actions.startRenameFile}
              onShare={actions.handleSharePatientFile}
              sharing={actions.sharingFileId === file.id}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}
