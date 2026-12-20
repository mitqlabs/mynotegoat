/**
 * A patient's Patient Files list (names only, never contents), the same list
 * goat_list_files returns. Shared with goat_patient_snapshot. Read-only.
 */
import type { McpCaller } from "@/lib/mcp/session";
import type { FileRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { loadKv } from "@/lib/mcp/data";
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

export function fileLines(foldersValue: unknown, files: FileRowLite[], patientId: string) {
  const folders = normalizeFolders(foldersValue);
  const ids = patientFolderIds(folders, patientId);
  const nameOf = new Map(folders.map((f) => [f.id, f.name]));
  const mine = files.filter((f) => !f.deleted && ids.has(f.folder_id)).sort((a, b) => (b.created_at_record ?? "").localeCompare(a.created_at_record ?? ""));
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

/** For the snapshot: never refuses the whole call, says why when files aren't visible. */
export async function patientFilesFor(caller: McpCaller, p: PatientRowLite): Promise<unknown> {
  const can = canListFiles(caller);
  if (!can.ok) return { available: false, why: can.why };
  const [kv, files] = await Promise.all([loadKv(caller, [KEYS.files]), caller.reader.files(caller.workspaceId)]);
  if (!kv || !files.ok) return { available: false, why: "Patient Files couldn't be read just now." };
  return { available: true, ...fileLines(kv.get(KEYS.files), files.data, p.id) };
}
