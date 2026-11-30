/**
 * How an iPhone is asked to import a shortcut.
 * iOS 15 and later only import a shortcut Apple has signed (file starts with AEA1),
 * or an iCloud share link. An unsigned plist opens Shortcuts and then fails.
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { buildNamedShortcut } from "@/lib/shortcut-plist";
import { openDeviceToken } from "@/lib/shortcut-ticket";

/** Unsigned file to sign on a Mac. Do not serve this to an iPhone. */
export const UNSIGNED_SHORTCUT_FILE = "public/shortcuts/NoteGoat.unsigned.shortcut";
/** Signed static file. Same bytes for every office. The code is pasted at import. */
export const SIGNED_SHORTCUT_FILE = "public/shortcuts/NoteGoat.shortcut";

export const UNSIGNED_SHORTCUT_ERROR =
  "Apple will not import this shortcut. It is not signed. Sign it on a Mac signed into iCloud, or share an iCloud link.";

/**
 * Host that returns the signed shortcut with 200.
 * mynotegoat.com (no www) answers 307, and http answers 308. Shortcuts does not
 * follow that redirect, so production links use this host.
 * A preview or a local server keeps its own origin.
 */
export const CANONICAL_SHORTCUT_ORIGIN = "https://www.mynotegoat.com";

const LOCAL_SHORTCUT_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function shortcutFileOrigin(
  origin: string,
  vercelEnv: string | null | undefined = process.env.VERCEL_ENV ?? null,
): string {
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    return origin.trim().replace(/\/$/, "");
  }
  const host = url.hostname.toLowerCase();
  if (LOCAL_SHORTCUT_HOSTS.has(host) || host.endsWith(".local")) return url.origin;
  if (vercelEnv === "production" || host === "mynotegoat.com" || host === "www.mynotegoat.com") {
    return CANONICAL_SHORTCUT_ORIGIN;
  }
  return url.origin;
}

const AEA1 = [0x41, 0x45, 0x41, 0x31];

/** Signed shortcut files from `shortcuts sign` start with AEA1. A plain plist does not. */
export function isSignedShortcut(bytes: Uint8Array): boolean {
  return AEA1.every((byte, index) => bytes[index] === byte);
}

export function shortcutDownloadName(name: string): string {
  const clean = name.replace(/[^\w .–-]+/g, "").trim() || "NoteGoat";
  return clean.toLowerCase().endsWith(".shortcut") ? clean : `${clean}.shortcut`;
}

/** An iCloud share link. Anything else is ignored. */
export function icloudShortcutUrl(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const id = url.pathname.replace(/^\/shortcuts\/?/, "").split("/")[0] ?? "";
    if (url.protocol !== "https:" || url.hostname !== "www.icloud.com") return "";
    if (!url.pathname.startsWith("/shortcuts/") || !/^[A-Za-z0-9]{8,}$/.test(id)) return "";
    return url.toString();
  } catch {
    return "";
  }
}

export function buildShortcutLinks(input: {
  origin: string;
  ticket: string;
  name: string;
  signed: boolean;
  icloudUrl?: string;
  ruleId?: string;
  /** Tests pass this. The server uses VERCEL_ENV when it is omitted. */
  vercelEnv?: string | null;
}): { importUrl?: string; fileUrl: string; error?: string } {
  const origin = shortcutFileOrigin(input.origin, input.vercelEnv);
  const filename = shortcutDownloadName(input.name);
  const params = new URLSearchParams({ t: input.ticket });
  if (input.ruleId) {
    params.set("rule", input.ruleId);
    params.set("name", input.name);
  }
  const fileUrl = `${origin}/api/reminders/shortcut/${encodeURIComponent(filename)}?${params.toString()}`;
  const icloud = icloudShortcutUrl(input.icloudUrl);
  if (icloud) return { importUrl: icloud, fileUrl };
  if (!input.signed) return { fileUrl, error: UNSIGNED_SHORTCUT_ERROR };
  const importUrl = `shortcuts://import-shortcut?url=${encodeURIComponent(fileUrl)}&name=${encodeURIComponent(input.name)}`;
  return { importUrl, fileUrl };
}

export function readSignedNoteGoatShortcut(): Buffer | null {
  const path = join(process.cwd(), SIGNED_SHORTCUT_FILE);
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  return isSignedShortcut(bytes) ? bytes : null;
}

/**
 * Public download of the signed NoteGoat shortcut.
 * Not the file in /public: Vercel Brotli-compresses that URL when an iPhone
 * sends Accept-Encoding, and Shortcuts then reads the compressed bytes.
 */
export const SIGNED_SHORTCUT_PUBLIC_PATH = "/api/shortcuts/NoteGoat.shortcut";

/** Not on Vercel's compression list, so the body stays the raw AEA1 file. */
export const SIGNED_SHORTCUT_CONTENT_TYPE = "application/vnd.apple.shortcut";

export function signedShortcutHeaders(byteLength: number): Record<string, string> {
  return {
    "Content-Type": SIGNED_SHORTCUT_CONTENT_TYPE,
    "Content-Length": String(byteLength),
    "Content-Encoding": "identity",
    "Content-Disposition": 'inline; filename="NoteGoat.shortcut"',
    "Cache-Control": "public, max-age=0, must-revalidate",
    "X-Content-Type-Options": "nosniff",
  };
}

/**
 * Import link for the one generic NoteGoat shortcut.
 * iCloud link wins. Otherwise the signed file at SIGNED_SHORTCUT_PUBLIC_PATH.
 */
export function genericShortcutLinks(
  origin: string,
  icloudUrl?: string,
  vercelEnv?: string | null,
): { importUrl?: string; fileUrl: string; error?: string } {
  const base = shortcutFileOrigin(origin, vercelEnv);
  const fileUrl = `${base}${SIGNED_SHORTCUT_PUBLIC_PATH}`;
  const icloud = icloudShortcutUrl(icloudUrl);
  if (icloud) return { importUrl: icloud, fileUrl };
  if (!readSignedNoteGoatShortcut()) return { fileUrl, error: UNSIGNED_SHORTCUT_ERROR };
  return {
    importUrl: `shortcuts://import-shortcut?url=${encodeURIComponent(fileUrl)}&name=${encodeURIComponent("NoteGoat")}`,
    fileUrl,
  };
}

export function shortcutFileHeaders(filename: string): Record<string, string> {
  const safe = shortcutDownloadName(filename).replace(/"/g, "");
  return {
    "Content-Type": SIGNED_SHORTCUT_CONTENT_TYPE,
    "Cache-Control": "no-store",
    "Content-Disposition": `inline; filename="${safe}"`,
  };
}

/** The file Shortcuts would download. No database write. */
export function shortcutForTicket(input: {
  ticket: string;
  secret: string;
  ruleId: string;
  name: string;
  origin: string;
  now?: number;
}): { ok: true; body: Buffer; filename: string } | { ok: false; error: string; status: number } {
  const token = openDeviceToken(input.ticket, input.secret, input.now);
  if (!token) return { ok: false, error: "This link has expired. Use Add to this Device again.", status: 404 };
  const origin = shortcutFileOrigin(input.origin);
  try {
    if (input.ruleId) {
      const xml = buildNamedShortcut({ token, name: input.name, ruleId: input.ruleId, origin });
      return { ok: true, body: Buffer.from(xml, "utf8"), filename: shortcutDownloadName(input.name) };
    }
    const signed = readSignedNoteGoatShortcut();
    if (signed) return { ok: true, body: signed, filename: "NoteGoat.shortcut" };
    return { ok: true, body: readFileSync(join(process.cwd(), UNSIGNED_SHORTCUT_FILE)), filename: "NoteGoat.unsigned.shortcut" };
  } catch {
    return { ok: false, error: "Shortcut file is missing.", status: 500 };
  }
}
