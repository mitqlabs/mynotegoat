"use client";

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
import {
  MAIN_DEST_ID,
  caseFolderId,
  defaultUploadDest,
  destIdForFile,
  ensureMainFolder,
  findMainFolder,
  isMainFolder,
  personFileKey,
} from "@/lib/patient-main-folder";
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
  /** ISO day. Used to list cases newest first. */
  sortAt?: string;
};

type PersonInfo = { fullName: string; dob?: string };

const FILES_KEY = "casemate.files.v1";
const FILE_ACCEPT = "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt";

function systemFolder(state: FileManagerState, caseId: string): FileFolder | null {
  return (
    state.folders.find((folder) => folder.patientId === caseId && folder.isSystemFolder && !folder.deleted && !isMainFolder(folder)) ?? null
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
export function PatientFolderFiles({ cases, person }: { cases: CaseGroup[]; person?: PersonInfo }) {
  const [state, setState] = useState<FileManagerState>({ folders: [], files: [] });
  const [filter, setFilter] = useState("all");
  const [uploadDest, setUploadDest] = useState(MAIN_DEST_ID);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [message, setMessage] = useState("");
  const caseIds = useMemo(() => cases.map((item) => item.id), [cases]);
  const newestCaseIds = useMemo(
    () => [...cases].sort((a, b) => (b.sortAt || "").localeCompare(a.sortAt || "") || b.id.localeCompare(a.id)).map((item) => item.id),
    [cases],
  );
  const destOptions = useMemo(() => fileShowChoices(cases).filter((item) => item.id !== "all"), [cases]);
  const moveTargets = destOptions;
  const fileActions = usePatientFileActions({
    person,
    caseIds,
    onStateChange: setState,
  });

  useEffect(() => {
    const reload = () => setState(loadFileManagerState());
    reload();
    return onLocalChange(FILES_KEY, reload);
  }, []);

  useEffect(() => {
    if (filter !== "all" && filter !== MAIN_DEST_ID && !cases.some((item) => item.id === filter)) {
      setFilter("all");
    }
  }, [cases, filter]);
  useEffect(() => {
    setUploadDest(defaultUploadDest(filter));
  }, [filter]);
  const showOptions = fileShowChoices(cases);
  const groups = useMemo(() => {
    const labels = new Map(fileShowChoices(cases).map((item) => [item.id, item.label]));
    const mainKey = person ? personFileKey(person.fullName, person.dob) : "";
    const main = mainKey ? findMainFolder(state, mainKey) : null;
    const mainGroup = {
      id: MAIN_DEST_ID,
      label: "Main",
      sortAt: "",
      rootFiles: main ? getFilesInFolder(state, main.id) : [],
      folders: [] as { id: string; name: string; files: FileRecord[] }[],
    };
    const caseGroups = [...cases]
      .sort((a, b) => (b.sortAt || "").localeCompare(a.sortAt || "") || b.id.localeCompare(a.id))
      .map((item) => {
        const root = systemFolder(state, item.id);
        return {
          ...item,
          label: labels.get(item.id) ?? item.label,
          rootFiles: root ? getFilesInFolder(state, root.id) : [],
          folders: root ? childFolders(state, root.id) : [],
        };
      });
    return [mainGroup, ...caseGroups];
  }, [cases, person, state]);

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

  const resolveUploadFolder = (): string | null => {
    if (uploadDest === MAIN_DEST_ID) {
      if (!person?.fullName) return null;
      const current = loadFileManagerState();
      const ensured = ensureMainFolder(current, person, newestCaseIds);
      if (ensured.state !== current) {
        saveFileManagerState(ensured.state);
        setState(ensured.state);
      }
      return ensured.folderId;
    }
    return ensureFolder(uploadDest) ?? caseFolderId(loadFileManagerState(), uploadDest);
  };

  const uploadFiles = async (list: FileList | File[] | null) => {
    const files = list ? Array.from(list) : [];
    if (files.length === 0) return;
    setUploading(true);
    setMessage("");
    const folderId = resolveUploadFolder();
    if (!folderId) {
      setMessage("That folder is not ready yet.");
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

  const pickFiles = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = FILE_ACCEPT;
    input.onchange = () => void uploadFiles(input.files);
    input.click();
  };

  return (
    <section
      className={`panel-card min-w-0 p-3 ${dragOver ? "ring-2 ring-[var(--brand-primary)] ring-inset" : ""}`}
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
        void uploadFiles(event.dataTransfer.files);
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
        <button className="btn btn-primary btn-sm" disabled={uploading} onClick={pickFiles} type="button">
          {uploading ? "Uploading..." : "Upload"}
        </button>
        <button className="btn btn-secondary btn-sm" disabled={uploading} onClick={() => setScannerOpen(true)} type="button">
          Scan
        </button>
      </div>
      <p className={`mt-2 flex items-center justify-center gap-2 rounded-xl border-2 border-dashed px-2 py-2 text-center text-xs ${dragOver ? "border-[var(--brand-primary)] text-[var(--brand-primary)]" : "border-[var(--line-soft)] text-[var(--text-muted)]"}`}>
        <span>{dragOver ? "Drop files here" : "Upload to"}</span>
        <select
          className="rounded-lg border border-[var(--line-soft)] bg-[var(--field-bg)] px-2 py-1 text-xs text-[var(--text-main)]"
          data-testid="patient-files-upload-to"
          onChange={(event) => setUploadDest(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          value={uploadDest}
        >
          {destOptions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </p>
      {message && <p className="mt-1 text-xs font-semibold text-[#b43b34]">{message}</p>}
      {fileActions.emailToast && (
        <div className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700">
          {fileActions.emailToast}
        </div>
      )}
      <div className="mt-2 max-h-64 overflow-y-auto text-sm">
        {(filter === "all" ? groups : groups.filter((group) => group.id === filter)).map((group) => (
          <div className="border-t border-[var(--line-soft)] pt-1" key={group.id}>
            <p className="text-xs font-semibold text-[var(--text-muted)]">{group.label}</p>
            {group.rootFiles.length === 0 && group.folders.length === 0 && (
              <p className="py-1 text-[var(--text-muted)]">No files.</p>
            )}
            <FileList actions={fileActions} caseIds={caseIds} files={group.rootFiles} moveTargets={moveTargets} state={state} />
            {group.folders.map((folder) => (
              <div className="pl-2" key={folder.id}>
                <p className="pt-1 text-xs font-semibold">{folder.name}</p>
                {folder.files.length === 0 ? (
                  <p className="py-1 text-[var(--text-muted)]">No files.</p>
                ) : (
                  <FileList actions={fileActions} caseIds={caseIds} files={folder.files} moveTargets={moveTargets} state={state} />
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {scannerOpen && (
        <DocumentScannerModal
          onCapture={(file) => void uploadFiles([file])}
          onClose={() => setScannerOpen(false)}
          open={scannerOpen}
        />
      )}
    </section>
  );
}

function FileList({
  files,
  actions,
  moveTargets,
  state,
  caseIds,
}: {
  files: FileRecord[];
  actions: ReturnType<typeof usePatientFileActions>;
  moveTargets: { id: string; label: string }[];
  state: FileManagerState;
  caseIds: readonly string[];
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
              <span className="block truncate" title={file.name}>{file.name}</span>
            )}
            <span className="text-xs text-[var(--text-muted)]">{formatFileSize(file.sizeBytes)}</span>
          </span>
          <span className="inline-flex shrink-0">
            <PatientFileActionButtons
              canShare={actions.canShare}
              currentMoveId={destIdForFile(state, file, caseIds)}
              emailing={actions.emailingFileId === file.id}
              file={file}
              moveTargets={moveTargets}
              onDelete={actions.handlePatientFileDelete}
              onDownload={actions.downloadPatientFile}
              onEmail={actions.handleEmailPatientFile}
              onMove={actions.handleMovePatientFile}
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
