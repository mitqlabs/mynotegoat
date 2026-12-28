/**
 * G.O.A.T.+ T.I.T.S. read-only Patient File reader.
 *
 *   goat_read_file   Reads the text of ONE file in a patient's Patient Files
 *                    (PDF text layer or the office's .goat-text sidecar, TXT,
 *                    CSV, JSON, MD). Saves NOTHING, changes NOTHING.
 *
 * Files are found exactly the way goat_list_files lists them: the patient's
 * folder and every folder inside it, merging the casemate.files.v1 index with
 * the patient_files table rows. Same gates as goat_list_files: the Patient
 * List and My Files pages must be open to the person, and the Patient Files
 * panel must not be hidden.
 *
 * PDFs reuse readPatientFileForGoat (src/lib/mcp/pdf-text.ts): the office-wide
 * .goat-text sidecar first (browser-extracted text and OCR), then the PDF text
 * layer via pdfjs-dist, with the same rules as the NoteGoat UI.
 *
 * Scanned / image-only files come back with image_only: true and, when a
 * download link can be made safely with the person's own token, a short-lived
 * signed link (15 minutes) so the file can be opened or OCR'd elsewhere.
 */
import { z } from "zod";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { FILES_HIDDEN, FILES_NO_PATIENTS } from "@/lib/mcp/patient-files";
import { isImageMeta, isPdfMeta, readPatientFileForGoat, type PatientFileMeta } from "@/lib/mcp/pdf-text";
import { KEYS, normalizeFolders, patientFolderIds } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { CANT_VERIFY } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickPatient } from "@/lib/mcp/tools/read-tools";
import { displayName, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

export const READ_FILE_DEFAULT_CHARS = 40_000;
export const READ_FILE_MAX_CHARS = 120_000;
const MAX_READ_BYTES = 25 * 1024 * 1024;
const LINK_SECONDS = 15 * 60;

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

export interface ReadableFile extends PatientFileMeta {
  folder: string;
}

/** Every file goat_list_files would list for this patient, with ids and storage paths. */
export function readablePatientFiles(filesKv: unknown, sqlRows: Array<{ id: string; folder_id: string; name: string; mime_type: string; size_bytes: number | null; deleted: boolean | null; created_at_record: string | null; storage_path?: string | null }>, patientId: string): ReadableFile[] {
  const folders = normalizeFolders(filesKv);
  const ids = patientFolderIds(folders, patientId);
  const nameOf = new Map(folders.map((f) => [f.id, f.name]));
  const byId = new Map<string, ReadableFile>();
  for (const f of sqlRows) {
    if (!f || f.deleted || !ids.has(f.folder_id)) continue;
    byId.set(f.id, {
      id: f.id,
      folderId: f.folder_id,
      name: f.name,
      storagePath: str(f.storage_path),
      mimeType: f.mime_type ?? "",
      sizeBytes: f.size_bytes ?? 0,
      createdAt: f.created_at_record ?? "",
      folder: nameOf.get(f.folder_id) ?? "",
    });
  }
  const root = filesKv && typeof filesKv === "object" && !Array.isArray(filesKv) ? (filesKv as { files?: unknown }) : null;
  for (const raw of asList(root?.files)) {
    const r = asObj(raw);
    const id = str(r.id);
    const folderId = str(r.folderId) || str(r.folder_id);
    const name = str(r.name);
    if (!id || !folderId || !name || r.deleted === true || !ids.has(folderId)) continue;
    const prev = byId.get(id);
    const storagePath = str(r.storagePath) || str(r.storage_path) || prev?.storagePath || "";
    byId.set(id, {
      id,
      folderId,
      name,
      storagePath,
      mimeType: str(r.mimeType) || str(r.mime_type) || prev?.mimeType || "",
      sizeBytes: typeof r.sizeBytes === "number" ? r.sizeBytes : typeof r.size_bytes === "number" ? r.size_bytes : prev?.sizeBytes ?? 0,
      createdAt: str(r.createdAt) || str(r.created_at_record) || str(r.updatedAt) || prev?.createdAt || "",
      folder: nameOf.get(folderId) ?? "",
    });
  }
  return [...byId.values()].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function isTextMeta(file: Pick<PatientFileMeta, "name" | "mimeType">): boolean {
  return /^text\//i.test(file.mimeType ?? "") || /json|csv/i.test(file.mimeType ?? "") || /\.(txt|csv|json|md|log)$/i.test(file.name ?? "");
}

function fileSummary(f: ReadableFile) {
  return {
    file_id: f.id,
    name: f.name,
    folder: f.folder,
    mime_type: f.mimeType,
    added: f.createdAt ? usDate(f.createdAt.slice(0, 10)) : "",
  };
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}

async function signedLink(caller: McpCaller, f: ReadableFile): Promise<Record<string, unknown>> {
  if (!f.storagePath) return {};
  try {
    const url = await caller.files.signedUrl(f.storagePath, LINK_SECONDS, f.name);
    return url ? { download_url: url, download_url_expires_in_minutes: LINK_SECONDS / 60 } : {};
  } catch {
    return {};
  }
}

const readInput = z.object({
  ...patientLookupShape,
  file: z.string().min(1).max(240).optional().describe("The file's file_id, its exact name, or part of its name as goat_list_files shows it (e.g. \"MRI REPORT\")."),
  file_id: z.string().min(1).max(240).optional().describe("Same as file, when you have the file_id."),
  file_name: z.string().min(1).max(240).optional().describe("Same as file, by name."),
  max_chars: z.number().int().min(500).max(READ_FILE_MAX_CHARS).optional().describe("Most characters of text to return (default 40000). Longer text is cut and truncated: true."),
});

async function readFile(caller: McpCaller, a: z.infer<typeof readInput>): Promise<ToolResult> {
  // Same gates as goat_list_files.
  if (!caller.access.canView("patients")) return { ok: false, reason: "area", refusal: FILES_NO_PATIENTS };
  if (caller.access.sectionHidden("patientFiles")) return { ok: false, reason: "area", refusal: FILES_HIDDEN };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
  const want = (a.file ?? a.file_id ?? a.file_name ?? "").trim();

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, refusal: CANT_VERIFY };
  const pick = pickPatient(caller, patients, who);
  if (!("patient" in pick)) return pick;
  const p = pick.patient;

  const [kv, files] = await Promise.all([loadKv(caller, [KEYS.files]), caller.reader.files(caller.workspaceId)]);
  if (!kv || !files.ok) return { ok: false, refusal: CANT_VERIFY };
  const mine = readablePatientFiles(kv.get(KEYS.files), files.data, p.id);
  const about = { id: p.id, name: displayName(p.full_name) };

  if (!want) {
    return {
      ok: true,
      about,
      data: {
        needs_choice: true,
        question: "Which file should G.O.A.T. read? Give its name or file_id.",
        patient: displayName(p.full_name),
        files: mine.map(fileSummary),
      },
    };
  }

  let hits = mine.filter((f) => f.id === want);
  if (!hits.length) hits = mine.filter((f) => norm(f.name) === norm(want));
  if (!hits.length) hits = mine.filter((f) => norm(f.name).includes(norm(want)));
  if (!hits.length) {
    return {
      ok: true,
      about,
      data: {
        found: false,
        message: displayName(p.full_name) + "'s Patient Files has no file matching \"" + want + "\".",
        patient: displayName(p.full_name),
        files: mine.map(fileSummary),
      },
    };
  }
  if (hits.length > 1) {
    return {
      ok: true,
      about,
      data: {
        needs_choice: true,
        question: "More than one of " + displayName(p.full_name) + "'s files matches \"" + want + "\". Ask which one.",
        matches: hits.map(fileSummary),
      },
    };
  }
  const f = hits[0];
  const max = a.max_chars ?? READ_FILE_DEFAULT_CHARS;
  const link = await signedLink(caller, f);
  const base = {
    patient: displayName(p.full_name),
    patient_id: p.id,
    file_id: f.id,
    name: f.name,
    category: f.folder,
    folder: f.folder,
    mime_type: f.mimeType,
    size_kb: f.sizeBytes ? Math.max(1, Math.round(f.sizeBytes / 1024)) : null,
    added: f.createdAt ? usDate(f.createdAt.slice(0, 10)) : "",
  };
  const done = (data: Record<string, unknown>): ToolResult => ({ ok: true, about, data: { ...base, ...link, ...data } });

  if (f.sizeBytes && f.sizeBytes > MAX_READ_BYTES) {
    return done({ readable: false, image_only: false, text: "", truncated: false, page_count: null, message: "That file is too large for G.O.A.T.+ to read (over 25 MB)." });
  }

  if (isPdfMeta(f) || isImageMeta(f)) {
    const res = await readPatientFileForGoat(caller.reader, f, f.folder);
    const status = res.goatFile.status;
    if (status === "read" && res.goatFile.pages) {
      const pages = res.goatFile.pages;
      const text = pages.map((t, i) => (pages.length > 1 ? "--- Page " + (i + 1) + " ---\n" + t : t)).join("\n\n").trim();
      const c = clip(text, max);
      return done({ readable: true, image_only: false, page_count: pages.length, text_source: res.source === "sidecar" ? "saved text" : "PDF text layer", text: c.text, truncated: c.truncated });
    }
    if (status === "needsOcr") {
      return done({
        readable: false,
        image_only: true,
        page_count: null,
        text: "",
        truncated: false,
        message: "This " + (isPdfMeta(f) ? "PDF is a scan" : "file is an image") + " with no readable text saved yet. Open it in NoteGoat (G.O.A.T. reads it with OCR there) or open the download link.",
      });
    }
    return done({ readable: false, image_only: false, page_count: null, text: "", truncated: false, message: "G.O.A.T. couldn't read that file just now." + (res.error ? "" : " It may no longer be in storage.") });
  }

  if (isTextMeta(f)) {
    if (!f.storagePath || !caller.reader.downloadFile) return done({ readable: false, image_only: false, page_count: null, text: "", truncated: false, message: "G.O.A.T. couldn't find that file in storage." });
    const dl = await caller.reader.downloadFile(f.storagePath);
    if (!dl.ok) return done({ readable: false, image_only: false, page_count: null, text: "", truncated: false, message: "G.O.A.T. couldn't read that file just now." });
    if (!dl.data) return done({ readable: false, image_only: false, page_count: null, text: "", truncated: false, message: "That file is no longer in storage." });
    let text = new TextDecoder("utf-8").decode(dl.data).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (/json/i.test(f.mimeType) || /\.json$/i.test(f.name)) {
      try {
        text = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // keep raw text
      }
    }
    const c = clip(text, max);
    return done({ readable: text.trim().length > 0, image_only: false, page_count: 1, text: c.text, truncated: c.truncated, ...(text.trim() ? {} : { message: "That file is empty." }) });
  }

  return done({
    readable: false,
    image_only: false,
    page_count: null,
    text: "",
    truncated: false,
    message: "G.O.A.T.+ can read PDFs, images (when text was saved), and plain text, CSV, JSON files. This file type isn't supported for reading.",
  });
}

export const readFileTool: ToolDef<typeof readInput> = {
  name: "goat_read_file",
  title: "Read Patient File",
  description:
    "Read the text of ONE file in a patient's Patient Files, e.g. an MRI report, X-Ray report, specialist note, or intake PDF. Read-only: saves and changes nothing. " +
    "Give the patient (id or name) and file (file_id, exact name, or part of the name from goat_list_files). Returns file_id, name, category (folder), mime_type, page_count, truncated and text. " +
    "Scanned or image-only files come back with image_only: true. Every opened file also gets a 15-minute download_url when one can be made. If several files match, returns the matches to choose from.",
  kind: "read",
  area: "myFiles",
  input: readInput,
  run: readFile,
};

const MAX_INLINE_BYTES = 750 * 1024;

const downloadInput = z.object({
  ...patientLookupShape,
  file: z.string().min(1).max(240).optional().describe("The file's file_id, its exact name, or part of its name as goat_list_files shows it (e.g. \"Discharge\")."),
  file_id: z.string().min(1).max(240).optional().describe("Same as file, when you have the file_id."),
  file_name: z.string().min(1).max(240).optional().describe("Same as file, by name."),
  include_base64: z.boolean().optional().describe("Default false. Only when true are the file's bytes also sent inline as base64 (up to 750 KB)."),
});

async function downloadFile(caller: McpCaller, a: z.infer<typeof downloadInput>): Promise<ToolResult> {
  if (!caller.access.canView("patients")) return { ok: false, reason: "area", refusal: FILES_NO_PATIENTS };
  if (caller.access.sectionHidden("patientFiles")) return { ok: false, reason: "area", refusal: FILES_HIDDEN };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
  const want = (a.file ?? a.file_id ?? a.file_name ?? "").trim();

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, refusal: CANT_VERIFY };
  const pick = pickPatient(caller, patients, who);
  if (!("patient" in pick)) return pick;
  const p = pick.patient;
  const [kv, files] = await Promise.all([loadKv(caller, [KEYS.files]), caller.reader.files(caller.workspaceId)]);
  if (!kv || !files.ok) return { ok: false, refusal: CANT_VERIFY };
  const mine = readablePatientFiles(kv.get(KEYS.files), files.data, p.id);
  const name = displayName(p.full_name);
  const about = { id: p.id, name };

  if (!want) {
    return { ok: true, about, data: { needs_choice: true, question: "Which file should G.O.A.T. download? Give its name or file_id.", patient: name, files: mine.map(fileSummary) } };
  }
  let hits = mine.filter((f) => f.id === want);
  if (!hits.length) hits = mine.filter((f) => norm(f.name) === norm(want));
  if (!hits.length) hits = mine.filter((f) => norm(f.name).includes(norm(want)));
  if (!hits.length) {
    return { ok: true, about, data: { found: false, message: name + "'s Patient Files has no file matching \"" + want + "\".", patient: name, files: mine.map(fileSummary) } };
  }
  if (hits.length > 1) {
    return { ok: true, about, data: { needs_choice: true, question: "More than one of " + name + "'s files matches \"" + want + "\". Ask which one.", matches: hits.map(fileSummary) } };
  }
  const f = hits[0];
  const link = await signedLink(caller, f);
  if (!link.download_url) {
    return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't make a download link for \"" + f.name + "\" just now. It may no longer be in storage." };
  }

  let sizeBytes = f.sizeBytes || 0;
  const extra: Record<string, unknown> = {};
  if ((a.include_base64 === true || !sizeBytes) && caller.reader.downloadFile) {
    if (a.include_base64 === true && sizeBytes > MAX_INLINE_BYTES) {
      extra.base64_omitted = "Too large to send inline; use download_url.";
    } else {
      const dl = await caller.reader.downloadFile(f.storagePath);
      if (dl.ok && dl.data) {
        sizeBytes = dl.data.byteLength;
        if (a.include_base64 === true) {
          if (sizeBytes <= MAX_INLINE_BYTES) extra.base64 = Buffer.from(dl.data).toString("base64");
          else extra.base64_omitted = "Too large to send inline; use download_url.";
        }
      } else if (a.include_base64 === true) {
        extra.base64_omitted = "Couldn't read the file just now; use download_url.";
      }
    }
  }

  return {
    ok: true,
    about,
    data: {
      patient: name,
      patient_id: p.id,
      file_id: f.id,
      file_name: f.name,
      folder: f.folder,
      mime_type: f.mimeType || (isPdfMeta(f) ? "application/pdf" : "application/octet-stream"),
      size_bytes: sizeBytes || null,
      download_url: link.download_url,
      expires_in_seconds: LINK_SECONDS,
      ...extra,
    },
  };
}

export const downloadFileTool: ToolDef<typeof downloadInput> = {
  name: "goat_download_file",
  title: "Download Patient File",
  description:
    "Get a 15-minute signed download_url for ONE existing file in a patient's Patient Files (e.g. a Discharge PDF saved from the NoteGoat website) so it can be attached to an Outlook DRAFT. Read-only: saves and changes nothing. " +
    "Give the patient (id or name) and file (file_id, exact name, or part of the name from goat_list_files). Returns file_name, mime_type, size_bytes, download_url and expires_in_seconds. " +
    "Inline base64 is only included with include_base64: true. If several files match, returns the matches to choose from.",
  kind: "read",
  area: "myFiles",
  input: downloadInput,
  run: downloadFile,
};

export const READ_FILE_TOOLS: ToolDef[] = [readFileTool as unknown as ToolDef, downloadFileTool as unknown as ToolDef];

