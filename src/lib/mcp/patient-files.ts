/**
 * A patient's Patient Files list (names only, never contents), the same list
 * goat_list_files returns. Shared with goat_patient_snapshot. Read-only.
 */
import type { McpCaller } from "@/lib/mcp/session";
import type { FileRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { loadKv, mapLimit } from "@/lib/mcp/data";
import { KEYS, normalizeFolders, patientFolderIds } from "@/lib/mcp/records";
import { usDate } from "@/lib/mcp/tools/shared";

export const FILES_HIDDEN = "The Patient Files panel is hidden for your NoteGoat role, so G.O.A.T. can't list files for you.";
export const FILES_NO_PATIENTS = "Your NoteGoat role can't open the Patient List, so G.O.A.T. can't look up a patient's files.";

export function canListFiles(caller: McpCaller): { ok: true } | { ok: false; why: string } {
  if (!caller.access.canView("patients")) return { ok: false, why: FILES_NO_PATIENTS };
  if (!caller.access.canView("myFiles")) return { ok: false, why: "Your NoteGoat role can't open My Files, so G.O.A.T. can't list files for you." };
  if (caller.access.sectionHidden("patientFiles")) return { ok: false, why: FILES_HIDDEN };
  return { ok: true };
}

/** Each file's storage path, from the patient_files rows and the casemate.files.v1 index. */
function storagePaths(foldersValue: unknown, files: FileRowLite[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of files) if (f?.storage_path) out.set(f.id, f.storage_path);
  const root = foldersValue && typeof foldersValue === "object" ? (foldersValue as { files?: unknown }) : null;
  if (Array.isArray(root?.files)) {
    for (const raw of root.files) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const path = typeof r.storagePath === "string" && r.storagePath ? r.storagePath : typeof r.storage_path === "string" ? r.storage_path : "";
      if (typeof r.id === "string" && path) out.set(r.id, path);
    }
  }
  return out;
}

export const FILE_LINK_SECONDS = 15 * 60;

/** goat_list_files with include_download_url: each listed file plus file_id and a 15-minute download_url. */
export async function fileLinesWithLinks(caller: McpCaller, foldersValue: unknown, files: FileRowLite[], patientId: string) {
  const listed = fileLines(foldersValue, files, patientId);
  const ids = listedFileIds(foldersValue, files, patientId);
  const paths = storagePaths(foldersValue, files);
  const withLinks = await mapLimit(listed.files, 8, async (line, i) => {
    const id = ids[i];
    const path = paths.get(id);
    let url: string | null = null;
    if (path) {
      try {
        url = await caller.files.signedUrl(path, FILE_LINK_SECONDS, line.name);
      } catch {
        url = null;
      }
    }
    return { file_id: id, ...line, download_url: url ?? "" };
  });
  return { ...listed, files: withLinks, download_url_expires_in_seconds: FILE_LINK_SECONDS };
}

function listedFileIds(foldersValue: unknown, files: FileRowLite[], patientId: string): string[] {
  return patientFileRows(foldersValue, files, patientId).mine.slice(0, 100).map((f) => f.id);
}

export function fileLines(foldersValue: unknown, files: FileRowLite[], patientId: string) {
  const { mine, nameOf } = patientFileRows(foldersValue, files, patientId);
  return {
    count: mine.length,
    contents_shared: false,
    files: mine.slice(0, 100).map((f) => ({
      name: f.name,
      type: f.mime_type,
      size_kb: f.size_bytes ? Math.max(1, Math.round(f.size_bytes / 1024)) : null,
      added: f.created_at_record ? usDate(f.created_at_record.slice(0, 10)) : "",
      folder: nameOf.get(f.folder_id) ?? "",
    })),
  };
}

function patientFileRows(foldersValue: unknown, files: FileRowLite[], patientId: string) {
  const folders = normalizeFolders(foldersValue);
  const ids = patientFolderIds(folders, patientId);
  const nameOf = new Map(folders.map((f) => [f.id, f.name]));

  // Merge SQL patient_files rows with casemate.files.v1 KV file entries (where MCP PDF/file saves write).
  const byId = new Map<string, FileRowLite>();
  for (const f of files) {
    if (!f || f.deleted || !ids.has(f.folder_id)) continue;
    byId.set(f.id, f);
  }
  const root = foldersValue && typeof foldersValue === "object" && !Array.isArray(foldersValue)
    ? (foldersValue as { files?: unknown })
    : null;
  if (Array.isArray(root?.files)) {
    for (const raw of root.files) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id : "";
      const folderId = typeof r.folderId === "string" ? r.folderId : typeof r.folder_id === "string" ? r.folder_id : "";
      const name = typeof r.name === "string" ? r.name : "";
      const deleted = r.deleted === true;
      if (!id || !folderId || !name || deleted || !ids.has(folderId)) continue;
      const mime = typeof r.mimeType === "string" ? r.mimeType : typeof r.mime_type === "string" ? r.mime_type : "";
      const size = typeof r.sizeBytes === "number" ? r.sizeBytes : typeof r.size_bytes === "number" ? r.size_bytes : null;
      const created =
        typeof r.createdAt === "string"
          ? r.createdAt
          : typeof r.created_at_record === "string"
            ? r.created_at_record
            : typeof r.updatedAt === "string"
              ? r.updatedAt
              : null;
      byId.set(id, {
        id,
        folder_id: folderId,
        name,
        mime_type: mime,
        size_bytes: size,
        deleted: false,
        created_at_record: created,
      });
    }
  }

  const mine = [...byId.values()].sort((a, b) => (b.created_at_record ?? "").localeCompare(a.created_at_record ?? ""));
  return { mine, nameOf };
}

/** For the snapshot: never refuses the whole call, says why when files aren't visible. */
export async function patientFilesFor(caller: McpCaller, p: PatientRowLite): Promise<unknown> {
  const can = canListFiles(caller);
  if (!can.ok) return { available: false, why: can.why };
  const [kv, files] = await Promise.all([loadKv(caller, [KEYS.files]), caller.reader.files(caller.workspaceId)]);
  if (!kv || !files.ok) return { available: false, why: "Patient Files couldn't be read just now." };
  return { available: true, ...fileLines(kv.get(KEYS.files), files.data, p.id) };
}
