/**
 * Helpers for building a vCard 3.0 (`.vcf`) blob from a patient record
 * and triggering the browser to download it. macOS opens `.vcf` files
 * in Contacts.app by default, which prompts the user to add the
 * contact — pre-filled with first name, last name, phone, birthday,
 * and (optionally) email + address. iOS does the same via Files /
 * Safari → Contacts.
 *
 * vCard is the universal exchange format — works on macOS, iOS,
 * Android, Outlook, Google Contacts. No proprietary URL scheme
 * required, no native code, no permissions.
 */

export interface VCardInput {
  firstName: string;
  lastName: string;
  /** US phone string in any format — digits will be extracted. */
  phone?: string;
  email?: string;
  /** ISO YYYY-MM-DD or US MM/DD/YYYY; emitted as YYYY-MM-DD on the
   *  vCard since that's the spec format. */
  dob?: string;
  /** Single-string address. Emitted on the ADR line in a single
   *  street component since we don't break it apart for storage. */
  address?: string;
  /** Free-form note appended to the vCard — useful for case number
   *  or DOI when the contact is going to a phone for follow-up. */
  note?: string;
  /** ORG line — e.g. office name. Lets the contact appear under a
   *  company in iCloud Contacts. */
  organization?: string;
  /** Fax number. Emitted as TEL;TYPE=FAX (used by NoteGoat Contacts). */
  fax?: string;
  /** Further emails after `email` (e.g. a firm's paralegal addresses).
   *  Duplicates of the primary email are skipped. */
  additionalEmails?: string[];
  /** vCard CATEGORIES (e.g. "Attorney"). */
  categories?: string[];
  /** Show the card as a company in Apple Contacts (X-ABShowAs:COMPANY).
   *  Used for firms, clinics and imaging centers saved from Contacts. */
  company?: boolean;
  /** Full display name used as-is for FN (instead of "first last").
   *  Lets a directory entry like "Hale & Ortega Law Group" keep its
   *  exact name. */
  fullName?: string;
}

/** Escape characters that have special meaning in vCard text values. */
function escape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/** Convert MM/DD/YYYY → YYYY-MM-DD; pass-through if already ISO.
 *  Returns "" for anything implausible — iOS Contacts silently rejects
 *  the WHOLE save when BDAY is out of range (macOS just ignores it). */
function normalizeBirthday(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let y = "", m = "", d = "";
  const usMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (usMatch) {
    [, m, d, y] = usMatch;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    [y, m, d] = trimmed.split("-");
  } else {
    return "";
  }
  const mo = Number(m), da = Number(d);
  if (mo < 1 || mo > 12 || da < 1 || da > 31) return "";
  return `${y}-${m}-${d}`;
}

export function buildVCard(input: VCardInput): string {
  const firstName = (input.firstName ?? "").trim();
  const lastName = (input.lastName ?? "").trim();
  const fullName = input.fullName?.trim() || [firstName, lastName].filter(Boolean).join(" ");

  const lines: string[] = [];
  lines.push("BEGIN:VCARD");
  lines.push("VERSION:3.0");
  // N (structured name): Last;First;Middle;Prefix;Suffix
  lines.push(`N:${escape(lastName)};${escape(firstName)};;;`);
  // FN (display name)
  lines.push(`FN:${escape(fullName || lastName || firstName)}`);
  if (input.organization?.trim()) {
    lines.push(`ORG:${escape(input.organization.trim())}`);
  }
  if (input.phone?.trim()) {
    const digits = input.phone.replace(/\D/g, "");
    if (digits) {
      // TYPE=CELL labels it as the patient's mobile in Contacts.app.
      // VOICE keeps it dialable on platforms that don't recognize CELL.
      lines.push(`TEL;TYPE=CELL,VOICE:${digits.length === 10 ? `+1${digits}` : `+${digits}`}`);
    }
  }
  if (input.email?.trim()) {
    lines.push(`EMAIL;TYPE=INTERNET:${escape(input.email.trim())}`);
  }
  if (input.additionalEmails?.length) {
    const seen = new Set([input.email?.trim().toLowerCase() ?? ""]);
    for (const raw of input.additionalEmails) {
      const email = (raw ?? "").trim();
      if (!email || seen.has(email.toLowerCase())) continue;
      seen.add(email.toLowerCase());
      lines.push(`EMAIL;TYPE=INTERNET:${escape(email)}`);
    }
  }
  if (input.fax?.trim()) {
    const digits = input.fax.replace(/\D/g, "");
    if (digits) {
      lines.push(`TEL;TYPE=FAX:${digits.length === 10 ? `+1${digits}` : `+${digits}`}`);
    }
  }
  const bday = input.dob ? normalizeBirthday(input.dob) : "";
  if (bday) {
    lines.push(`BDAY:${bday}`);
  }
  if (input.address?.trim()) {
    // ADR: PO Box;Extended;Street;City;Region;Postal;Country
    // We store address as one string, so dump it into Street.
    lines.push(`ADR;TYPE=HOME:;;${escape(input.address.trim())};;;;`);
  }
  if (input.note?.trim()) {
    lines.push(`NOTE:${escape(input.note.trim())}`);
  }
  const categories = (input.categories ?? []).map((c) => c.trim()).filter(Boolean);
  if (categories.length) {
    lines.push(`CATEGORIES:${categories.map(escape).join(",")}`);
  }
  if (input.company) {
    lines.push("X-ABShowAs:COMPANY");
  }
  lines.push("END:VCARD");
  // vCard spec mandates CRLF line endings, including a trailing CRLF
  // after END:VCARD — strict parsers (iOS) can drop a vCard without it.
  return lines.join("\r\n") + "\r\n";
}

/**
 * Trigger a `.vcf` download in the browser. macOS opens it in
 * Contacts.app; iOS Safari prompts to add to Contacts; other
 * platforms open in their default contact app or save the file.
 *
 * Filename safe-cases the contact name and falls back to "contact".
 */
export function downloadVCard(input: VCardInput, filename?: string): void {
  if (typeof window === "undefined") return;
  const text = buildVCard(input);
  const derived =
    [input.fullName || input.firstName, input.fullName ? "" : input.lastName]
      .filter(Boolean)
      .join("-")
      .replace(/[^A-Za-z0-9_-]+/g, "")
      .toLowerCase() || "contact";
  const safeName = filename ?? derived;

  // iOS (Safari, and Chrome/Firefox which are WebKit on iOS) ignores the
  // <a download> attribute, and WebKit blocks top-level navigation to
  // data: URLs — the previous data: fix made the tap silently do nothing.
  // What iOS does honour is a same-gesture navigation to a blob: URL
  // whose type is text/vcard: it shows the Contacts preview with
  // "Create New Contact". The blob must outlive the import, so it is
  // revoked late rather than after 1s.
  if (isIOSDevice(navigator)) {
    const blob = new Blob([text], { type: VCARD_MIME });
    const url = URL.createObjectURL(blob);
    window.location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
    return;
  }

  const blob = new Blob([text], { type: VCARD_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${safeName}.vcf`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Defer revocation slightly so the browser has time to start the
  // download before the URL becomes invalid.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const VCARD_MIME = "text/vcard;charset=utf-8";

/** True for iPhone/iPod/iPad, including iPadOS reporting as desktop Mac. */
export function isIOSDevice(nav: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}): boolean {
  const ua = nav.userAgent || "";
  if (/iP(hone|od|ad)/.test(ua)) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}
