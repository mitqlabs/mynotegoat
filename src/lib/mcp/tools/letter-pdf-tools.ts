/**
 * G.O.A.T.+ Letter Templates (Document Templates → Letter / Note, e.g. Subpoena Invoice).
 *
 *   goat_list_letter_templates   READ-ONLY: the office's Letter Templates, with
 *                                font, header and the [[prompt]] boxes each one
 *                                asks for (e.g. "Work Order Number").
 *   goat_make_letter_pdf         Step 1 of 2: makes the real Letter Template PDF
 *                                (the same document the case page's Generate PDF
 *                                prints) and returns it. Saves NOTHING. When
 *                                save_to_patient_files isn't false, also returns a
 *                                confirm_token for step 2.
 *   goat_confirm_letter_pdf      Step 2 of 2: saves that exact PDF into the
 *                                patient's Patient Files and returns it again
 *                                (base64 + 15-minute download link).
 *
 * Same flow as goat_generate_report_pdf → goat_confirm_save_report_pdf, and the
 * same gates as the referral / report PDF saves.
 */
import { hash } from "node:crypto";
import { z } from "zod";
import {
  collectDocumentTemplatePromptIds,
  documentFontOptions,
  humanizeTemplatePromptId,
  normalizeDocumentTemplateLibrary,
  renderDocumentTemplate,
  type DocumentTemplate,
  type DocumentTemplateLibrary,
} from "@/lib/document-templates";
import { displayFileName } from "@/lib/file-display-name";
import { normalizeMaritalStatus } from "@/lib/marital-status";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { buildPrintableDocumentHtml } from "@/lib/printable-document";
import {

  buildDocumentTitle,
  caseDocValuesFromRow,
  type CaseRowForDocs,
} from "@/lib/referral-document";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { renderReferralPdf, type PdfRenderer } from "@/lib/mcp/pdf-render";
import { KEYS } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { OFFICE_SETTINGS_KEY } from "@/lib/mcp/session";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import {
  DOCUMENT_TEMPLATES_KEY,
  patientFileNameFor,
  patientFolderForSave,
  patientFolderIdFor,
  referralPdfGate,
  storagePathFor,
} from "@/lib/mcp/tools/referral-pdf-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";
import { normalizeContactDirectory } from "@/lib/contact-directory";

const SAVE_TRIES = 3;
const LINK_SECONDS = 15 * 60;
const MAX_INLINE_PDF_BYTES = 750 * 1024;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

/** Tests swap the printer; the server uses headless Chromium (same as the referral PDF). */
let printer: PdfRenderer = renderReferralPdf;
export function setLetterPdfRendererForTests(next: PdfRenderer | null) {
  printer = next ?? renderReferralPdf;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const sha = (s: string) => hash("sha256", s, "hex");

function estimatePdfPageCount(bytes: Uint8Array): number {
  const text = Buffer.from(bytes).toString("latin1");
  const m = /\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/.exec(text);
  if (m) return Number(m[1]);
  return Math.max(1, (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length);
}

function fontLabel(value: string): string {
  return documentFontOptions.find((f) => f.value === value)?.label ?? value;
}

/** Letters the case page's Letters dropdown offers: active ones, or all when none is active. */
export function availableLetterTemplates(library: DocumentTemplateLibrary): DocumentTemplate[] {
  const letters = library.templates.filter((t) => t.scope === "generalLetter");
  const active = letters.filter((t) => t.active);
  return active.length ? active : letters;
}

function promptFields(template: DocumentTemplate, library: DocumentTemplateLibrary) {
  const headerBody = library.header.active ? library.header.body : "";
  return collectDocumentTemplatePromptIds(template.body, headerBody).map((id) => ({ id, label: humanizeTemplatePromptId(id) }));
}

// ---- goat_list_letter_templates ---------------------------------------------------

const listInput = z.object({
  include_inactive: z.boolean().optional().describe("Also list inactive Letter Templates (default false, like the case page's Letters dropdown)."),
});

async function listLetters(caller: McpCaller, a: z.infer<typeof listInput>): Promise<ToolResult> {
  const kv = await loadKv(caller, [DOCUMENT_TEMPLATES_KEY]);
  if (!kv) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't read NoteGoat just now. Please try again." };
  const library = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const available = new Set(availableLetterTemplates(library).map((t) => t.id));
  const letters = library.templates.filter((t) => t.scope === "generalLetter" && (a.include_inactive || available.has(t.id)));
  return {
    ok: true,
    data: {
      letter_templates: letters.map((t) => ({
        id: t.id,
        name: t.name,
        font: fontLabel(t.fontFamily),
        active: t.active,
        available_on_case_page: available.has(t.id),
        include_header: library.header.active,
        include_logo: library.header.active ? library.header.showOfficeLogo : t.showOfficeLogo,
        prompt_fields: promptFields(t, library),
      })),
      count: letters.length,
      header: { active: library.header.active, font: fontLabel(library.header.fontFamily), show_office_logo: library.header.showOfficeLogo },
      ...(letters.length ? {} : { note: "This office has no Letter Templates yet (Settings → Templates → Letter / Note)." }),
      how_to_use:
        "To make one, call goat_make_letter_pdf with the patient and template_id or template_name, plus prompts for every prompt_fields entry (ask the person for each; pass \"\" only if they want it blank).",
    },
  };
}

export const listLetterTemplatesTool: ToolDef<typeof listInput> = {
  name: "goat_list_letter_templates",
  title: "List Letter Templates",
  description:
    "READ-ONLY. Lists the office's Letter Templates (Document Templates → Letter / Note, e.g. Subpoena Invoice): id, name, font, active, header/logo, and prompt_fields (the fill-in boxes Generate PDF asks for, e.g. \"Work Order Number\"). Changes nothing.",
  kind: "read",
  area: "patients",
  input: listInput,
  run: listLetters,
};

// ---- Building the letter ----------------------------------------------------------

const promptMap = z.record(z.string().max(80), z.string().max(4000));

const makeInput = z.object({
  ...patientLookupShape,
  template_id: z.string().max(120).optional().describe("The Letter Template id (from goat_list_letter_templates)."),
  template_name: z.string().max(160).optional().describe("Otherwise the Letter Template name, e.g. \"Subpoena Invoice\" (case and punctuation don't matter)."),
  prompts: promptMap.optional().describe("Answers to the template's fill-in boxes, keyed by prompt id or label (e.g. {\"Work Order Number\": \"12345\"}). Pass \"\" to leave one blank on purpose."),
  prompt_values: promptMap.optional().describe("Same as prompts."),
  prompt_answers: promptMap.optional().describe("Same as prompts."),
  date: z.string().max(20).optional().describe("Optional date printed for {{TODAY_DATE}} (MM/DD/YYYY or YYYY-MM-DD). Omit for today in the office timezone."),
  save_to_patient_files: z.boolean().optional().describe("Whether to prepare a confirm_token for saving the PDF to Patient Files (default true)."),
});

type MakeArgs = z.infer<typeof makeInput>;

/** Letters/digits only, lower case: "Work_Order Number?" → "workordernumber". */
const looseKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const looseName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

interface BuiltLetter {
  person: PatientRowLite;
  template: DocumentTemplate;
  title: string;
  html: string;
  fileName: string;
  folderId: string;
  existing: Record<string, unknown>[];
  answers: Record<string, string>;
  applied: { id: string; label: string; value: string }[];
  todayUs: string;
}

type BuildResult = { ok: true; built: BuiltLetter } | { ok: false; result: ToolResult };

function pickTemplate(library: DocumentTemplateLibrary, a: { template_id?: string; template_name?: string }):
  | { template: DocumentTemplate }
  | { result: ToolResult } {
  const all = library.templates.filter((t) => t.scope === "generalLetter");
  const avail = availableLetterTemplates(library);
  const list = avail.map((t) => ({ id: t.id, name: t.name }));
  if (!all.length) {
    return { result: { ok: false, reason: "other", refusal: "This office has no Letter Templates (Settings → Templates → Letter / Note), so there's no letter PDF to make. Nothing was saved." } };
  }
  const id = (a.template_id ?? "").trim();
  if (id) {
    const t = all.find((x) => x.id === id);
    if (t) return { template: t };
    return { result: { ok: true, data: { needs_choice: true, question: "No Letter Template has that id. Ask which Letter Template to use.", letter_templates: list, nothing_saved: true } } };
  }
  const name = (a.template_name ?? "").trim();
  if (!name) {
    if (avail.length === 1) return { template: avail[0] };
    return { result: { ok: true, data: { needs_choice: true, question: "Which Letter Template should be made? Ask the person.", letter_templates: list, nothing_saved: true } } };
  }
  const want = looseName(name);
  let hits = all.filter((t) => looseName(t.name) === want);
  if (!hits.length) hits = all.filter((t) => looseName(t.name).includes(want));
  if (hits.length > 1) {
    const act = hits.filter((t) => avail.includes(t));
    if (act.length === 1) hits = act;
  }
  if (hits.length === 1) return { template: hits[0] };
  return {
    result: {
      ok: true,
      data: {
        needs_choice: true,
        question: (hits.length ? "More than one Letter Template matched \"" + name + "\"." : "No Letter Template matched \"" + name + "\".") + " Ask which Letter Template to use.",
        letter_templates: hits.length ? hits.map((t) => ({ id: t.id, name: t.name })) : list,
        nothing_saved: true,
      },
    },
  };
}

async function buildLetter(caller: McpCaller, a: MakeArgs, now: Date): Promise<BuildResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, result: { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." } };
  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts, KEYS.files, OFFICE_SETTINGS_KEY, DOCUMENT_TEMPLATES_KEY])]);
  if (!patients || !kv) return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return { ok: false, result: picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked };
  const person = picked.patient;

  const library = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const tp = pickTemplate(library, a);
  if (!("template" in tp)) return { ok: false, result: tp.result };
  const template = tp.template;

  // Full saved case row (includes marital_status), like the referral PDF.
  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  if (!caseRes.data) return { ok: false, result: { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." } };
  const row = caseRes.data.row;

  const today = isoDateInZone(now, caller.timezone);
  let dateIso = today;
  if (a.date && a.date.trim()) {
    const parsed = parseDateInput(a.date, today);
    if (!parsed) return { ok: false, result: { ok: false, reason: "input", refusal: "The date must be MM/DD/YYYY or YYYY-MM-DD. Nothing was saved." } };
    dateIso = parsed;
  }
  const todayUs = usDate(dateIso);

  // Prompts: match by id or humanized label, forgiving case/punctuation.
  const fields = promptFields(template, library);
  const given = { ...(a.prompt_answers ?? {}), ...(a.prompt_values ?? {}), ...(a.prompts ?? {}) };
  const givenKeys = Object.keys(given);
  const answers: Record<string, string> = {};
  const applied: BuiltLetter["applied"] = [];
  const missing: typeof fields = [];
  for (const f of fields) {
    const keys = [f.id.toLowerCase(), looseKey(f.id), looseKey(f.label)];
    const hit = givenKeys.find((k) => keys.includes(k.trim().toLowerCase())) ?? givenKeys.find((k) => keys.includes(looseKey(k)));
    if (hit === undefined) {
      missing.push(f);
      continue;
    }
    answers[f.id] = given[hit];
    applied.push({ id: f.id, label: f.label, value: given[hit] });
  }
  if (missing.length) {
    return {
      ok: false,
      result: {
        ok: true,
        about: { id: person.id, name: person.full_name },
        data: {
          needs_answers: true,
          template: { id: template.id, name: template.name },
          question:
            "The " + template.name + " template asks for " + missing.map((m) => "\"" + m.label + "\"").join(", ") +
            " before the PDF can be made, just like Generate PDF does. Ask the person for " + (missing.length === 1 ? "it" : "them") +
            ", then call goat_make_letter_pdf again with prompts. Nothing was saved.",
          missing_prompts: missing,
          prompt_fields: fields,
          nothing_saved: true,
        },
      },
    };
  }

  const contacts = normalizeContactDirectory(kv.get(KEYS.contacts));
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const values = caseDocValuesFromRow({ ...(row as CaseRowForDocs), marital_status: normalizeMaritalStatus(row.marital_status) ?? "" }, contacts, todayUs, office);
  // Same as the case page's Generate PDF for a letter.
  const context: Record<string, string> = { ...values.common };
  const promptAnswers = fields.length ? answers : undefined;
  const renderedHeader = library.header.active ? renderDocumentTemplate(library.header.body, context, undefined, promptAnswers) : "";
  const renderedBody = renderDocumentTemplate(template.body, context, undefined, promptAnswers);
  const title = buildDocumentTitle(values.caseNumber, values.lastName, values.firstName, template.name);
  const html = buildPrintableDocumentHtml({
    title,
    headerHtml: renderedHeader,
    bodyHtml: renderedBody,
    headerFontFamily: library.header.fontFamily,
    fontFamily: template.fontFamily,
    includeLogo: library.header.active ? library.header.showOfficeLogo : template.showOfficeLogo,
    logoDataUrl: office.logoDataUrl,
  });

  const filesRaw = asObj(kv.get(KEYS.files));
  const folderId = patientFolderIdFor(asList(filesRaw.folders), person.id);
  const fileName = patientFileNameFor(title, {
    dateOfLoss: str(row.date_of_loss),
    fullName: str(row.full_name),
    matrix: asObj(row.matrix) as never,
  });
  const existing = asList(filesRaw.files).map(asObj).filter((f) => f.folderId === folderId && f.deleted !== true && f.name === fileName);
  return { ok: true, built: { person, template, title, html, fileName, folderId, existing, answers, applied, todayUs } };
}

// ---- goat_make_letter_pdf (Step 1) ------------------------------------------------

interface LetterClaims {
  pid: string;
  tid: string;
  answers: Record<string, string>;
  date: string;
  h: string;
  name: string;
  fid: string;
  ms: number;
}

function pdfPayload(b: { fileName: string }, bytes: Uint8Array, savedTo: string | null, link?: string | null) {
  const inline = bytes.byteLength <= MAX_INLINE_PDF_BYTES;
  return {
    file_name: b.fileName,
    display_name: displayFileName(b.fileName),
    content_type: "application/pdf",
    page_count: estimatePdfPageCount(bytes),
    size_bytes: bytes.byteLength,
    sha256: hash("sha256", bytes, "hex"),
    saved_to: savedTo,
    ...(link !== undefined ? { download_url: link ?? "", link_expires_in_minutes: link ? LINK_SECONDS / 60 : 0 } : {}),
    ...(inline ? { pdf_base64: Buffer.from(bytes).toString("base64") } : { pdf_base64_omitted: "Too large to send inline; save it to Patient Files to get a 15-minute download_url." }),
  };
}

async function makeLetter(caller: McpCaller, a: MakeArgs, now: Date): Promise<ToolResult> {
  const res = await buildLetter(caller, a, now);
  if (!res.ok) return res.result;
  const b = res.built;
  let bytes: Uint8Array;
  try {
    bytes = await printer(b.html);
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't make the letter PDF just now. Nothing was saved. Please try again, or use Generate PDF on the patient page." };
  }
  const saveToFiles = a.save_to_patient_files !== false;
  let confirmToken: string | undefined;
  if (saveToFiles) {
    if (!caller.confirmSecret) return { ok: false, reason: "other", refusal: "This server isn't configured to confirm letter saves yet. Nothing was saved." };
    const ms = now.getTime();
    const claims: LetterClaims = {
      pid: b.person.id,
      tid: b.template.id,
      answers: b.answers,
      date: b.todayUs,
      h: sha(b.title + "\n" + b.html),
      name: b.fileName,
      fid: "FILE-LTR-" + sha(b.person.id + "|" + b.template.id + "|" + b.fileName + "|" + ms).slice(0, 14),
      ms,
    };
    confirmToken = mintConfirmToken(caller.confirmSecret, { k: "letter_pdf", u: caller.userId, w: caller.workspaceId, p: claims }, ms);
  }
  return {
    ok: true,
    about: { id: b.person.id, name: b.person.full_name },
    data: {
      preview: true,
      saved: false,
      summary:
        "Made the " + b.template.name + " PDF (\"" + displayFileName(b.fileName) + "\") for " + displayName(b.person.full_name) +
        " — the same PDF the case page's Generate PDF makes. Nothing has been saved or sent.",
      patient: patientSummary(caller, b.person),
      template: { id: b.template.id, name: b.template.name },
      date_printed: b.todayUs,
      prompt_answers_applied: b.applied,
      letter_pdf: pdfPayload(b, bytes, null),
      ...(b.existing.length && saveToFiles
        ? { already_in_patient_files: "A file with this exact name is already in Patient Files. Saving again adds a second copy; ask the person if they still want it." }
        : {}),
      ...(confirmToken ? { confirm_token: confirmToken, expires_in_minutes: CONFIRM_TTL_MS / 60000 } : {}),
      next_step: confirmToken
        ? "The PDF is ready to attach (pdf_base64). To also save it in Patient Files, tell the person which PDF and where, and only after a clear yes call goat_confirm_letter_pdf with this confirm_token unchanged."
        : "The PDF is ready to attach (pdf_base64). It won't be saved to Patient Files (save_to_patient_files was false).",
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ---- goat_confirm_letter_pdf (Step 2) ---------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(60000).describe("The confirm_token from goat_make_letter_pdf, unchanged."),
});

async function confirmLetter(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<LetterClaims>(caller.confirmSecret, a.confirm_token, { k: "letter_pdf", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const c = check.claims.p;
  const res = await buildLetter(caller, { patient: c.pid, template_id: c.tid, prompts: c.answers, date: c.date }, new Date(check.claims.iat));
  if (!res.ok) return res.result.ok ? { ok: false, reason: "conflict", refusal: "The case or the template changed since the preview, so nothing was saved. Ask for a new preview." } : res.result;
  const b = res.built;
  if (sha(b.title + "\n" + b.html) !== c.h || b.fileName !== c.name) {
    return { ok: false, reason: "conflict", refusal: "The case or the Letter Template changed since the preview, so the PDF would not match it. Nothing was saved. Ask for a new preview." };
  }
  const storagePath = storagePathFor(caller.userId, b.folderId, b.fileName, c.ms);
  const firstSnap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
  if (!firstSnap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const already = asList(asObj(firstSnap.data.value).files).map(asObj).find((f) => str(f.id) === c.fid);

  let bytes: Uint8Array;
  try {
    bytes = await printer(b.html);
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't make the letter PDF just now. Nothing was saved. Please try again." };
  }

  if (!already) {
    const up = await caller.files.uploadPdf(storagePath, bytes);
    if (!up.ok && !/exist/i.test(up.error)) {
      return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the letter PDF to Patient Files just now. Nothing was saved. Please try again." };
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
      if (files.map(asObj).some((f) => str(f.id) === c.fid)) {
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
      return { ok: false, reason: "conflict", refusal: "G.O.A.T.+ made the PDF but couldn't list it in Patient Files (someone was changing files at the same moment). Ask the person to try again in a minute." };
    }
  }
  const link = await caller.files.signedUrl(storagePath, LINK_SECONDS, b.fileName);
  return {
    ok: true,
    recordId: c.fid,
    repeat: Boolean(already),
    about: { id: b.person.id, name: b.person.full_name },
    data: {
      saved: true,
      summary: (already ? "Already saved \"" : "Saved \"") + displayFileName(b.fileName) + "\" in " + displayName(b.person.full_name) + "'s Patient Files.",
      letter_pdf: pdfPayload(b, bytes, "Patient Files", link),
      nothing_sent: NOTHING_SENT,
    },
  };
}

export const makeLetterPdfTool: ToolDef<typeof makeInput> = {
  name: "goat_make_letter_pdf",
  title: "Make Letter Template PDF",
  description:
    "Step 1 of 2: makes a Letter Template PDF (e.g. Subpoena Invoice) for one patient — the exact PDF the case page's Generate PDF prints (same template, tokens, fill-in boxes, header/logo, fonts and file name) — and returns it (pdf_base64) to attach or email. Saves NOTHING. " +
    "Pass template_id or template_name, and prompts for every fill-in box (see goat_list_letter_templates); if one is missing it returns needs_answers with the labels to ask about. Optional date for {{TODAY_DATE}}. " +
    "Unless save_to_patient_files is false, returns a confirm_token: only after a clear yes call goat_confirm_letter_pdf to save it in Patient Files.",
  kind: "prepare",
  area: "patients",
  heavy: true,
  input: makeInput,
  logTitle: "Made Letter PDF",
  gate: referralPdfGate,
  run: makeLetter,
};

export const confirmLetterPdfTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_letter_pdf",
  title: "Save Letter PDF to Patient Files",
  description: "Step 2 of 2: saves the exact Letter Template PDF made by goat_make_letter_pdf into the patient's Patient Files, and returns it (base64 + 15-minute download link). Call ONLY after the person clearly said yes. Sends nothing.",
  kind: "confirm",
  area: "patients",
  heavy: true,
  input: confirmInput,
  logTitle: "Saved Letter PDF",
  gate: referralPdfGate,
  run: confirmLetter,
};

/** Letter PDF write tools (gated by MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + G.O.A.T.+ Write). */
export const LETTER_PDF_WRITE_TOOLS: ToolDef[] = [makeLetterPdfTool as unknown as ToolDef, confirmLetterPdfTool as unknown as ToolDef];
