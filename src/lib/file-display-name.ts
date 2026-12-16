/**
 * File names shown to the user (lists, rename boxes, confirm dialogs) hide the
 * file extension (".pdf", ".jpg", ...). Display-only: the saved name, storage
 * path and downloads keep the real extension, so files still open as the right
 * type. One shared helper, used everywhere a file name is shown.
 */

const KNOWN_EXTENSIONS = new Set([
  "pdf", "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg",
  "doc", "docx", "odt", "rtf", "txt", "pages",
  "xls", "xlsx", "csv", "numbers", "ppt", "pptx", "key",
  "zip", "rar", "7z", "dcm", "eml", "msg", "html", "htm", "xml", "json",
  "mp3", "m4a", "wav", "mp4", "mov",
]);

function lastSegment(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The known file extension at the end of a name (lowercase, no dot), or "". */
export function fileExtensionOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(lastSegment(name.trim()));
  if (!m) return "";
  const ext = m[1]!.toLowerCase();
  return KNOWN_EXTENSIONS.has(ext) ? ext : "";
}

/**
 * The extension a file really has: from its saved name, else from its storage
 * path (which always keeps the uploaded extension).
 */
export function realFileExtension(name: string, storagePath = ""): string {
  return fileExtensionOf(name) || (storagePath ? fileExtensionOf(storagePath) : "");
}

/** Name without its file extension, for showing to the user. Never returns empty. */
export function displayFileName(name: string): string {
  const trimmed = (name ?? "").trim();
  const ext = fileExtensionOf(trimmed);
  if (!ext) return name ?? "";
  const base = trimmed.slice(0, -(ext.length + 1)).trim();
  return base || name;
}

/**
 * A name typed in a rename box, saved with the file's real extension put back.
 * Any extension the user typed is dropped first, so renaming can't change or
 * break the file type. Returns "" when nothing is left.
 */
export function withRealFileExtension(edited: string, originalName: string, storagePath = ""): string {
  let base = (edited ?? "").trim();
  const typed = fileExtensionOf(base);
  if (typed) base = base.slice(0, -(typed.length + 1)).trim();
  if (!base) return "";
  const ext = realFileExtension(originalName, storagePath);
  return ext ? `${base}.${ext}` : base;
}

/** Download/share file name: the saved name, with the real extension added if it is missing. */
export function downloadFileName(name: string, storagePath = ""): string {
  if (fileExtensionOf(name)) return name;
  const ext = realFileExtension(name, storagePath);
  return ext ? `${name}.${ext}` : name;
}
