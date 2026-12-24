/**
 * G.O.A.T.+ T.I.T.S. Add Contact: add one contact to the office Contacts
 * directory without opening the browser.
 *
 *   goat_add_contact          Step 1 of 2: preview the new contact and check
 *                             for possible duplicates. Saves NOTHING.
 *   goat_confirm_add_contact  Step 2 of 2: adds exactly the previewed contact.
 *
 * The saved record is the same shape the Contacts page's Add Contact makes
 * (useContactDirectory addContact in src/hooks/use-contact-directory.ts):
 * { id "CT-<ms>-<rand>", name, category, subCategory?, phone, fax, email,
 * emails?, address }, appended to the office's list in workspace_kv
 * (casemate.contact-directory.v1). Phones and faxes are formatted with the
 * same formatUsPhoneInput the page uses, categories go through the same
 * sanitizeContactCategory / migrateLegacyCategory rules (e.g. "Pain
 * Management" -> Specialist / Pain Management, "MRI" -> Imaging Center).
 *
 * Duplicates: the page refuses the same name in the same category ("Contact
 * already exists."); that is refused here too. A contact with the same phone,
 * fax or email (any category) is shown as a possible duplicate and needs
 * allow_duplicate after the person says to add it anyway.
 *
 * Existing contacts are never dropped: the list is re-read right before saving
 * and the new record is appended to the raw stored list, with a
 * compare-and-swap on updated_at, retried if someone saved meanwhile.
 * Confirming the same preview twice adds nothing.
 *
 * Gates: the main G.O.A.T.+ save switch (MCP_CONNECTOR_REFERRAL_WRITES_ENABLED)
 * and MCP_CONFIRM_SECRET, the owner's "G.O.A.T.+ Write" switch, the Contacts
 * page open to the person with Add Contacts allowed (contacts.create, the same
 * check the page's Add Contact button uses), and Demo-only when enabled.
 */
import { z } from "zod";
import { getDefaultContactDirectory, normalizeContactDirectory } from "@/lib/contact-directory";
import { migrateLegacyCategory } from "@/lib/contact-categories";
import { formatUsPhoneInput } from "@/lib/phone-format";
import { withMainFirst } from "@/lib/contact-email";
import type { ContactEmail, ContactRecord } from "@/lib/mock-data";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { roleLabel } from "@/lib/mcp/access";
import { KEYS } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const KIND = "add_contact" as const;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const digits = (v: string) => v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const squash = (v: string) => v.replace(/\s+/g, " ").trim().toLowerCase();

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

export function contactWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return { reason: "off", message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved." };
  }
  if (!caller.access.canView("contacts")) {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't open Contacts, so G.O.A.T.+ can't add contacts for you. Nothing was saved." };
  }
  return null;
}

// ---- Stored list --------------------------------------------------------------

interface ContactList {
  /** Raw stored rows, kept as-is so unknown fields survive. */
  raw: unknown[];
  /** The list as the Contacts page shows it. */
  shown: ContactRecord[];
  updatedAt: string | null;
}

async function loadContacts(caller: McpCaller): Promise<ContactList | null> {
  const snap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.contacts);
  if (!snap.ok) return null;
  const v = snap.data.value;
  if (v === null || v === undefined) {
    const defaults = getDefaultContactDirectory();
    return { raw: defaults, shown: normalizeContactDirectory(defaults), updatedAt: null };
  }
  if (!Array.isArray(v)) return null;
  return { raw: v, shown: normalizeContactDirectory(v), updatedAt: snap.data.updatedAt };
}

function contactEmails(c: ContactRecord): string[] {
  const out = [c.email, ...(c.emails ?? []).map((e) => e.email)].map((e) => (e ?? "").trim().toLowerCase()).filter(Boolean);
  return [...new Set(out)];
}

function contactOut(c: ContactRecord) {
  return {
    contact_id: c.id,
    name: c.name,
    category: c.category,
    specialty: c.subCategory ?? "",
    phone: c.phone,
    fax: c.fax ?? "",
    email: c.email,
    ...(c.emails && c.emails.length > 1 ? { emails: c.emails.map((e) => ({ name: e.name, label: e.label, email: e.email, ...(e.main ? { main: true } : {}) })) } : {}),
    address: c.address ?? "",
  };
}

function phoneProblem(raw: string, label: string): string | null {
  const d = digits(raw);
  if (!d) return null;
  if (d.length !== 10) return "The " + label + " must be a full 10-digit US number (e.g. 818-555-0100). Nothing was saved.";
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- Preview --------------------------------------------------------------------

const emailEntry = z.union([
  z.string().max(200),
  z.object({
    email: z.string().max(200),
    name: z.string().max(120).optional().describe("Person's name for this address, e.g. \"Jason\"."),
    label: z.string().max(60).optional().describe("Role for this address, e.g. \"Paralegal\"."),
    main: z.boolean().optional().describe("True for the contact's main email."),
  }),
]);

const addInput = z.object({
  name: z.string().max(160).describe("Contact name, e.g. \"Lantern Law\" or \"Dr. Armen Haroutunian\". Required."),
  phone: z.string().max(40).describe("Phone number (10 digits). Required, the same as the Contacts page's Add Contact."),
  category: z
    .string()
    .max(80)
    .optional()
    .describe('Contacts category: "Attorney", "Imaging Center", "Specialist", "Acute Care", "Insurance Agent", or an office-made category. A specialty like "Pain Management" or "Orthopedic" is filed under Specialist. Left out = Attorney (the page default).'),
  specialty: z.string().max(80).optional().describe('Sub-category under the category, e.g. "Pain Management" under Specialist, or "State Farm" under Insurance Agent.'),
  sub_category: z.string().max(80).optional().describe("Same as specialty."),
  fax: z.string().max(40).optional().describe("Fax number (10 digits)."),
  email: z.string().max(200).optional().describe("Email address (the main email)."),
  emails: z.array(emailEntry).max(10).optional().describe("More than one email, optionally with a person's name / label for each."),
  address: z.string().max(300).optional().describe("Mailing address."),
  allow_duplicate: z.boolean().optional().describe("Only after the person was shown a possible duplicate (same phone, fax or email) and said to add this contact anyway."),
});

interface ContactClaims {
  contact: ContactRecord;
  dupOk: boolean;
}

async function prepareAdd(caller: McpCaller, a: z.infer<typeof addInput>, now: Date): Promise<ToolResult> {
  const name = a.name.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, reason: "input", refusal: "Nothing was saved. The contact name is empty." };
  const phoneRaw = a.phone.trim();
  if (!digits(phoneRaw)) return { ok: false, reason: "input", refusal: "Nothing was saved. Name and phone are required, the same as the Contacts page's Add Contact." };
  const bad = phoneProblem(phoneRaw, "phone") ?? phoneProblem(a.fax ?? "", "fax");
  if (bad) return { ok: false, reason: "input", refusal: bad };

  const rawCat = (a.category ?? "").trim();
  const migrated = migrateLegacyCategory(rawCat);
  const category = migrated.category;
  const subCategory = ((a.specialty ?? a.sub_category ?? "").trim() || migrated.subCategory || "").replace(/\s+/g, " ");

  const sources: ContactEmail[] = [];
  for (const e of a.emails ?? []) {
    if (typeof e === "string") sources.push({ name: "", label: "", email: e });
    else sources.push({ name: e.name ?? "", label: e.label ?? "", email: e.email, ...(e.main ? { main: true } : {}) });
  }
  if (a.email) sources.push({ name: "", label: "", email: a.email });
  const emails: ContactEmail[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    const em = s.email.trim();
    if (!em) continue;
    if (!EMAIL_RE.test(em)) return { ok: false, reason: "input", refusal: '"' + em + '" doesn\'t look like an email address. Nothing was saved.' };
    if (seen.has(em.toLowerCase())) continue;
    seen.add(em.toLowerCase());
    emails.push({ name: s.name.trim(), label: s.label.trim(), email: em, ...(s.main ? { main: true } : {}) });
  }
  const ordered = withMainFirst(emails);

  const nowMs = now.getTime();
  const contact: ContactRecord = {
    id: "CT-" + nowMs + "-" + Math.floor(Math.random() * 1000),
    name,
    category,
    ...(subCategory ? { subCategory } : {}),
    phone: formatUsPhoneInput(phoneRaw),
    fax: formatUsPhoneInput(a.fax ?? ""),
    email: ordered[0]?.email ?? "",
    ...(ordered.length ? { emails: ordered } : {}),
    address: (a.address ?? "").trim(),
  };

  const list = await loadContacts(caller);
  if (!list) return { ok: false, reason: "error", refusal: CANT_READ };

  const sameName = list.shown.find((c) => c.category.toLowerCase() === category.toLowerCase() && c.name.toLowerCase() === name.toLowerCase());
  if (sameName) {
    return {
      ok: true,
      data: {
        already_exists: true,
        message: "Contacts already has " + sameName.name + " under " + sameName.category + ' ("Contact already exists."), so nothing was added. Use the existing contact.',
        existing_contact: contactOut(sameName),
        nothing_saved: true,
      },
    };
  }

  const mine = { phone: digits(contact.phone), fax: digits(contact.fax ?? ""), emails: contactEmails(contact) };
  const possible = list.shown
    .map((c) => {
      const why: string[] = [];
      const cp = digits(c.phone);
      const cf = digits(c.fax ?? "");
      if (mine.phone && (cp === mine.phone || cf === mine.phone)) why.push("same phone");
      if (mine.fax && (cf === mine.fax || cp === mine.fax)) why.push("same fax");
      if (mine.emails.some((e) => contactEmails(c).includes(e))) why.push("same email");
      if (squash(c.name) === squash(name)) why.push("same name (under " + c.category + ")");
      return { c, why };
    })
    .filter((x) => x.why.length);
  if (possible.length && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        possible_duplicate: true,
        question: "Contacts already has " + possible.map((x) => x.c.name + " (" + x.why.join(", ") + ")").join("; ") + ". Ask whether to add " + name + " anyway; only then preview again with allow_duplicate true. Nothing was saved.",
        possible_duplicates: possible.map((x) => ({ ...contactOut(x.c), why: x.why })),
        nothing_saved: true,
      },
    };
  }

  const warnings: string[] = [];
  if (possible.length) warnings.push("Possible duplicate of " + possible.map((x) => x.c.name).join(", ") + "; the person said to add it anyway.");
  if (rawCat && !["attorney", "imaging center", "specialist", "acute care", "insurance agent"].includes(category.toLowerCase())) {
    warnings.push('"' + category + '" is an office-made category; make sure it exists in Settings → Templates → Contacts.');
  }

  const token = mintConfirmToken(caller.confirmSecret, { k: KIND, u: caller.userId, w: caller.workspaceId, p: { contact, dupOk: a.allow_duplicate === true } satisfies ContactClaims }, now.getTime());
  return {
    ok: true,
    data: {
      preview: contactOut(contact),
      will_save: ["One new contact in Contacts, exactly as the Contacts page's Add Contact makes it: " + name + " (" + category + (subCategory ? " / " + subCategory : "") + "), " + contact.phone],
      contacts_on_file: list.shown.length,
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_add_contact with this confirm_token unchanged.",
    },
  };
}

// ---- Confirm --------------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_add_contact, unchanged."),
});

async function confirmAdd(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<ContactClaims>(caller.confirmSecret, a.confirm_token, { k: KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const contact = check.claims.p?.contact;
  if (!contact || typeof contact.id !== "string" || !contact.id.startsWith("CT-") || !str(contact.name).trim() || !str(contact.phone).trim()) {
    return { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad };
  }

  let repeat = false;
  let saved = false;
  let conflict = false;
  let existingSame: ContactRecord | null = null;
  for (let i = 0; i < SAVE_TRIES && !saved && !existingSame; i += 1) {
    const list = await loadContacts(caller);
    if (!list) return { ok: false, reason: "error", refusal: CANT_READ };
    if (list.raw.some((e) => str(asObj(e).id) === contact.id)) {
      repeat = true;
      saved = true;
      break;
    }
    // Someone may have added the same contact since the preview.
    const same = list.shown.find((c) => c.category.toLowerCase() === contact.category.toLowerCase() && c.name.toLowerCase() === contact.name.toLowerCase());
    if (same) {
      existingSame = same;
      break;
    }
    const res = await caller.files.kvReplace(caller.workspaceId, KEYS.contacts, [...list.raw, contact], list.updatedAt);
    if (res.ok) {
      saved = true;
      break;
    }
    if (!res.conflict) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the contact just now. Nothing was saved. Please try again." };
    conflict = true;
  }
  if (existingSame) {
    return {
      ok: false,
      reason: "duplicate",
      refusal: "Contacts now already has " + (existingSame as ContactRecord).name + " under " + (existingSame as ContactRecord).category + ", so nothing was added.",
    };
  }
  if (!saved) {
    return { ok: false, reason: conflict ? "conflict" : "error", refusal: "Someone was changing Contacts at the same moment, so G.O.A.T.+ didn't save (Contacts are unchanged). Please ask for a new preview and try again." };
  }
  return {
    ok: true,
    recordId: contact.id,
    repeat,
    data: repeat
      ? { saved: true, already_saved: true, message: "This contact was already saved from this preview. Nothing new was added.", contact: contactOut(contact), nothing_sent: NOTHING_SENT }
      : { saved: true, summary: "Added " + contact.name + " to Contacts (" + contact.category + (contact.subCategory ? " / " + contact.subCategory : "") + ").", contact: contactOut(contact), nothing_sent: NOTHING_SENT },
  };
}

export const addContactTool: ToolDef<typeof addInput> = {
  name: "goat_add_contact",
  title: "Preview New Contact",
  description:
    "Step 1 of 2 to add ONE contact to the office Contacts directory (attorney, specialist, pain management doctor, imaging center, etc.). Saves NOTHING. " +
    "Needs name and phone; optional category (Attorney, Imaging Center, Specialist, Acute Care, Insurance Agent; a specialty like Pain Management goes under Specialist), specialty, fax, email / emails, address. " +
    "Refuses a contact whose name already exists in that category (like the Contacts page), and flags a possible duplicate with the same phone, fax or email. " +
    "Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_add_contact with the confirm_token unchanged.",
  kind: "prepare",
  area: "contacts",
  input: addInput,
  logTitle: "Previewed New Contact",
  gate: contactWriteGate,
  run: prepareAdd,
};

export const confirmAddContactTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_add_contact",
  title: "Save New Contact",
  description:
    "Step 2 of 2: saves exactly the contact shown by goat_add_contact. Call it ONLY after you read that preview back and the person clearly said yes. " +
    "Adds one contact to Contacts and changes nothing else. Sends nothing. Confirming twice adds nothing. Returns the saved contact.",
  kind: "confirm",
  area: "contacts",
  input: confirmInput,
  logTitle: "Added Contact",
  gate: contactWriteGate,
  run: confirmAdd,
};

export const CONTACT_WRITE_TOOLS: ToolDef[] = [addContactTool as unknown as ToolDef, confirmAddContactTool as unknown as ToolDef];

