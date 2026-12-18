/**
 * Server-side PDF text extraction for G.O.A.T.+ MCP tools (read-only).
 *
 * Mirrors src/lib/goat-files.ts so G.O.A.T. Suggestion produces identical
 * recommendations on the server as in the NoteGoat UI:
 *   1. Checks the office-wide `.goat-text` sidecar JSON in the same private
 *      `user-files` bucket first (reusing browser-extracted text & OCR).
 *   2. If no sidecar exists yet (e.g. a freshly uploaded PDF), downloads the
 *      PDF bytes via the caller's own Supabase token and extracts the text
 *      layer with `pdfjs-dist/legacy/build/pdf.mjs` using the exact same
 *      per-page text-joining and whitespace-normalizing rules as goat-files.ts.
 *
 * Pure read-only: never writes to storage or the database, never calls AI.
 */
import type { GoatFile } from "@/lib/goat-docs";
import type { McpReader } from "@/lib/mcp/reader";

const SIDECAR_VERSION = 1;
const DEFAULT_MAX_PAGES = 200;
const MIN_TEXT_CHARS_PER_PAGE = 20;

export interface PdfExtractResult {
  pages: string[];
  pageCount: number;
  scannedPages: number[];
}

export type PdfExtractor = (bytes: Uint8Array, maxPages?: number) => Promise<PdfExtractResult>;

export interface PatientFileMeta {
  id: string;
  folderId: string;
  name: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

const textChars = (s: string) => s.replace(/\s+/g, "").length;

export function isPdfMeta(file: Pick<PatientFileMeta, "name" | "mimeType">): boolean {
  return /pdf/i.test(file.mimeType ?? "") || /\.pdf$/i.test(file.name ?? "");
}

export function isImageMeta(file: Pick<PatientFileMeta, "name" | "mimeType">): boolean {
  return /^image\/(png|jpe?g|webp|bmp|gif)$/i.test(file.mimeType ?? "") || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name ?? "");
}

export function isReadableMeta(file: Pick<PatientFileMeta, "name" | "mimeType">): boolean {
  return isPdfMeta(file) || isImageMeta(file);
}

/** "<uid>/<folder>/<name>.pdf" → "<uid>/.goat-text/<folder>/<name>.pdf.json" (matches src/lib/goat-files.ts). */
export function goatSidecarPath(storagePath: string): string | null {
  const i = storagePath.indexOf("/");
  if (i <= 0 || storagePath.includes("/.goat-text/")) return null;
  return `${storagePath.slice(0, i)}/.goat-text/${storagePath.slice(i + 1)}.json`;
}

interface SidecarRecord {
  v: number;
  path: string;
  method?: "text" | "ocr" | "mixed";
  pages: string[];
  pendingOcrPages?: number[];
}

function parseSidecar(bytes: Uint8Array, expectedPath: string): SidecarRecord | null {
  try {
    const raw = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Partial<SidecarRecord>;
    if (r.v !== SIDECAR_VERSION || r.path !== expectedPath || !Array.isArray(r.pages)) return null;
    if (!r.pages.every((p) => typeof p === "string")) return null;
    return {
      v: r.v,
      path: r.path,
      method: r.method === "text" || r.method === "ocr" || r.method === "mixed" ? r.method : "text",
      pages: r.pages,
      pendingOcrPages: Array.isArray(r.pendingOcrPages) ? r.pendingOcrPages.filter((n): n is number => typeof n === "number") : [],
    };
  } catch {
    return null;
  }
}

/** Extract plain text per page from PDF bytes using pdfjs-dist (exact same logic as src/lib/goat-files.ts). */
export async function extractPdfPagesFromBytes(bytes: Uint8Array, maxPages = DEFAULT_MAX_PAGES): Promise<PdfExtractResult> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
  });
  try {
    const doc = await task.promise;
    const count = Math.min(doc.numPages, maxPages);
    const pages: string[] = [];
    const scannedPages: number[] = [];
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      const cleaned = text.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
      pages.push(cleaned);
      if (textChars(cleaned) < MIN_TEXT_CHARS_PER_PAGE) scannedPages.push(n);
      page.cleanup();
    }
    return { pages, pageCount: doc.numPages, scannedPages };
  } finally {
    try {
      await task.destroy();
    } catch {
      // ignore teardown errors
    }
  }
}

/**
 * Load one Patient File into a GoatFile ready for specialistRecsSuggestion.
 * Tries the office-wide `.goat-text` sidecar first, then falls back to reading
 * the PDF bytes with pdfjs-dist.
 */
export async function readPatientFileForGoat(
  reader: McpReader,
  file: PatientFileMeta,
  folderName: string,
  extractPdf: PdfExtractor = extractPdfPagesFromBytes,
): Promise<{ goatFile: GoatFile; source: "sidecar" | "pdf" | "none"; error?: string }> {
  const base = { id: file.id, name: file.name, folder: folderName, uploaded: file.createdAt };
  if (!isReadableMeta(file)) {
    return { goatFile: { ...base, status: "unsupported", pages: null }, source: "none" };
  }
  if (!file.storagePath || !reader.downloadFile) {
    return { goatFile: { ...base, status: "unread", pages: null }, source: "none" };
  }

  // 1. Check the office-wide .goat-text sidecar first (already extracted / OCR'd).
  const sidePath = goatSidecarPath(file.storagePath);
  if (sidePath) {
    const sideRes = await reader.downloadFile(sidePath);
    if (sideRes.ok && sideRes.data) {
      const rec = parseSidecar(sideRes.data, file.storagePath);
      if (rec) {
        const hasText = rec.pages.some((p) => textChars(p) >= MIN_TEXT_CHARS_PER_PAGE);
        return {
          goatFile: {
            ...base,
            status: hasText ? "read" : "needsOcr",
            method: rec.method,
            pages: hasText ? rec.pages : null,
          },
          source: "sidecar",
        };
      }
    }
  }

  // 2. Non-PDF images without a sidecar require browser OCR.
  if (!isPdfMeta(file)) {
    return { goatFile: { ...base, status: "needsOcr", pages: null }, source: "none" };
  }

  // 3. Download the PDF bytes and extract the text layer with pdfjs-dist.
  const pdfRes = await reader.downloadFile(file.storagePath);
  if (!pdfRes.ok) {
    return { goatFile: { ...base, status: "failed", pages: null }, source: "none", error: pdfRes.error };
  }
  if (!pdfRes.data || pdfRes.data.byteLength === 0) {
    return { goatFile: { ...base, status: "failed", pages: null }, source: "none", error: "PDF file not found in storage." };
  }

  try {
    const extracted = await extractPdf(pdfRes.data);
    const hasText = extracted.pages.some((p) => textChars(p) >= MIN_TEXT_CHARS_PER_PAGE);
    if (!hasText) {
      return { goatFile: { ...base, status: "needsOcr", method: "text", pages: null }, source: "pdf" };
    }
    return {
      goatFile: { ...base, status: "read", method: "text", pages: extracted.pages },
      source: "pdf",
    };
  } catch (e) {
    return {
      goatFile: { ...base, status: "failed", pages: null },
      source: "pdf",
      error: e instanceof Error ? e.message : "Could not parse PDF.",
    };
  }
}
