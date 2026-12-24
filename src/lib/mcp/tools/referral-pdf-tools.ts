/**
 * G.O.A.T.+ referral PDF and Outlook draft (Mike OK'd 12/16, 5:03 PM).
 *
 *   goat_make_referral_pdf          Step 1 of 2: preview the referral PDF for one
 *                                   saved Specialist, MRI / CT or X-Ray referral.
 *                                   Saves NOTHING.
 *   goat_confirm_referral_pdf       Step 2 of 2: prints that PDF and saves it into
 *                                   the patient's Patient Files; returns the file
 *                                   (base64) and a 15-minute download link.
 *   goat_referral_email_draft       READ-ONLY: To / CC / Subject / attachment name /
 *                                   the saved Referral signature, for an Outlook
 *                                   DRAFT the assistant makes with its own Outlook
 *                                   tool. NoteGoat sends nothing.
 *   goat_save_referral_signature    Step 1 of 2: preview saving the person's Outlook
 *                                   "Referral" signature. Saves NOTHING.
 *   goat_confirm_referral_signature Step 2 of 2: saves it (for this login only).
 *
 * The PDF is the SAME document Generate PDF prints: one shared builder
 * (src/lib/referral-document.ts) used by the case page and here, so the
 * template, tokens, title, Include Imaging section, letterhead and logo are
 * identical. The file name is what Chrome's Save as PDF suggests for that
 * title, with the case-number rule the Patient Files upload applies.
 *
 * Same gates as the other G.O.A.T.+ referral saves: the server flag, the
 * confirm secret, the owner's "G.O.A.T.+ Write", the person's role
 * (edit Patient List and My Files), and Demo-only while that's on.
 */
import { hash } from "node:crypto";
import { attorneyContactForCase } from "@/lib/self-represented-contact";
import { z } from "zod";
import { mainEmailOf } from "@/lib/contact-email";
import { normalizeContactDirectory } from "@/lib/contact-directory";
import {
  collectDocumentTemplatePromptIds,
  humanizeTemplatePromptId,
  normalizeDocumentTemplateLibrary,
} from "@/lib/document-templates";
import { displayFileName } from "@/lib/file-display-name";
import { withCaseNumberPrefix } from "@/lib/file-naming";
import { caseNumberOf } from "@/lib/follow-up-queue";
import type { PatientRecord } from "@/lib/mock-data";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import {
  buildImagingRequestDocument,
  buildSpecialistReferralDocument,
  caseDocValuesFromRow,
  findAttorneyContact,
  findImagingCenterContact,
  findSpecialistContact,
  referralTemplateFor,
  type CaseRowForDocs,
  type DocImagingReferral,
  type DocSpecialistReferral,
  type ReferralDocument,
} from "@/lib/referral-document";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { renderReferralPdf, type PdfRenderer } from "@/lib/mcp/pdf-render";
import { KEYS, normalizeContacts } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { OFFICE_SETTINGS_KEY } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import {
  COLUMN,
  TYPE_LABEL,
  pickCase,
  pickReferral,
  referralSummary,
  referralWriteGate,
  type ReferralType,
} from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

export const DOCUMENT_TEMPLATES_KEY = "casemate.document-templates.v1";
export const SIGNATURES_KEY = "casemate.goat-email-signatures.v1";
const SAVE_TRIES = 3;
const LINK_SECONDS = 15 * 60;
/** Outlook create_draft takes at most 1 MB of attachments; leave room. */
const MAX_INLINE_PDF_BYTES = 750 * 1024;
const MAX_SIGNATURE_CHARS = 12000;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

/** Tests swap the printer; the server uses headless Chromium. */
let printer: PdfRenderer = renderReferralPdf;
export function setReferralPdfRendererForTests(next: PdfRenderer | null) {
  printer = next ?? renderReferralPdf;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const sha = (s: string) => hash("sha256", s, "hex");

// ---- Gates ----------------------------------------------------------------------

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

/** Referral saves' gates, plus edit access to My Files (the PDF goes into Patient Files). */
export function referralPdfGate(caller: McpCaller): Gate {
  const base = referralWriteGate(caller);
  if (base) return base;
  if (caller.access.access("myFiles") !== "edit") {
    return {
      reason: "role",
      message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't add files in NoteGoat, so G.O.A.T.+ can't save the referral PDF. Nothing was saved.",
    };
  }
  return null;
}

// ---- File name (what Generate PDF → Save as PDF names it) -------------------------

/** Chrome's Save as PDF suggests the print window's title, with characters a file name can't have turned into "_". */
export function pdfFileNameForTitle(title: string): string {
  const base = (title || "Document").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/[. ]+$/g, "").trim();
  return (base || "Document") + ".pdf";
}

/** The name the Patient Files upload saves it under (case # in front when missing, like any upload into a patient's folder). */
export function patientFileNameFor(title: string, patient: Pick<PatientRecord, "dateOfLoss" | "fullName" | "matrix">): string {
  return withCaseNumberPrefix(pdfFileNameForTitle(title), caseNumberOf(patient), patient.fullName);
}

/** Storage object name, same pattern as the upload button: "<login>/<folder>/<ms>-<safe name>". */
export function storagePathFor(userId: string, folderId: string, fileName: string, nowMs: number): string {
  return userId + "/" + folderId + "/" + nowMs + "-" + fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/** The patient's own (system) folder, as the case page finds it. */
export function patientFolderIdFor(folders: unknown[], patientId: string): string {
  const f = folders.map(asObj).find((x) => x.patientId === patientId && x.isSystemFolder === true && x.deleted !== true);
  return f ? str(f.id) : "SYSTEM-PATIENT-" + patientId;
}

const PATIENT_FOLDERS_ROOT_ID = "SYSTEM-PATIENT-FOLDERS-ROOT";

/**
 * The folder a Patient Files save should list the file in, plus the folders
 * list to save. Same folder the upload button uses (patientFolderIdFor). When
 * the patient has no folder record yet (e.g. a patient just added with
 * goat_create_patient, before any browser opened the case and ran
 * syncPatientFolders), the upload button / sync would create
 * "SYSTEM-PATIENT-<id>". Without that folder record the Patient Files lists
 * (goat_list_files, goat_read_file) can't find the file, so create the same
 * record here, named the way syncPatientFolders names it.
 */
export function patientFolderForSave(
  folders: unknown[],
  patient: { id: string; full_name: string; date_of_loss: string; matrix: Record<string, string> | null },
  wantedFolderId: string,
  stamp: string,
): { folderId: string; folders: unknown[] } {
  const live = folders.map(asObj).filter((f) => f.deleted !== true);
  const own = live.find((f) => f.patientId === patient.id && f.isSystemFolder === true);
  if (own && str(own.id)) return { folderId: str(own.id), folders };
  if (live.some((f) => str(f.id) === wantedFolderId)) return { folderId: wantedFolderId, folders };
  const canonical = "SYSTEM-PATIENT-" + patient.id;
  // A soft-deleted folder with this id: don't revive or duplicate it.
  if (folders.map(asObj).some((f) => str(f.id) === canonical)) return { folderId: canonical, folders };
  const caseNumber = caseNumberOf({ dateOfLoss: patient.date_of_loss, fullName: patient.full_name, matrix: (patient.matrix ?? undefined) as PatientRecord["matrix"] });
  const [lastName = "", firstName = ""] = patient.full_name.split(",").map((s) => s.trim());
  const folder = {
    id: canonical,
    name: (caseNumber + " " + lastName + ", " + firstName).trim(),
    parentId: folders.map(asObj).some((f) => str(f.id) === PATIENT_FOLDERS_ROOT_ID) ? PATIENT_FOLDERS_ROOT_ID : null,
    isSystemFolder: true,
    patientId: patient.id,
    createdAt: stamp,
    updatedAt: stamp,
  };
  return { folderId: canonical, folders: [...folders, folder] };
}

// ---- Building the document ------------------------------------------------------------

const pickInput = {
  ...patientLookupShape,
  type: z.enum(["specialist", "mri_ct", "xray"]).describe("Referral type: specialist, mri_ct (MRI / CT) or xray."),
  referral_id: z.string().max(80).optional().describe("The referral's id, if known (from goat_add_referral / goat_confirm_add_referral or goat_case_read)."),
  contact: z.string().max(160).optional().describe("Otherwise: the specialist or imaging center on the referral (Contacts id or name), to find it."),
  sent_date: z.string().max(20).optional().describe("Optional: the referral's Sent Date, to tell apart several referrals to the same contact."),
};

const answersArg = z
  .record(z.string().max(60), z.string().max(2000))
  .optional()
  .describe("Answers to the template's questions, when a preview returned needs_answers (question id → answer).");

interface Built {
  person: PatientRowLite;
  row: Record<string, unknown>;
  entry: Record<string, unknown>;
  doc: ReferralDocument;
  fileName: string;
  folderId: string;
  files: { snapshotValue: unknown; existing: Record<string, unknown>[] };
  contactEmail: string;
  contactName: string;
  attorneyName: string;
  attorneyEmail: string;
}

type BuildResult = { ok: true; built: Built } | { ok: false; result: ToolResult };


async function buildFor(
  caller: McpCaller,
  a: { type: ReferralType; referral_id?: string; contact?: string; sent_date?: string; answers?: Record<string, string> } & Parameters<typeof patientArgOf>[0],
  now: Date,
  opts: { needAnswers: boolean },
): Promise<BuildResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, result: { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." } };
  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts, KEYS.files, OFFICE_SETTINGS_KEY, DOCUMENT_TEMPLATES_KEY])]);
  if (!patients || !kv) return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return { ok: false, result: picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked };
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  if (!caseRes.data) return { ok: false, result: { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." } };
  const row = caseRes.data.row;
  const today = isoDateInZone(now, caller.timezone);
  const rp = pickReferral(a.type, asList(row[COLUMN[a.type]]), { referral_id: a.referral_id, contact: a.contact, current_sent_date: a.sent_date }, normalizeContacts(kv.get(KEYS.contacts)), today);
  if (!rp.ok) return { ok: false, result: { ok: true, data: rp.data } };
  const rid = str(rp.entry.id);

  const contacts = normalizeContactDirectory(kv.get(KEYS.contacts));
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const library = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const scope = a.type === "specialist" ? "specialistReferral" : "imagingRequest";
  const template = referralTemplateFor(library.templates, scope);
  if (!template) {
    return {
      ok: false,
      result: { ok: false, reason: "other", refusal: "This office has no " + (scope === "specialistReferral" ? "Specialist Referral" : "Imaging Request") + " template (Settings → Templates), so there's no referral PDF to make. Nothing was saved." },
    };
  }
  const headerBody = library.header.active ? library.header.body : "";
  const promptIds = collectDocumentTemplatePromptIds(template.body, headerBody);
  const answers = a.answers ?? {};
  const missing = promptIds.filter((id) => !(id in answers));
  if (missing.length && opts.needAnswers) {
    return {
      ok: false,
      result: {
        ok: true,
        data: {
          needs_answers: true,
          question: "The " + template.name + " template asks " + missing.length + (missing.length === 1 ? " question" : " questions") + " before the PDF can be made, just like Generate PDF does. Ask the person, then call goat_make_referral_pdf again with prompt_answers. Nothing was saved.",
          questions: missing.map((id) => ({ id, question: humanizeTemplatePromptId(id) })),
          nothing_saved: true,
        },
      },
    };
  }

  const values = caseDocValuesFromRow(row as CaseRowForDocs, contacts, usDate(today), office);
  const base = {
    common: values.common,
    caseNumber: values.caseNumber,
    firstName: values.firstName,
    lastName: values.lastName,
    header: library.header,
    logoDataUrl: office.logoDataUrl,
    promptAnswers: promptIds.length ? answers : undefined,
    template,
  };
  let doc: ReferralDocument;
  let contactEmail = "";
  let contactName = "";
  if (a.type === "specialist") {
    const entry = values.specialistReferrals.find((e) => e.id === rid) as DocSpecialistReferral | undefined;
    if (!entry) return { ok: false, result: { ok: false, reason: "other", refusal: "G.O.A.T. couldn't find that referral on the case. Nothing was saved." } };
    const c = findSpecialistContact(contacts, entry.specialist);
    contactName = entry.specialist;
    contactEmail = c ? mainEmailOf(c) : "";
    doc = buildSpecialistReferralDocument({ ...base, entry, specialistContact: c, xrayFindings: values.xrayFindings, mriFindings: values.mriFindings });
  } else {
    const list = a.type === "xray" ? values.xrayReferrals : values.mriReferrals;
    const entry = list.find((e) => e.id === rid) as DocImagingReferral | undefined;
    if (!entry) return { ok: false, result: { ok: false, reason: "other", refusal: "G.O.A.T. couldn't find that referral on the case. Nothing was saved." } };
    const c = findImagingCenterContact(contacts, entry.center);
    contactName = entry.center;
    contactEmail = c ? mainEmailOf(c) : "";
    doc = buildImagingRequestDocument({ ...base, mode: a.type === "xray" ? "xray" : "mri", entry, imagingCenterContact: c });
  }
  const att = attorneyContactForCase(values.attorney, findAttorneyContact(contacts, values.attorney), asObj((row as { matrix?: unknown }).matrix));
  const filesRaw = asObj(kv.get(KEYS.files));
  const folderId = patientFolderIdFor(asList(filesRaw.folders), person.id);
  const fileName = patientFileNameFor(doc.title, {
    dateOfLoss: str(row.date_of_loss),
    fullName: str(row.full_name),
    matrix: asObj(row.matrix) as PatientRecord["matrix"],
  });
  const existing = asList(filesRaw.files).map(asObj).filter((f) => f.folderId === folderId && f.deleted !== true && f.name === fileName);
  return {
    ok: true,
    built: {
      person,
      row,
      entry: rp.entry,
      doc,
      fileName,
      folderId,
      files: { snapshotValue: kv.get(KEYS.files), existing },
      contactEmail,
      contactName,
      attorneyName: values.attorney,
      attorneyEmail: att ? mainEmailOf(att) : "",
    },
  };
}

/** Same document, ignoring only the date it was made on. */
function docHash(doc: ReferralDocument): string {
  return sha(doc.title + "\n" + doc.html);
}

// ---- goat_make_referral_pdf / goat_confirm_referral_pdf --------------------------------

const makeInput = z.object({ ...pickInput, prompt_answers: answersArg });

interface PdfClaims {
  pid: string;
  type: ReferralType;
  rid: string;
  answers: Record<string, string>;
  /** The exact document previewed (title + HTML). */
  h: string;
  name: string;
  /** Storage file id and path, fixed at preview so a repeat confirm adds nothing. */
  fid: string;
  ms: number;
}

async function prepareMake(caller: McpCaller, a: z.infer<typeof makeInput>, now: Date): Promise<ToolResult> {
  const res = await buildFor(caller, { ...a, answers: a.prompt_answers }, now, { needAnswers: true });
  if (!res.ok) return res.result;
  const b = res.built;
  const claims: PdfClaims = {
    pid: b.person.id,
    type: a.type,
    rid: str(b.entry.id),
    answers: a.prompt_answers ?? {},
    h: docHash(b.doc),
    name: b.fileName,
    fid: "FILE-" + now.getTime() + "-" + sha(b.person.id + str(b.entry.id) + now.getTime()).slice(0, 6),
    ms: now.getTime(),
  };
  const token = mintConfirmToken(caller.confirmSecret, { k: "referral_pdf", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  return {
    ok: true,
    about: { id: b.person.id, name: b.person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, b.person),
        referral_type: a.type,
        referral: referralSummary(a.type, b.entry),
        template: b.doc.templateName,
        file_name: b.fileName,
        saved_to: "Patient Files",
      },
      will_save: [
        "Make the " + b.doc.templateName + " PDF for " + displayName(b.person.full_name) + "'s " + TYPE_LABEL[a.type] + " referral (" + b.contactName + ") — the same PDF Generate PDF makes.",
        "Save it in " + displayName(b.person.full_name) + "'s Patient Files as \"" + displayFileName(b.fileName) + "\".",
      ],
      ...(b.files.existing.length
        ? { already_in_patient_files: "A file with this exact name is already in Patient Files. Saving again adds a second copy; ask the person if they still want it." }
        : {}),
      nothing_saved_yet: true,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Tell the person in plain words which PDF will be made and where it will be saved, and ask if that's right. Only after a clear yes, call goat_confirm_referral_pdf with this confirm_token unchanged.",
    },
  };
}

const confirmMakeInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_make_referral_pdf, unchanged."),
});

async function confirmMake(caller: McpCaller, a: z.infer<typeof confirmMakeInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<PdfClaims>(caller.confirmSecret, a.confirm_token, { k: "referral_pdf", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const c = check.claims.p;
  // Build it again from the case as it is now (made on the preview's date).
  const res = await buildFor(caller, { patient: c.pid, type: c.type, referral_id: c.rid, answers: c.answers }, new Date(check.claims.iat), { needAnswers: false });
  if (!res.ok) return res.result.ok ? { ok: false, reason: "conflict", refusal: "The case changed since the preview, so nothing was saved. Ask for a new preview." } : res.result;
  const b = res.built;
  if (docHash(b.doc) !== c.h || b.fileName !== c.name) {
    return { ok: false, reason: "conflict", refusal: "The case or the template changed since the preview, so the PDF would not match it. Nothing was saved. Ask for a new preview." };
  }
  const storagePath = storagePathFor(caller.userId, b.folderId, b.fileName, c.ms);

  // Already saved by this same confirmation? Then hand it back, add nothing.
  const firstSnap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
  if (!firstSnap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const already = asList(asObj(firstSnap.data.value).files).map(asObj).find((f) => f.id === c.fid);

  let bytes: Uint8Array;
  try {
    bytes = await printer(b.doc.html);
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't make the referral PDF just now. Nothing was saved. Please try again, or use Generate PDF on the patient page." };
  }

  if (!already) {
    const up = await caller.files.uploadPdf(storagePath, bytes);
    if (!up.ok && !/exist/i.test(up.error)) {
      return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the referral PDF just now. Nothing was saved. Please try again." };
    }
    // List it in Patient Files (the same record the upload button adds), only onto the list as it is right now.
    let listed = false;
    let snap = firstSnap.data;
    for (let i = 0; i < SAVE_TRIES && !listed; i += 1) {
      if (i > 0) {
        const again = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
        if (!again.ok) break;
        snap = again.data;
      }
      const raw = asObj(snap.value);
      const files = asList(raw.files);
      if (files.map(asObj).some((f) => f.id === c.fid)) {
        listed = true;
        break;
      }
      const stamp = now.toISOString();
      const record = { id: c.fid, folderId: b.folderId, name: b.fileName, storagePath, mimeType: "application/pdf", sizeBytes: bytes.byteLength, createdAt: stamp, updatedAt: stamp };
      const placed = patientFolderForSave(asList(raw.folders), b.person, b.folderId, stamp);
      const next = { ...raw, folders: placed.folders, files: [...files, { ...record, folderId: placed.folderId }] };
      const saved = await caller.files.kvReplace(caller.workspaceId, KEYS.files, next, snap.updatedAt);
      if (saved.ok) listed = true;
      else if (!saved.conflict) break;
    }
    if (!listed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "G.O.A.T.+ made the PDF but couldn't list it in Patient Files (someone was changing files at the same moment). Ask the person to try again in a minute.",
      };
    }
  }

  const link = await caller.files.signedUrl(storagePath, LINK_SECONDS, b.fileName);
  const inline = bytes.byteLength <= MAX_INLINE_PDF_BYTES;
  return {
    ok: true,
    recordId: c.fid,
    repeat: Boolean(already),
    about: { id: b.person.id, name: b.person.full_name },
    data: {
      saved: true,
      summary: "Saved \"" + displayFileName(b.fileName) + "\" in " + displayName(b.person.full_name) + "'s Patient Files.",
      referral_pdf: {
        file_name: b.fileName,
        content_type: "application/pdf",
        size_bytes: bytes.byteLength,
        saved_to: "Patient Files",
        download_url: link ?? "",
        link_expires_in_minutes: link ? LINK_SECONDS / 60 : 0,
        ...(inline ? { pdf_base64: Buffer.from(bytes).toString("base64") } : { pdf_base64_omitted: "Too large to send inline; use download_url." }),
      },
      next_step: "For the email, call goat_referral_email_draft with the same patient, type and referral_id, then make an Outlook DRAFT (never send).",
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ---- goat_referral_email_draft (read-only) -----------------------------------------------

const draftInput = z.object({ ...pickInput, prompt_answers: answersArg });

function savedSignature(value: unknown, userId: string): { html: string; savedAt: string } | null {
  const mine = asObj(asObj(asObj(value).byUser)[userId]);
  const ref = asObj(mine.referral);
  const html = str(ref.html);
  return html ? { html, savedAt: str(ref.savedAt) } : null;
}

export const OUTLOOK_DRAFT_STEPS =
  "Make the email as an Outlook DRAFT ONLY, with the Outlook tool create_draft: to = [email.to], cc = [email.cc] (leave cc out when empty), subject = email.subject, body = email.body_html with bodyType \"html\", attachments = [{ name: email.attachment_file_name, contentType: \"application/pdf\", base64Content: the pdf_base64 from goat_confirm_referral_pdf }]. " +
  "NEVER call send_draft, send_mail, reply or forward, and never send it any other way: the person reviews the draft in Outlook and presses Send themselves. Then tell them the draft is in their Outlook Drafts folder.";

async function emailDraft(caller: McpCaller, a: z.infer<typeof draftInput>, now: Date): Promise<ToolResult> {
  const res = await buildFor(caller, { ...a, answers: a.prompt_answers ?? {} }, now, { needAnswers: false });
  if (!res.ok) return res.result;
  const b = res.built;
  const sigSnap = await loadKv(caller, [SIGNATURES_KEY]);
  const sig = sigSnap ? savedSignature(sigSnap.get(SIGNATURES_KEY), caller.userId) : null;
  const cc = b.attorneyEmail && b.attorneyEmail.toLowerCase() !== b.contactEmail.toLowerCase() ? b.attorneyEmail : "";
  const notes: string[] = [];
  if (!b.contactEmail) notes.push(b.contactName + " has no email in Contacts. Ask the person for it (or to add it in Contacts) before making the draft.");
  if (!cc && b.attorneyName && !b.attorneyEmail) notes.push("The attorney (" + b.attorneyName + ") has no email in Contacts, so there's no CC.");
  if (!sig) notes.push("No Referral signature is saved for this login yet. Ask the person to set it up once (see goat_save_referral_signature); until then, ask before making a draft without it.");
  if (!b.files.existing.length) notes.push("This referral PDF isn't in Patient Files yet. Make it first with goat_make_referral_pdf → goat_confirm_referral_pdf.");
  return {
    ok: true,
    about: { id: b.person.id, name: b.person.full_name },
    data: {
      referral_type: a.type,
      referral: referralSummary(a.type, b.entry),
      email: {
        to: b.contactEmail,
        to_name: b.contactName,
        cc,
        cc_name: cc ? b.attorneyName : "",
        subject: displayFileName(b.fileName),
        attachment_file_name: b.fileName,
        body_html: sig?.html ?? "",
        signature: sig ? "Referral (saved " + (sig.savedAt ? usDate(sig.savedAt.slice(0, 10)) : "") + ")" : "none saved",
      },
      notes,
      draft_only: OUTLOOK_DRAFT_STEPS,
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ---- The Referral signature (per login) -------------------------------------------------

/** Keeps formatting and links; drops scripts, styles blocks, frames, forms, event handlers and javascript: links. */
export function cleanSignatureHtml(html: string): string {
  return (html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\s*(script|style|iframe|object|embed|form|textarea|select|button|title|head)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*\/?\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|title|head)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*("|')\s*(javascript|vbscript):[^"']*\2/gi, "$1=$2#$2")
    .trim();
}

const sigInput = z.object({
  signature_html: z.string().min(1).max(40000).describe("The person's Outlook \"Referral\" signature as HTML, exactly as it appears in their emails (e.g. copied from one of their sent referral emails with the Outlook tools)."),
});

interface SigClaims {
  h: string;
  html: string;
}

async function prepareSig(caller: McpCaller, a: z.infer<typeof sigInput>, now: Date): Promise<ToolResult> {
  const html = cleanSignatureHtml(a.signature_html);
  if (!html) return { ok: false, reason: "input", refusal: "That signature is empty after cleaning, so nothing was saved." };
  if (html.length > MAX_SIGNATURE_CHARS) return { ok: false, reason: "input", refusal: "That signature is too long (over " + MAX_SIGNATURE_CHARS + " characters), so nothing was saved. Leave out embedded images." };
  const token = mintConfirmToken<SigClaims>(caller.confirmSecret, { k: "referral_signature", u: caller.userId, w: caller.workspaceId, p: { h: sha(html), html } }, now.getTime());
  const text = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return {
    ok: true,
    data: {
      preview: { signature_text: text, signature_html: html, for_login: caller.label },
      will_save: ["Save this as " + caller.label + "'s Referral signature for G.O.A.T.+ referral email drafts (replaces any saved one)."],
      nothing_saved_yet: true,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Show the person the signature text and ask if it's their Referral signature. Only after a clear yes, call goat_confirm_referral_signature with this confirm_token unchanged.",
    },
  };
}

const sigConfirmInput = z.object({
  confirm_token: z.string().min(10).max(60000).describe("The confirm_token from goat_save_referral_signature, unchanged."),
});

async function confirmSig(caller: McpCaller, a: z.infer<typeof sigConfirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<SigClaims>(caller.confirmSecret, a.confirm_token, { k: "referral_signature", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { html, h } = check.claims.p;
  if (sha(html) !== h) return { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad };
  for (let i = 0; i < SAVE_TRIES; i += 1) {
    const snap = await caller.files.kvSnapshot(caller.workspaceId, SIGNATURES_KEY);
    if (!snap.ok) break;
    const raw = asObj(snap.data.value);
    const byUser = asObj(raw.byUser);
    const mine = asObj(byUser[caller.userId]);
    if (str(asObj(mine.referral).html) === html) {
      return { ok: true, repeat: true, data: { saved: true, summary: "That Referral signature is already saved." } };
    }
    const next = { ...raw, version: 1, byUser: { ...byUser, [caller.userId]: { ...mine, referral: { html, savedAt: now.toISOString() } } } };
    const res = await caller.files.kvReplace(caller.workspaceId, SIGNATURES_KEY, next, snap.data.updatedAt);
    if (res.ok) return { ok: true, data: { saved: true, summary: "Saved the Referral signature for " + caller.label + "." } };
    if (!res.conflict) break;
  }
  return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the signature just now. Nothing was saved. Please try again." };
}

// ---- Tool definitions ---------------------------------------------------------------------

export const makeReferralPdfTool: ToolDef<typeof makeInput> = {
  name: "goat_make_referral_pdf",
  title: "Preview Referral PDF",
  description:
    "Step 1 of 2 to make the referral PDF for one SAVED Specialist, MRI / CT or X-Ray referral and save it in the patient's Patient Files. Saves NOTHING. " +
    "The PDF is exactly the one the patient page's Generate PDF makes (same template, letterhead, Include Imaging findings, body parts). " +
    "Find the referral by referral_id (best: from goat_confirm_add_referral), or by contact (and sent_date if needed). If it returns needs_choice or needs_answers, ask the person; never guess. " +
    "Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_referral_pdf with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: makeInput,
  logTitle: "Previewed Referral PDF",
  gate: referralPdfGate,
  run: prepareMake,
};

export const confirmReferralPdfTool: ToolDef<typeof confirmMakeInput> = {
  name: "goat_confirm_referral_pdf",
  title: "Save Referral PDF",
  description:
    "Step 2 of 2: makes exactly the PDF shown by goat_make_referral_pdf and saves it in the patient's Patient Files. Call it ONLY after the person clearly said yes. " +
    "Returns the file name, the PDF itself (pdf_base64) and a 15-minute download link, so you can attach it to an Outlook draft. Confirming twice adds nothing. Sends nothing.",
  kind: "confirm",
  area: "patients",
  input: confirmMakeInput,
  logTitle: "Saved Referral PDF",
  gate: referralPdfGate,
  heavy: true,
  run: confirmMake,
};

export const referralEmailDraftTool: ToolDef<typeof draftInput> = {
  name: "goat_referral_email_draft",
  title: "Referral Email Draft Details",
  description:
    "READ-ONLY. Everything for the referral email, for one saved referral: To (the specialist or imaging center's email in Contacts), CC (the case attorney's email), Subject (the referral PDF's file name), the attachment's file name, and the body (the person's saved Outlook Referral signature, and nothing else). " +
    OUTLOOK_DRAFT_STEPS,
  kind: "read",
  area: "patients",
  input: draftInput,
  run: emailDraft,
};

export const saveReferralSignatureTool: ToolDef<typeof sigInput> = {
  name: "goat_save_referral_signature",
  title: "Preview Referral Signature",
  description:
    "Step 1 of 2 to save the person's Outlook \"Referral\" signature (HTML) for referral email drafts, for this login only. Saves NOTHING. " +
    "Outlook's signatures can't be read directly, so copy it from one of the person's sent referral emails (the part after the message), or ask them to paste it. Show it back and ask if it's right; only after a clear yes, call goat_confirm_referral_signature.",
  kind: "prepare",
  area: null,
  input: sigInput,
  logTitle: "Previewed Referral Signature",
  gate: referralWriteGate,
  run: prepareSig,
};

export const confirmReferralSignatureTool: ToolDef<typeof sigConfirmInput> = {
  name: "goat_confirm_referral_signature",
  title: "Save Referral Signature",
  description: "Step 2 of 2: saves exactly the signature shown by goat_save_referral_signature, for this login only. Call it ONLY after the person clearly said yes.",
  kind: "confirm",
  area: null,
  input: sigConfirmInput,
  logTitle: "Saved Referral Signature",
  gate: referralWriteGate,
  run: confirmSig,
};

/** Saving tools (need MCP_CONNECTOR_REFERRAL_WRITES_ENABLED). */
export const REFERRAL_PDF_WRITE_TOOLS: ToolDef[] = [
  makeReferralPdfTool as unknown as ToolDef,
  confirmReferralPdfTool as unknown as ToolDef,
  saveReferralSignatureTool as unknown as ToolDef,
  confirmReferralSignatureTool as unknown as ToolDef,
];
