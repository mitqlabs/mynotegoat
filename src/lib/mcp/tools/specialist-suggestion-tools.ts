/**
 * G.O.A.T.+ fast-path Specialist G.O.A.T. Suggestion tools (GOA-137).
 *
 *   goat_apply_specialist_suggestion          Step 1 of 2: reads an uploaded
 *                                             specialist report PDF from Patient
 *                                             Files, runs NoteGoat's exact
 *                                             built-in G.O.A.T. Suggestion
 *                                             (specialistRecsSuggestion), and
 *                                             previews applying it to the
 *                                             Specialist referral's
 *                                             Recommendations (matching the UI's
 *                                             "Use" button). Saves NOTHING.
 *   goat_confirm_apply_specialist_suggestion  Step 2 of 2: saves that exact
 *                                             Recommendations change with
 *                                             compare-and-swap and idempotency.
 *
 * Zero AI calls: reuses the exact same deterministic parser & formatter as the
 * NoteGoat UI (src/lib/specialist-recs-suggestion.ts, src/lib/goat-docs.ts,
 * src/lib/goat-recs.ts). Same gates as the other G.O.A.T.+ referral saves.
 */
import { z } from "zod";
import { GOAT_ANSWER_PREFS_KEY, normalizeGoatAnswerPrefs, recFormatFromPrefs } from "@/lib/goat-answer-prefs";
import { goatPeople } from "@/lib/goat-context";
import { isImagingFileName, type GoatFile } from "@/lib/goat-docs";
import { GOAT_TERMS_STORAGE_KEY, normalizeGoatTermGroups } from "@/lib/goat-terms";
import { normalizeReferralList } from "@/lib/imaging-dates";
import { applyRecsSuggestion, specialistRecsSuggestion } from "@/lib/specialist-recs-suggestion";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import {
  extractPdfPagesFromBytes,
  isReadableMeta,
  readPatientFileForGoat,
  type PatientFileMeta,
  type PdfExtractor,
} from "@/lib/mcp/pdf-text";
import { KEYS, normalizeContacts } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { MAX_FINDINGS_TEXT_CHARS } from "@/lib/mcp/tools/files-and-findings-tools";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { COLUMN, TYPE_LABEL, pickCase, pickReferral, referralSummary, referralWriteGate } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const MAX_CANDIDATE_FILES = 12;
const READ_CONCURRENCY = 4;

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

type ApplyMode = "append" | "replace";

/**
 * Same gates as referralWriteGate, plus view access to My Files so a team
 * member whose role hides Patient Files can't read reports through this tool.
 */
export function specialistSuggestionGate(caller: McpCaller) {
  const base = referralWriteGate(caller);
  if (base) return base;
  if (!caller.access.canView("myFiles")) {
    return {
      reason: "role" as const,
      message:
        "Your NoteGoat role (" +
        roleLabel(caller.access.roleTier) +
        ") can't view My Files in NoteGoat, so G.O.A.T.+ can't read Patient Files here. Nothing was saved.",
    };
  }
  return null;
}

interface PatientFolderRecord {
  id: string;
  name: string;
  parentId: string | null;
  isSystemFolder: boolean;
  patientId?: string;
  deleted?: boolean;
}

/** Mirror of patientFileRecords() in src/lib/goat-files.ts for server-side workspace_kv JSON. */
function patientFilesFromKv(filesKv: unknown, patientId: string): Array<{ file: PatientFileMeta; folder: string }> {
  const state = asObj(filesKv);
  const rawFolders = asList(state.folders).map(asObj);
  const folders: PatientFolderRecord[] = rawFolders
    .filter((f) => str(f.id) && f.deleted !== true)
    .map((f) => ({
      id: str(f.id),
      name: str(f.name),
      parentId: typeof f.parentId === "string" ? f.parentId : null,
      isSystemFolder: f.isSystemFolder === true,
      patientId: typeof f.patientId === "string" ? f.patientId : undefined,
      deleted: f.deleted === true,
    }));

  const root = folders.find((f) => f.patientId === patientId && f.isSystemFolder);
  if (!root) return [];

  const ids = new Set<string>([root.id]);
  const names = new Map<string, string>([[root.id, root.name]]);
  const queue = [root.id];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of folders) {
      if (child.parentId === parent && !ids.has(child.id)) {
        ids.add(child.id);
        names.set(child.id, child.name);
        queue.push(child.id);
      }
    }
  }

  const out: Array<{ file: PatientFileMeta; folder: string }> = [];
  for (const raw of asList(state.files)) {
    const f = asObj(raw);
    if (f.deleted === true) continue;
    const id = str(f.id);
    const folderId = str(f.folderId);
    const name = str(f.name);
    if (!id || !folderId || !name || !ids.has(folderId)) continue;
    out.push({
      file: {
        id,
        folderId,
        name,
        storagePath: str(f.storagePath),
        mimeType: str(f.mimeType),
        sizeBytes: typeof f.sizeBytes === "number" ? f.sizeBytes : 0,
        createdAt: str(f.createdAt),
      },
      folder: names.get(folderId) ?? "",
    });
  }
  out.sort((a, b) => b.file.createdAt.localeCompare(a.file.createdAt));
  return out;
}

/** Skip obvious imaging / referral-form filenames when scanning Patient Files without an explicit file_id. */
function isLikelySpecialistCandidate(name: string): boolean {
  if (isImagingFileName(name)) return false;
  if (/\breferral(\s+(form|request|order|sheet))?\b/i.test(name) && !/\breport\b/i.test(name)) return false;
  return true;
}

function publicFileSummary(entry: { file: PatientFileMeta; folder: string }) {
  return {
    id: entry.file.id,
    name: entry.file.name,
    folder: entry.folder,
    mime_type: entry.file.mimeType,
    uploaded_at: entry.file.createdAt,
  };
}

async function readFilesConcurrently(
  caller: McpCaller,
  items: Array<{ file: PatientFileMeta; folder: string }>,
  extractPdf: PdfExtractor,
): Promise<Array<{ meta: { file: PatientFileMeta; folder: string }; goatFile: GoatFile; source: "sidecar" | "pdf" | "none"; error?: string }>> {
  const results: Array<{ meta: { file: PatientFileMeta; folder: string }; goatFile: GoatFile; source: "sidecar" | "pdf" | "none"; error?: string }> = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      const readRes = await readPatientFileForGoat(caller.reader, item.file, item.folder, extractPdf);
      results[idx] = { meta: item, ...readRes };
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, items.length) }, () => worker()));
  return results;
}

// ============================================================================
// Tool 1: goat_apply_specialist_suggestion (preview)
// ============================================================================

const applySuggestionInput = z.object({
  ...patientLookupShape,
  referral_id: z.string().min(1).max(80).optional().describe("Exact id of the Specialist referral (preferred when a patient has more than one Specialist referral)."),
  contact: z.string().min(1).max(160).optional().describe("Specialist name (or contact_id) on the referral, if referral_id isn't given."),
  current_sent_date: z.string().min(1).max(40).optional().describe("Sent Date of the Specialist referral, only needed if more than one referral matches."),
  file_id: z.string().min(1).max(120).optional().describe("Exact Patient File id of the uploaded specialist report PDF. If omitted, NoteGoat automatically picks the specialist's newest report PDF in Patient Files using the same G.O.A.T. Suggestion logic as the UI."),
  mode: z.enum(["append", "replace"]).optional().describe('"append" (default, matches the UI Use button: fills when blank, or adds below existing text with a blank line) or "replace" (replaces existing Recommendations).'),
});

interface ApplySuggestionClaims {
  pid: string;
  rid: string;
  fid: string;
  fname: string;
  mode: ApplyMode;
  from: string;
  to: string;
}

export async function prepareApplySpecialistSuggestion(
  caller: McpCaller,
  a: z.infer<typeof applySuggestionInput>,
  now: Date,
  extractPdf: PdfExtractor = extractPdfPagesFromBytes,
): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };

  const mode: ApplyMode = a.mode ?? "append";

  const [patients, kv] = await Promise.all([
    loadPatients(caller),
    loadKv(caller, [KEYS.contacts, KEYS.files, GOAT_ANSWER_PREFS_KEY, GOAT_TERMS_STORAGE_KEY]),
  ]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: CANT_READ };

  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };

  const today = isoDateInZone(now, caller.timezone);
  const contacts = normalizeContacts(kv.get(KEYS.contacts));
  const rawSpecialistList = asList(caseRes.data.row[COLUMN.specialist]);
  const rp = pickReferral("specialist", rawSpecialistList, a, contacts, today);
  if (!rp.ok) return { ok: true, data: rp.data };
  const entry = rp.entry;
  const specialistName = str(entry.specialist).trim();

  // Gather this patient's files from workspace_kv (same folder tree walk as the UI).
  const patientFiles = patientFilesFromKv(kv.get(KEYS.files), person.id);
  const readableFiles = patientFiles.filter((x) => isReadableMeta(x.file));

  if (!readableFiles.length) {
    return {
      ok: true,
      about: { id: person.id, name: person.full_name },
      data: {
        suggestion_found: false,
        status: "no-report",
        message: "No PDF or readable report files were found in " + displayName(person.full_name) + "'s Patient Files. Upload the specialist report PDF first, then try again.",
        referral: referralSummary("specialist", entry),
        available_files: patientFiles.slice(0, 15).map(publicFileSummary),
        nothing_saved: true,
      },
    };
  }

  let filesToRead: Array<{ file: PatientFileMeta; folder: string }>;
  const explicitFileId = a.file_id?.trim() ?? "";

  if (explicitFileId) {
    const match = patientFiles.find((x) => x.file.id === explicitFileId);
    if (!match) {
      return {
        ok: true,
        about: { id: person.id, name: person.full_name },
        data: {
          suggestion_found: false,
          status: "file-not-found",
          message: 'No file with id "' + explicitFileId + '" was found in ' + displayName(person.full_name) + "'s Patient Files. Ask which file to use.",
          referral: referralSummary("specialist", entry),
          available_files: readableFiles.slice(0, 15).map(publicFileSummary),
          nothing_saved: true,
        },
      };
    }
    if (!isReadableMeta(match.file)) {
      return {
        ok: true,
        about: { id: person.id, name: person.full_name },
        data: {
          suggestion_found: false,
          status: "unsupported",
          message: '"' + match.file.name + '" is not a PDF or readable report file, so G.O.A.T. Suggestion cannot parse it.',
          referral: referralSummary("specialist", entry),
          available_files: readableFiles.slice(0, 15).map(publicFileSummary),
          nothing_saved: true,
        },
      };
    }
    filesToRead = [match];
  } else {
    const candidates = readableFiles.filter((x) => isLikelySpecialistCandidate(x.file.name));
    filesToRead = (candidates.length ? candidates : readableFiles).slice(0, MAX_CANDIDATE_FILES);
  }

  const readResults = await readFilesConcurrently(caller, filesToRead, extractPdf);

  // If the caller specified an exact file_id and that file couldn't be parsed or needs OCR, report clearly.
  if (explicitFileId && readResults.length === 1) {
    const single = readResults[0];
    if (single.goatFile.status === "needsOcr") {
      return {
        ok: true,
        about: { id: person.id, name: person.full_name },
        data: {
          suggestion_found: false,
          status: "needs-ocr",
          needs_ocr: true,
          file: publicFileSummary(single.meta),
          message:
            '"' +
            single.meta.file.name +
            '" looks like a scanned PDF or image with no text layer yet. Open Patient Files in NoteGoat and tap Read files (OCR) first, then try again.',
          referral: referralSummary("specialist", entry),
          nothing_saved: true,
        },
      };
    }
    if (single.goatFile.status === "failed") {
      return {
        ok: true,
        about: { id: person.id, name: person.full_name },
        data: {
          suggestion_found: false,
          status: "parse-failed",
          file: publicFileSummary(single.meta),
          message: "G.O.A.T. couldn't read \"" + single.meta.file.name + "\" (" + (single.error || "unparseable PDF") + "). Nothing was saved.",
          referral: referralSummary("specialist", entry),
          nothing_saved: true,
        },
      };
    }
  }

  const goatFiles: GoatFile[] = readResults.map((r) => r.goatFile);

  // Build exact same people, termGroups, and recFormat inputs as src/components/patient-case-file.tsx.
  const referralsForPeople = rawSpecialistList
    .map(asObj)
    .filter((r) => r.isPrior !== true && str(r.specialist).trim())
    .map((r) => ({ name: str(r.specialist).trim(), sentDate: str(r.sentDate) }));
  const people = goatPeople(
    referralsForPeople,
    contacts.map((c) => ({ name: c.name, category: c.category, subCategory: c.subCategory })),
  );
  const termGroups = normalizeGoatTermGroups(kv.get(GOAT_TERMS_STORAGE_KEY)).filter((g) => !g.deleted);
  const recFormat = recFormatFromPrefs(normalizeGoatAnswerPrefs(kv.get(GOAT_ANSWER_PREFS_KEY)));

  const suggestion = specialistRecsSuggestion({
    files: goatFiles,
    specialist: specialistName,
    people,
    termGroups,
    recFormat,
  });

  if (suggestion.status !== "found") {
    const needsOcrFiles = readResults.filter((r) => r.goatFile.status === "needsOcr").map((r) => publicFileSummary(r.meta));
    return {
      ok: true,
      about: { id: person.id, name: person.full_name },
      data: {
        suggestion_found: false,
        status: suggestion.status,
        message:
          needsOcrFiles.length && suggestion.status === "no-report"
            ? suggestion.message + " Scanned files without OCR text yet: " + needsOcrFiles.map((f) => f.name).join(", ") + "."
            : suggestion.message,
        referral: referralSummary("specialist", entry),
        ...(needsOcrFiles.length ? { needs_ocr_files: needsOcrFiles } : {}),
        available_files: readableFiles.slice(0, 15).map(publicFileSummary),
        nothing_saved: true,
      },
    };
  }

  const matchedRead = readResults.find((r) => r.goatFile.id === suggestion.file.id);
  const from = str(entry.recommendations).trim();
  const suggestionText = suggestion.text.trim();
  const to = mode === "append" ? applyRecsSuggestion(from, suggestionText).trim() : suggestionText;

  if (to.length > MAX_FINDINGS_TEXT_CHARS) {
    return {
      ok: false,
      reason: "input",
      refusal: "The resulting Recommendations text would be " + to.length + " characters (max " + MAX_FINDINGS_TEXT_CHARS + "). Nothing was saved.",
    };
  }

  if (from === to) {
    return {
      ok: true,
      about: { id: person.id, name: person.full_name },
      data: {
        no_change: true,
        suggestion_found: true,
        message: "That Specialist referral's Recommendations already include this G.O.A.T. Suggestion. Nothing to change.",
        referral: referralSummary("specialist", entry),
        source_file: {
          id: suggestion.file.id,
          name: suggestion.file.name,
          date: suggestion.file.date,
          date_label: suggestion.file.dateLabel,
          text_source: matchedRead?.source ?? "pdf",
        },
        suggestion_text: suggestionText,
        nothing_saved: true,
      },
    };
  }

  const warnings: string[] = [];
  if (mode === "replace" && from) {
    warnings.push("This will overwrite existing Recommendations on this Specialist referral.");
  }
  if (suggestion.nameOnly) {
    warnings.push("Matched by file name (\"" + suggestion.file.name + "\"); the specialist's name wasn't printed inside the report text.");
  }

  // If file_id wasn't specified and multiple readable candidate files exist, list the other ones so G.O.A.T.+ can switch if needed.
  const otherCandidates = !explicitFileId
    ? readResults
        .filter((r) => r.goatFile.id !== suggestion.file.id && r.goatFile.status === "read")
        .slice(0, 8)
        .map((r) => publicFileSummary(r.meta))
    : [];

  const claims: ApplySuggestionClaims = {
    pid: person.id,
    rid: str(entry.id),
    fid: suggestion.file.id,
    fname: suggestion.file.name,
    mode,
    from,
    to,
  };
  const token = mintConfirmToken(
    caller.confirmSecret,
    { k: "specialist_suggestion", u: caller.userId, w: caller.workspaceId, p: claims },
    now.getTime(),
  );

  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      suggestion_found: true,
      preview: {
        patient: patientSummary(caller, person),
        referral: referralSummary("specialist", entry),
        source_file: {
          id: suggestion.file.id,
          name: suggestion.file.name,
          date: suggestion.file.date,
          date_label: suggestion.file.dateLabel,
          text_source: matchedRead?.source ?? "pdf",
        },
        mode,
        suggestion_text: suggestionText,
        before: from,
        after: to,
      },
      ...(otherCandidates.length ? { other_candidate_files: otherCandidates } : {}),
      will_save: [
        (mode === "append" && from ? "Append G.O.A.T. Suggestion to " : "Apply G.O.A.T. Suggestion as ") +
          "Recommendations on " +
          displayName(person.full_name) +
          "'s " +
          TYPE_LABEL.specialist +
          " referral (" +
          (specialistName || "Specialist") +
          ') from "' +
          suggestion.file.name +
          '". Nothing else on the referral changes.',
      ],
      warnings,
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step:
        "Show the G.O.A.T. Suggestion, which file it came from, and the before/after Recommendations to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_apply_specialist_suggestion with this confirm_token unchanged.",
    },
  };
}

// ============================================================================
// Tool 2: goat_confirm_apply_specialist_suggestion (confirm)
// ============================================================================

const confirmSuggestionInput = z.object({
  confirm_token: z.string().min(10).max(40_000).describe("The confirm_token from goat_apply_specialist_suggestion, unchanged."),
});

async function confirmApplySpecialistSuggestion(
  caller: McpCaller,
  a: z.infer<typeof confirmSuggestionInput>,
  now: Date,
): Promise<ToolResult> {
  const check = openConfirmToken<ApplySuggestionClaims>(
    caller.confirmSecret,
    a.confirm_token,
    { k: "specialist_suggestion", u: caller.userId, w: caller.workspaceId },
    now.getTime(),
  );
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[check.why] };

  const { pid, rid, fid, fname, from, to } = check.claims.p;

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const ws = caller.workspaceId;
  const today = isoDateInZone(now, caller.timezone);
  let saved = false;
  let repeat = false;
  let specialistName = "";

  for (let i = 0; i < SAVE_TRIES; i++) {
    const cur = await caller.referrals.caseForUpdate(ws, pid);
    if (!cur.ok) return { ok: false, reason: "error", refusal: CANT_READ };
    if (!cur.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };

    const list = asList(cur.data.row[COLUMN.specialist]).map(asObj);
    const idx = list.findIndex((r) => str(r.id) === rid && r.isPrior !== true);
    if (idx < 0) {
      return { ok: false, reason: "conflict", refusal: "That Specialist referral isn't on this case anymore, so nothing was saved." };
    }
    const entry = list[idx];
    specialistName = str(entry.specialist).trim();
    const currentText = str(entry.recommendations).trim();

    if (currentText === to) {
      saved = true;
      repeat = true;
      break;
    }
    if (currentText !== from) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "That Specialist referral's Recommendations was changed since the preview, so nothing was saved. Ask for a new preview.",
      };
    }

    const next = list.map((r, j) => (j === idx ? { ...entry, recommendations: to } : r));
    const res = await caller.referrals.updateCaseReferrals(ws, pid, cur.data.updatedAt, {
      column: COLUMN.specialist,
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
        ? "That Specialist referral's Recommendations was already saved from this preview. Nothing new was changed."
        : 'Applied G.O.A.T. Suggestion from "' +
          fname +
          '" to Recommendations on ' +
          displayName(person.full_name) +
          "'s Specialist referral (" +
          (specialistName || "Specialist") +
          ").",
      referral_id: rid,
      referral_type: "specialist",
      source_file_id: fid,
      source_file_name: fname,
      recommendations: to,
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ============================================================================
// Tool definitions
// ============================================================================

export const applySpecialistSuggestionTool: ToolDef<typeof applySuggestionInput> = {
  name: "goat_apply_specialist_suggestion",
  title: "Preview G.O.A.T. Suggestion for Specialist Recommendations",
  description:
    "Step 1 of 2 to read NoteGoat's exact built-in G.O.A.T. Suggestion from an uploaded specialist report PDF in Patient Files and preview applying it to a Specialist referral's Recommendations (matching the UI's Use button). " +
    "Saves NOTHING. Pass patient_id/patient_name and optionally referral_id or contact (specialist name) and file_id (if omitted, automatically picks that specialist's newest report PDF in Patient Files). " +
    'Use mode "append" (default, matches the UI Use button) or "replace". ' +
    "Show the G.O.A.T. Suggestion, source file name, and before/after Recommendations to the person and ask if it's right. Only after a clear yes, call goat_confirm_apply_specialist_suggestion with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  heavy: true,
  input: applySuggestionInput,
  logTitle: "Previewed Specialist G.O.A.T. Suggestion",
  gate: specialistSuggestionGate,
  run: (caller, a, now) => prepareApplySpecialistSuggestion(caller, a, now),
};

export const confirmApplySpecialistSuggestionTool: ToolDef<typeof confirmSuggestionInput> = {
  name: "goat_confirm_apply_specialist_suggestion",
  title: "Save G.O.A.T. Suggestion to Specialist Recommendations",
  description:
    "Step 2 of 2: saves the exact G.O.A.T. Suggestion Recommendations previewed by goat_apply_specialist_suggestion onto the Specialist referral. " +
    "Call ONLY after you read that preview back and the person clearly said yes. Refuses if Recommendations changed since preview; confirming twice is idempotent.",
  kind: "confirm",
  area: "patients",
  input: confirmSuggestionInput,
  logTitle: "Applied Specialist G.O.A.T. Suggestion",
  gate: specialistSuggestionGate,
  run: confirmApplySpecialistSuggestion,
};

export const SPECIALIST_SUGGESTION_WRITE_TOOLS: ToolDef[] = [
  applySpecialistSuggestionTool as unknown as ToolDef,
  confirmApplySpecialistSuggestionTool as unknown as ToolDef,
];
