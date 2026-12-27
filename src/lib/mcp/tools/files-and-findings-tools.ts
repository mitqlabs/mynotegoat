/**
 * G.O.A.T.+ fast-path Patient File upload and Referral Findings / Specialist
 * Recommendations tools (GOA-134).
 *
 *   goat_upload_patient_file              Step 1 of 2: preview uploading a PDF
 *                                         (or supported file) into a patient's
 *                                         Patient Files with NoteGoat's exact
 *                                         auto-naming convention. Saves NOTHING.
 *   goat_confirm_upload_patient_file      Step 2 of 2: verifies SHA-256 against
 *                                         the signed token, uploads to Storage
 *                                         (upsert off), and adds the file record
 *                                         to Patient Files with CAS.
 *   goat_update_referral_findings         Step 1 of 2: preview writing or
 *                                         appending Findings on an MRI / CT or
 *                                         X-Ray referral, or Recommendations on
 *                                         a Specialist referral. Saves NOTHING.
 *   goat_confirm_update_referral_findings Step 2 of 2: saves that exact change
 *                                         with compare-and-swap and idempotency.
 *
 * Same gates as the other G.O.A.T.+ referral saves: the server flag
 * (MCP_CONNECTOR_REFERRAL_WRITES_ENABLED), MCP_CONFIRM_SECRET, the owner's
 * "G.O.A.T.+ Write" switch, role edit access (Patient List, plus My Files for
 * uploads), and Demo-only when enabled.
 */
import { normalizeImagingFindingsText } from "@/lib/imaging-findings-text";
import { hash } from "node:crypto";
import { z } from "zod";
import { displayFileName } from "@/lib/file-display-name";
import { withCaseNumberPrefix } from "@/lib/file-naming";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { normalizeReferralList } from "@/lib/imaging-dates";
import type { PatientRecord } from "@/lib/mock-data";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { KEYS, normalizeContacts } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { patientFolderForSave,
  patientFolderIdFor, referralPdfGate, storagePathFor } from "@/lib/mcp/tools/referral-pdf-tools";
import {
  COLUMN,
  TYPE_LABEL,
  pickCase,
  pickReferral,
  referralSummary,
  referralWriteGate,
  type ReferralType,
} from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const LINK_SECONDS = 15 * 60;
/**
 * Vercel serverless request bodies cap around 4.5 MB, and base64 adds ~33%
 * overhead plus JSON framing. Capping raw uploads at 3 MB (~4 MB base64)
 * keeps requests safely inside the platform limit.
 */
export const MAX_PATIENT_FILE_BYTES = 3 * 1024 * 1024;
export const MAX_FINDINGS_TEXT_CHARS = 10_000;

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const shaHex = (bytes: Uint8Array | string) => hash("sha256", bytes, "hex");

/** Allowed MIME types and their canonical file extensions. */
export const SUPPORTED_FILE_TYPES: Record<string, { ext: string; aliases: readonly string[] }> = {
  "application/pdf": { ext: ".pdf", aliases: [".pdf"] },
  "image/jpeg": { ext: ".jpg", aliases: [".jpg", ".jpeg"] },
  "image/png": { ext: ".png", aliases: [".png"] },
  "image/webp": { ext: ".webp", aliases: [".webp"] },
  "text/plain": { ext: ".txt", aliases: [".txt"] },
  "text/csv": { ext: ".csv", aliases: [".csv"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { ext: ".docx", aliases: [".docx"] },
};

const EXT_TO_MIME: Record<string, string> = {};
for (const [mime, info] of Object.entries(SUPPORTED_FILE_TYPES)) {
  for (const ext of info.aliases) EXT_TO_MIME[ext] = mime;
}

/** Infer MIME type from explicit content_type or file_name extension; defaults to application/pdf. */
export function resolveUploadMimeType(contentType?: string, fileName?: string): { ok: true; mime: string } | { ok: false; refusal: string } {
  const explicit = contentType?.trim().toLowerCase().split(";")[0]?.trim();
  if (explicit) {
    if (explicit in SUPPORTED_FILE_TYPES) return { ok: true, mime: explicit };
    return {
      ok: false,
      refusal: "That file type (" + explicit + ") isn't supported for G.O.A.T.+ upload. Supported types: PDF, JPG, PNG, WebP, TXT, CSV, and DOCX. Nothing was saved.",
    };
  }
  const fn = fileName?.trim().toLowerCase() ?? "";
  const dot = fn.lastIndexOf(".");
  if (dot > 0 && dot < fn.length - 1) {
    const ext = fn.slice(dot);
    if (ext in EXT_TO_MIME) return { ok: true, mime: EXT_TO_MIME[ext] };
    return {
      ok: false,
      refusal: "That file extension (" + ext + ") isn't supported for G.O.A.T.+ upload. Supported types: PDF, JPG, PNG, WebP, TXT, CSV, and DOCX. Nothing was saved.",
    };
  }
  return { ok: true, mime: "application/pdf" };
}

/** Build the exact NoteGoat Patient Files filename using withCaseNumberPrefix. */
export function buildPatientUploadFileName(
  opts: { label?: string; fileName?: string; mime: string },
  patient: Pick<PatientRecord, "dateOfLoss" | "fullName" | "matrix">,
): { ok: true; fileName: string } | { ok: false; refusal: string } {
  const raw = (opts.label?.trim() || opts.fileName?.trim() || "").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/[. ]+$/g, "").trim();
  if (!raw) {
    return { ok: false, refusal: 'Give a label (like "MRI REPORT" or "X-RAY REPORT") or a file_name so NoteGoat knows what to name the file. Nothing was saved.' };
  }
  const info = SUPPORTED_FILE_TYPES[opts.mime];
  const lower = raw.toLowerCase();
  const hasAllowedExt = info ? info.aliases.some((ext) => lower.endsWith(ext)) : false;
  const withExt = hasAllowedExt || !info ? raw : raw + info.ext;
  const finalName = withCaseNumberPrefix(withExt, caseNumberOf(patient), patient.fullName);
  return { ok: true, fileName: finalName };
}

/** Decode base64 (or a data: URL) strictly into bytes. */
export function decodeFileBase64(input: string): { ok: true; bytes: Uint8Array } | { ok: false; refusal: string } {
  let clean = input.trim();
  const dataUrlMatch = /^data:[^;,]+(?:;[^;,=]+=[^;,]+)*;base64,(.+)$/i.exec(clean);
  if (dataUrlMatch) clean = dataUrlMatch[1];
  clean = clean.replace(/\s+/g, "");
  if (!clean) return { ok: false, refusal: "The file payload is empty, so nothing was saved." };
  if (clean.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    return { ok: false, refusal: "The file_base64 payload isn't valid base64, so nothing was saved." };
  }
  const bytes = Uint8Array.from(Buffer.from(clean, "base64"));
  if (bytes.byteLength === 0) return { ok: false, refusal: "The file is 0 bytes, so nothing was saved." };
  return { ok: true, bytes };
}

function validateFileBytes(bytes: Uint8Array, mime: string): string | null {
  if (bytes.byteLength <= 0) return "The file is empty (0 bytes), so nothing was saved.";
  if (bytes.byteLength > MAX_PATIENT_FILE_BYTES) {
    const mb = (bytes.byteLength / (1024 * 1024)).toFixed(2);
    return "That file is " + mb + " MB, which is over the 3 MB G.O.A.T.+ upload limit. Please upload larger files directly on the NoteGoat Patient Page. Nothing was saved.";
  }
  if (mime === "application/pdf") {
    const head = Buffer.from(bytes.subarray(0, 5)).toString("ascii");
    if (head !== "%PDF-") {
      return "That file doesn't start with a valid PDF header (%PDF-), so nothing was saved.";
    }
  }
  return null;
}

// ============================================================================
// 1. Upload file to Patient Files
// ============================================================================

const uploadPreviewInput = z.object({
  ...patientLookupShape,
  label: z
    .string()
    .max(160)
    .optional()
    .describe('Document label for NoteGoat auto-naming, e.g. "MRI REPORT", "X-RAY REPORT", "SPECIALIST VISIT NOTE". NoteGoat automatically prepends "<CASE#> <Last>, <First> - " and adds the file extension.'),
  file_name: z
    .string()
    .max(200)
    .optional()
    .describe('Optional original file name, e.g. "MRI REPORT.pdf". Used if label is omitted, and also helps infer content_type.'),
  content_type: z
    .string()
    .max(120)
    .optional()
    .describe('MIME type (defaults to inferred from file_name or "application/pdf"). Supported: application/pdf, image/jpeg, image/png, image/webp, text/plain, text/csv, docx.'),
  file_base64: z
    .string()
    .max(5_000_000)
    .optional()
    .describe("Base64-encoded file bytes (max 3 MB raw). Alternatively omit file_base64 on preview and pass file_sha256 + file_size_bytes, then pass file_base64 on confirm."),
  file_sha256: z
    .string()
    .max(64)
    .optional()
    .describe("64-character lowercase hex SHA-256 of the raw file bytes (required if file_base64 is omitted on preview)."),
  file_size_bytes: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Exact raw file size in bytes (required if file_base64 is omitted on preview; max 3,145,728 bytes / 3 MB)."),
});

interface UploadFileClaims {
  pid: string;
  fid: string;
  folderId: string;
  name: string;
  mime: string;
  sha256: string;
  size: number;
  ms: number;
}

async function prepareUploadFile(caller: McpCaller, a: z.infer<typeof uploadPreviewInput>, now: Date): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };

  const mimeRes = resolveUploadMimeType(a.content_type, a.file_name ?? a.label);
  if (!mimeRes.ok) return { ok: false, reason: "input", refusal: mimeRes.refusal };
  const mime = mimeRes.mime;

  let sha256 = "";
  let sizeBytes = 0;

  if (a.file_base64 !== undefined) {
    const dec = decodeFileBase64(a.file_base64);
    if (!dec.ok) return { ok: false, reason: "input", refusal: dec.refusal };
    const bad = validateFileBytes(dec.bytes, mime);
    if (bad) return { ok: false, reason: "input", refusal: bad };
    sha256 = shaHex(dec.bytes);
    sizeBytes = dec.bytes.byteLength;
    if (a.file_sha256 && a.file_sha256.trim().toLowerCase() !== sha256) {
      return { ok: false, reason: "input", refusal: "file_sha256 does not match the provided file_base64 bytes, so nothing was saved." };
    }
    if (a.file_size_bytes !== undefined && a.file_size_bytes !== sizeBytes) {
      return { ok: false, reason: "input", refusal: "file_size_bytes does not match the provided file_base64 bytes, so nothing was saved." };
    }
  } else {
    const givenSha = a.file_sha256?.trim().toLowerCase() ?? "";
    if (!/^[0-9a-f]{64}$/.test(givenSha)) {
      return {
        ok: false,
        reason: "input",
        refusal: "Provide either file_base64, or both file_sha256 (64 hex chars) and file_size_bytes, so NoteGoat can verify the upload on confirm. Nothing was saved.",
      };
    }
    if (typeof a.file_size_bytes !== "number" || !Number.isInteger(a.file_size_bytes) || a.file_size_bytes <= 0) {
      return {
        ok: false,
        reason: "input",
        refusal: "Provide file_size_bytes (a positive integer in bytes) alongside file_sha256. Nothing was saved.",
      };
    }
    if (a.file_size_bytes > MAX_PATIENT_FILE_BYTES) {
      const mb = (a.file_size_bytes / (1024 * 1024)).toFixed(2);
      return {
        ok: false,
        reason: "input",
        refusal: "That file is " + mb + " MB, which is over the 3 MB G.O.A.T.+ upload limit. Please upload larger files directly on the NoteGoat Patient Page. Nothing was saved.",
      };
    }
    sha256 = givenSha;
    sizeBytes = a.file_size_bytes;
  }

  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.files])]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: CANT_READ };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };
  const row = caseRes.data.row;

  const nameRes = buildPatientUploadFileName(
    { label: a.label, fileName: a.file_name, mime },
    {
      dateOfLoss: str(row.date_of_loss) || person.date_of_loss,
      fullName: str(row.full_name) || person.full_name,
      matrix: (asObj(row.matrix) as PatientRecord["matrix"]) || (person.matrix as PatientRecord["matrix"]),
    },
  );
  if (!nameRes.ok) return { ok: false, reason: "input", refusal: nameRes.refusal };
  const fileName = nameRes.fileName;

  const filesRaw = asObj(kv.get(KEYS.files));
  const folderId = patientFolderIdFor(asList(filesRaw.folders), person.id);
  const existing = asList(filesRaw.files).map(asObj).filter((f) => f.folderId === folderId && f.deleted !== true && f.name === fileName);

  const ms = now.getTime();
  const fid = "FILE-" + ms + "-" + shaHex(person.id + ":" + fileName + ":" + sha256 + ":" + ms).slice(0, 6);
  const claims: UploadFileClaims = {
    pid: person.id,
    fid,
    folderId,
    name: fileName,
    mime,
    sha256,
    size: sizeBytes,
    ms,
  };
  const token = mintConfirmToken(caller.confirmSecret, { k: "patient_file_upload", u: caller.userId, w: caller.workspaceId, p: claims }, ms);

  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        file_name: fileName,
        content_type: mime,
        size_bytes: sizeBytes,
        sha256,
        saved_to: "Patient Files",
      },
      will_save: [
        'Upload "' + displayFileName(fileName) + '" (' + sizeBytes + " bytes, " + mime + ") into " + displayName(person.full_name) + "'s Patient Files.",
      ],
      ...(existing.length
        ? { already_in_patient_files: "A file with this exact name is already in Patient Files. Saving again adds a second copy; ask the person if they still want it." }
        : {}),
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Tell the person in plain words which file will be saved into Patient Files and its exact name, and ask if that's right. Only after a clear yes, call goat_confirm_upload_patient_file with this confirm_token unchanged and file_base64.",
    },
  };
}

const confirmUploadInput = z.object({
  confirm_token: z.string().min(10).max(20_000).describe("The confirm_token from goat_upload_patient_file, unchanged."),
  file_base64: z.string().min(1).max(5_000_000).describe("Base64-encoded bytes of the exact previewed file (SHA-256 and byte length must match the preview)."),
});

async function confirmUploadFile(caller: McpCaller, a: z.infer<typeof confirmUploadInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<UploadFileClaims>(
    caller.confirmSecret,
    a.confirm_token,
    { k: "patient_file_upload", u: caller.userId, w: caller.workspaceId },
    now.getTime(),
  );
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const c = check.claims.p;

  const dec = decodeFileBase64(a.file_base64);
  if (!dec.ok) return { ok: false, reason: "input", refusal: dec.refusal };
  const bad = validateFileBytes(dec.bytes, c.mime);
  if (bad) return { ok: false, reason: "input", refusal: bad };
  if (dec.bytes.byteLength !== c.size || shaHex(dec.bytes) !== c.sha256) {
    return {
      ok: false,
      reason: "conflict",
      refusal: "The file bytes don't match the previewed file (SHA-256 or size mismatch), so nothing was saved. Ask for a new preview.",
    };
  }

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === c.pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const storagePath = storagePathFor(caller.userId, c.folderId, c.name, c.ms);

  const firstSnap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
  if (!firstSnap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const already = asList(asObj(firstSnap.data.value).files).map(asObj).find((f) => f.id === c.fid);

  if (!already) {
    const up = await caller.files.uploadPdf(storagePath, dec.bytes, c.mime);
    if (!up.ok && !/exist/i.test(up.error)) {
      return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't upload that file to Storage just now. Nothing was saved. Please try again." };
    }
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
      const record = {
        id: c.fid,
        folderId: c.folderId,
        name: c.name,
        storagePath,
        mimeType: c.mime,
        sizeBytes: c.size,
        createdAt: stamp,
        updatedAt: stamp,
      };
      const placed = patientFolderForSave(asList(raw.folders), person, c.folderId, stamp);
      const next = { ...raw, folders: placed.folders, files: [...files, { ...record, folderId: placed.folderId }] };
      const saved = await caller.files.kvReplace(caller.workspaceId, KEYS.files, next, snap.updatedAt);
      if (saved.ok) listed = true;
      else if (!saved.conflict) break;
    }
    if (!listed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "G.O.A.T.+ uploaded the file but couldn't list it in Patient Files (someone was changing files at the same moment). Ask the person to try again in a minute.",
      };
    }
  }

  const link = await caller.files.signedUrl(storagePath, LINK_SECONDS, c.name);
  return {
    ok: true,
    recordId: c.fid,
    repeat: Boolean(already),
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      ...(already ? { already_saved: true } : {}),
      summary: already
        ? "That file was already uploaded from this preview. Nothing new was added."
        : 'Saved "' + displayFileName(c.name) + '" in ' + displayName(person.full_name) + "'s Patient Files.",
      file: {
        file_id: c.fid,
        file_name: c.name,
        content_type: c.mime,
        size_bytes: c.size,
        sha256: c.sha256,
        saved_to: "Patient Files",
        download_url: link ?? "",
        link_expires_in_minutes: link ? LINK_SECONDS / 60 : 0,
      },
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ============================================================================
// 2. Save/update Referral Findings (MRI/CT, X-Ray) & Specialist Recommendations
// ============================================================================

type FindingsField = "findings" | "recommendations";
type UpdateMode = "replace" | "append";

function fieldForType(type: ReferralType): FindingsField {
  return type === "specialist" ? "recommendations" : "findings";
}

function fieldLabelFor(field: FindingsField): string {
  return field === "recommendations" ? "Recommendations" : "Findings";
}

function entryContactName(type: ReferralType, e: Record<string, unknown>): string {
  return type === "specialist" ? str(e.specialist) : str(e.center);
}

const updateFindingsInput = z.object({
  ...patientLookupShape,
  type: z.enum(["specialist", "mri_ct", "xray"]).describe('Referral type: "mri_ct" or "xray" (updates Findings), or "specialist" (updates Recommendations).'),
  referral_id: z.string().max(80).optional().describe("The referral's id, if known (e.g. from goat_case_read)."),
  contact: z.string().max(160).optional().describe("Otherwise: the specialist or imaging center on the referral (Contacts id or name), to find it."),
  current_sent_date: z.string().max(20).optional().describe("Optional: the referral's current Sent Date, to tell apart several referrals to the same contact."),
  text: z.string().max(MAX_FINDINGS_TEXT_CHARS).optional().describe("The Findings text (for mri_ct / xray) or Recommendations text (for specialist)."),
  findings: z.string().max(MAX_FINDINGS_TEXT_CHARS).optional().describe("Alias for text when updating Findings on an mri_ct or xray referral."),
  recommendations: z.string().max(MAX_FINDINGS_TEXT_CHARS).optional().describe("Alias for text when updating Recommendations on a specialist referral."),
  mode: z.enum(["replace", "append"]).optional().describe('"replace" (default) replaces the text; "append" adds after existing text with a blank line (\n\n) separator.'),
});

interface UpdateFindingsClaims {
  pid: string;
  type: ReferralType;
  rid: string;
  field: FindingsField;
  mode: UpdateMode;
  from: string;
  to: string;
}

async function prepareUpdateFindings(caller: McpCaller, a: z.infer<typeof updateFindingsInput>, now: Date): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };

  const field = fieldForType(a.type);
  const label = fieldLabelFor(field);
  const mode: UpdateMode = a.mode ?? "replace";

  const rawIncoming = a.text ?? (field === "recommendations" ? a.recommendations ?? a.findings : a.findings ?? a.recommendations);
  if (rawIncoming === undefined) {
    return {
      ok: false,
      reason: "input",
      refusal: "Provide text (or " + field + ") for the " + label + " update. Nothing was saved.",
    };
  }
  // IMG-01 / IMG-02: imaging findings are never saved in ALL CAPS or under long "MRI OF..." headers.
  const incoming = field === "findings" && a.type !== "specialist" ? normalizeImagingFindingsText(rawIncoming.trim()) : rawIncoming.trim();
  if (mode === "append" && !incoming) {
    return { ok: false, reason: "input", refusal: "Nothing to append: the new " + label + " text is blank. Nothing was saved." };
  }

  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts])]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: CANT_READ };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };

  const today = isoDateInZone(now, caller.timezone);
  const rp = pickReferral(a.type, asList(caseRes.data.row[COLUMN[a.type]]), a, normalizeContacts(kv.get(KEYS.contacts)), today);
  if (!rp.ok) return { ok: true, data: rp.data };
  const entry = rp.entry;

  const from = str(entry[field]).trim();
  const to = mode === "append" ? (from ? from + "\n\n" + incoming : incoming) : incoming;
  if (to.length > MAX_FINDINGS_TEXT_CHARS) {
    return {
      ok: false,
      reason: "input",
      refusal: "The resulting " + label + " text would be " + to.length + " characters (max " + MAX_FINDINGS_TEXT_CHARS + "). Nothing was saved.",
    };
  }
  if (from === to) {
    return {
      ok: true,
      data: {
        no_change: true,
        message: "That referral's " + label + " already matches. Nothing to change.",
        referral: referralSummary(a.type, entry),
        field,
        nothing_saved: true,
      },
    };
  }

  const warnings: string[] = [];
  if (mode === "replace" && from && to) {
    warnings.push("This will overwrite existing " + label + " on this referral.");
  } else if (mode === "replace" && from && !to) {
    warnings.push("This will clear the existing " + label + " on this referral.");
  }
  if (a.type === "specialist" && a.findings !== undefined && a.text === undefined && a.recommendations === undefined) {
    warnings.push("Specialist referrals store Recommendations (not Findings), so this will update Recommendations.");
  }

  const claims: UpdateFindingsClaims = {
    pid: person.id,
    type: a.type,
    rid: str(entry.id),
    field,
    mode,
    from,
    to,
  };
  const token = mintConfirmToken(caller.confirmSecret, { k: "referral_findings", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const contactName = entryContactName(a.type, entry);

  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        referral_type: a.type,
        referral: referralSummary(a.type, entry),
        field,
        mode,
        before: from,
        after: to,
      },
      will_save: [
        (mode === "append" ? "Append to " : to ? "Update " : "Clear ") +
          label +
          " on " +
          displayName(person.full_name) +
          "'s " +
          TYPE_LABEL[a.type] +
          " referral (" +
          contactName +
          "). Nothing else on the referral changes.",
      ],
      warnings,
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Show the before and after " + label + " to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_findings with this confirm_token unchanged.",
    },
  };
}

const confirmFindingsInput = z.object({
  confirm_token: z.string().min(10).max(40_000).describe("The confirm_token from goat_update_referral_findings, unchanged."),
});

async function confirmUpdateFindings(caller: McpCaller, a: z.infer<typeof confirmFindingsInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<UpdateFindingsClaims>(
    caller.confirmSecret,
    a.confirm_token,
    { k: "referral_findings", u: caller.userId, w: caller.workspaceId },
    now.getTime(),
  );
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, type, rid, field, from, to } = check.claims.p;
  const label = fieldLabelFor(field);

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const ws = caller.workspaceId;
  const today = isoDateInZone(now, caller.timezone);
  let contactName = "";
  let saved = false;
  let repeat = false;

  for (let i = 0; i < SAVE_TRIES; i += 1) {
    const cur = await caller.referrals.caseForUpdate(ws, pid);
    if (!cur.ok) return { ok: false, reason: "error", refusal: CANT_READ };
    if (!cur.data) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };
    const list = asList(cur.data.row[COLUMN[type]]);
    const idx = list.findIndex((r) => str(asObj(r).id) === rid);
    if (idx < 0) return { ok: false, reason: "conflict", refusal: "That referral isn't on the case anymore, so nothing was saved." };
    const entry = asObj(list[idx]);
    contactName = entryContactName(type, entry);
    const currentText = str(entry[field]).trim();
    if (currentText === to) {
      saved = true;
      repeat = true;
      break;
    }
    if (currentText !== from) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "That referral's " + label + " was changed since the preview, so nothing was saved. Ask for a new preview.",
      };
    }
    const next = list.map((r, j) => (j === idx ? { ...entry, [field]: to } : r));
    const res = await caller.referrals.updateCaseReferrals(ws, pid, cur.data.updatedAt, {
      column: COLUMN[type],
      referrals: normalizeReferralList(next as object[]),
      matrix: asObj(cur.data.row.matrix),
      last_update: today,
    });
    if (res.ok) {
      saved = true;
      break;
    }
    if (!res.conflict) {
      return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save that right now. Nothing was saved. Please try again." };
    }
  }

  if (!saved) {
    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone else was editing this case at the same moment, so nothing was saved. Ask the person to try again in a minute.",
    };
  }

  return {
    ok: true,
    recordId: rid,
    repeat,
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      ...(repeat ? { already_saved: true } : {}),
      summary: repeat
        ? "That referral's " + label + " was already saved from this preview. Nothing new was changed."
        : "Updated " + label + " on " + displayName(person.full_name) + "'s " + TYPE_LABEL[type] + " referral (" + contactName + ").",
      referral_id: rid,
      referral_type: type,
      field,
      [field]: to,
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ============================================================================
// Tool definitions
// ============================================================================

export const uploadPatientFileTool: ToolDef<typeof uploadPreviewInput> = {
  name: "goat_upload_patient_file",
  title: "Preview Patient File Upload",
  description:
    "Step 1 of 2 to upload a PDF (or supported file) into a patient's Patient Files using NoteGoat's automatic naming convention " +
    '("<CASE#> <Last>, <First> - <label>.<ext>", e.g. "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf" or "X-RAY REPORT.pdf"). ' +
    "Saves NOTHING. Pass either file_base64 (max 3 MB raw) or file_sha256 + file_size_bytes. " +
    "Read the preview and exact file name back to the person and ask if it's right. Only after a clear yes, call goat_confirm_upload_patient_file with the confirm_token unchanged and file_base64.",
  kind: "prepare",
  area: "myFiles",
  input: uploadPreviewInput,
  logTitle: "Previewed Patient File Upload",
  gate: referralPdfGate,
  run: prepareUploadFile,
};

export const confirmUploadPatientFileTool: ToolDef<typeof confirmUploadInput> = {
  name: "goat_confirm_upload_patient_file",
  title: "Upload Patient File",
  description:
    "Step 2 of 2: uploads the exact file previewed by goat_upload_patient_file into the patient's Patient Files. " +
    "Call ONLY after you read the preview back and the person clearly said yes. Verifies SHA-256 against the signed confirm_token, never overwrites existing storage objects, and confirming twice adds nothing.",
  kind: "confirm",
  area: "myFiles",
  input: confirmUploadInput,
  logTitle: "Uploaded Patient File",
  gate: referralPdfGate,
  run: confirmUploadFile,
};

export const updateReferralFindingsTool: ToolDef<typeof updateFindingsInput> = {
  name: "goat_update_referral_findings",
  title: "Preview Referral Findings",
  description:
    "Step 1 of 2 to save or append Findings on an existing MRI / CT or X-Ray referral, or Recommendations on an existing Specialist referral. " +
    "Saves NOTHING. Find the referral by referral_id, or by contact (and current_sent_date if needed). If more than one referral matches, returns them and saves nothing. " +
    'Use mode "replace" (default) or "append" (adds with a blank line separator). ' +
    "Show the before and after text to the person and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_findings with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: updateFindingsInput,
  logTitle: "Previewed Referral Findings",
  gate: referralWriteGate,
  run: prepareUpdateFindings,
};

export const confirmUpdateReferralFindingsTool: ToolDef<typeof confirmFindingsInput> = {
  name: "goat_confirm_update_referral_findings",
  title: "Save Referral Findings",
  description:
    "Step 2 of 2: saves exactly the Findings (for MRI / CT or X-Ray) or Recommendations (for Specialist) change shown by goat_update_referral_findings. " +
    "Call ONLY after you read that preview back and the person clearly said yes. Refuses if the text changed since preview; confirming twice is idempotent.",
  kind: "confirm",
  area: "patients",
  input: confirmFindingsInput,
  logTitle: "Updated Referral Findings",
  gate: referralWriteGate,
  run: confirmUpdateFindings,
};

export const FILES_AND_FINDINGS_WRITE_TOOLS: ToolDef[] = [
  uploadPatientFileTool as unknown as ToolDef,
  confirmUploadPatientFileTool as unknown as ToolDef,
  updateReferralFindingsTool as unknown as ToolDef,
  confirmUpdateReferralFindingsTool as unknown as ToolDef,
];
