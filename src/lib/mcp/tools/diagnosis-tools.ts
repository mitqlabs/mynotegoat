/**
 * G.O.A.T.+ diagnosis code tools:
 *   1. goat_list_diagnosis_bundles (read-only)
 *   2. goat_suggest_diagnoses (read-only)
 *   3. goat_apply_diagnoses (write-gated preview -> HMAC confirm token)
 *   4. goat_confirm_apply_diagnoses (write-gated confirm -> CAS save to casemate.patient-diagnoses.v1)
 */

import { noteTitsRule } from "@/lib/tits-rule-hits";
import { z } from "zod";
import { normalizeBillingMacroLibrary, type BillingMacroLibraryConfig } from "@/lib/billing-macros";
import { sortBundleDiagnosisIdsSThenM } from "@/lib/diagnosis-code-sort";
import { isImagingFileName } from "@/lib/goat-docs";
import { insertDiagnosesInOrder } from "@/lib/mcp/diagnosis-order";
import { diagnosisCodeKey, PATIENT_DIAGNOSES_STORAGE_KEY, type PatientDiagnosisEntry } from "@/lib/patient-diagnoses";
import { roleLabel } from "@/lib/mcp/access";
import { extractChiefComplaints } from "@/lib/mcp/chief-complaints";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import {
  buildDiagnosisProposal,
  type EncounterTextInput,
  type ImagingReferralInput,
  type ProposedDiagnosisAddition,
} from "@/lib/mcp/diagnosis-rules";
import { canListFiles } from "@/lib/mcp/patient-files";
import {
  extractPdfPagesFromBytes,
  isReadableMeta,
  readPatientFileForGoat,
  type PatientFileMeta,
  type PdfExtractor,
} from "@/lib/mcp/pdf-text";
import { KEYS } from "@/lib/mcp/records";
import type { PatientRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const BILLING_MACROS_KEY = "casemate.billing-macros.v1";
const SAVE_TRIES = 3;
const MAX_SPECIALIST_PDFS = 8;
const READ_CONCURRENCY = 3;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

const diagnosisPatientLookupShape = {
  ...patientLookupShape,
  patient_name: z.string().trim().min(1).max(120).optional().describe("Same as patient: a patient name."),
  case_id: z.string().trim().min(1).max(120).optional().describe("Same as patient: a patient / case id."),
};

function diagnosisPatientArgOf(args: Record<string, unknown>): string {
  const base = patientArgOf(args);
  if (base) return base;
  for (const key of ["case_id", "patient_name"] as const) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

// ---- Gate -------------------------------------------------------------------

export function diagnosisWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving diagnosis codes through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return {
      reason: "off",
      message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved.",
    };
  }
  if (caller.access.access("patients") !== "edit" && caller.access.access("billing") !== "edit") {
    return {
      reason: "role",
      message: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't edit Patient Diagnoses, so nothing was saved.`,
    };
  }
  return null;
}

// ---- Storage helpers (exact NoteGoat UI shape) ------------------------------

export function normalizePatientDiagnosisMap(raw: unknown): Record<string, PatientDiagnosisEntry[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const map: Record<string, PatientDiagnosisEntry[]> = {};
  for (const [patientId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const cleaned: PatientDiagnosisEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const row = item as Partial<PatientDiagnosisEntry>;
      const id = typeof row.id === "string" ? row.id.trim() : "";
      const code = typeof row.code === "string" ? row.code.trim().toUpperCase() : "";
      const description = typeof row.description === "string" ? row.description.trim() : "";
      const source = typeof row.source === "string" ? row.source.trim() : "";
      const createdAt = typeof row.createdAt === "string" && row.createdAt.trim() ? row.createdAt : new Date().toISOString();
      if (!id || !code || !description) continue;
      cleaned.push({ id, code, description, source: source || "Manual", createdAt });
    }
    map[patientId] = cleaned;
  }
  return map;
}

function loadBillingLibraryFromKv(raw: unknown): {
  library: BillingMacroLibraryConfig;
  bundlesSource: "office" | "built_in";
} {
  const row = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { bundles?: unknown }) : null;
  const bundlesSource: "office" | "built_in" =
    row && Array.isArray(row.bundles) && row.bundles.length > 0 ? "office" : "built_in";
  return { library: normalizeBillingMacroLibrary(raw), bundlesSource };
}

// ---- Patient files / specialist PDF reader ----------------------------------

function patientFileRecordsFromKv(filesValue: unknown, patientId: string): Array<{ file: PatientFileMeta; folder: string }> {
  const obj = filesValue && typeof filesValue === "object" ? (filesValue as Record<string, unknown>) : null;
  if (!obj) return [];
  const rawFolders = Array.isArray(obj.folders) ? obj.folders : [];
  const rawFiles = Array.isArray(obj.files) ? obj.files : [];

  const folders = rawFolders
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object" && (f as Record<string, unknown>).deleted !== true))
    .map((f) => ({
      id: str(f.id),
      name: str(f.name),
      parentId: str(f.parentId) || null,
      patientId: str(f.patientId) || null,
    }))
    .filter((f) => f.id);

  const ids = new Set(folders.filter((f) => f.patientId === patientId).map((f) => f.id));
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        grew = true;
      }
    }
  }
  if (!ids.size) return [];

  const names = new Map(folders.map((f) => [f.id, f.name]));
  const out: Array<{ file: PatientFileMeta; folder: string }> = [];
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, unknown>;
    if (f.deleted === true) continue;
    const folderId = str(f.folderId);
    if (!ids.has(folderId)) continue;
    const id = str(f.id);
    const name = str(f.name);
    if (!id || !name) continue;
    out.push({
      file: {
        id,
        name,
        folderId,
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

function isLikelySpecialistReportPdf(name: string): boolean {
  if (isImagingFileName(name)) return false;
  if (/\breferral(\s+(form|request|order|sheet))?\b/i.test(name) && !/\breport\b/i.test(name)) return false;
  if (/\b(intake|lien|lop|hipaa|consent|authorization|bill|invoice|ledger|insurance|id\s*card)\b/i.test(name) && !/\breport\b/i.test(name)) {
    return false;
  }
  return true;
}

async function readSpecialistPdfs(
  caller: McpCaller,
  filesValue: unknown,
  patientId: string,
  extractPdf: PdfExtractor,
): Promise<{
  documents: Array<{ fileName: string; text: string }>;
  notes: string[];
}> {
  const can = canListFiles(caller);
  if (!can.ok) return { documents: [], notes: [] };

  const allFiles = patientFileRecordsFromKv(filesValue, patientId);
  const readable = allFiles.filter((x) => isReadableMeta(x.file));
  const candidates = readable.filter((x) => isLikelySpecialistReportPdf(x.file.name)).slice(0, MAX_SPECIALIST_PDFS);
  if (!candidates.length) return { documents: [], notes: [] };

  const results: Array<{ name: string; text: string; note?: string }> = new Array(candidates.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const item = candidates[idx];
      try {
        const res = await readPatientFileForGoat(caller.reader, item.file, item.folder, extractPdf);
        const joinedText = Array.isArray(res.goatFile.pages) ? res.goatFile.pages.join("\n").trim() : "";
        if (res.goatFile.status === "read" && joinedText) {
          results[idx] = { name: item.file.name, text: joinedText };
        } else if (res.goatFile.status === "needsOcr") {
          results[idx] = {
            name: item.file.name,
            text: "",
            note: `Skipped "${item.file.name}" (scanned PDF without readable text).`,
          };
        } else {
          results[idx] = {
            name: item.file.name,
            text: "",
            note: `Skipped "${item.file.name}" (unreadable PDF).`,
          };
        }
      } catch {
        results[idx] = {
          name: item.file.name,
          text: "",
          note: `Skipped "${item.file.name}" (could not extract text).`,
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, candidates.length) }, () => worker()));

  const documents: Array<{ fileName: string; text: string }> = [];
  const notes: string[] = [];
  for (const r of results) {
    if (!r) continue;
    if (r.text) documents.push({ fileName: r.name, text: r.text });
    if (r.note) notes.push(r.note);
  }
  return { documents, notes };
}

// ---- Encounter & referral loaders -------------------------------------------

function normalizeImagingReferrals(raw: unknown): ImagingReferralInput[] {
  if (!Array.isArray(raw)) return [];
  const out: ImagingReferralInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const regions = Array.isArray(r.regions)
      ? r.regions.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : typeof r.bodyPart === "string" && r.bodyPart.trim()
        ? [r.bodyPart.trim()]
        : [];
    const findings = str(r.findings);
    out.push({
      regions,
      lateralityByRegion:
        r.lateralityByRegion && typeof r.lateralityByRegion === "object"
          ? (r.lateralityByRegion as Record<string, string>)
          : undefined,
      findings,
      modalityLabel: str(r.modalityLabel) || str(r.study),
      center: str(r.center),
      sentDate: str(r.sentDate),
    });
  }
  return out;
}

async function loadPatientEncountersForDiagnosis(
  caller: McpCaller,
  patient: PatientRowLite,
): Promise<{ encounters: EncounterTextInput[]; chiefComplaints: string[] }> {
  const encounters: EncounterTextInput[] = [];
  const complaints: string[] = [];
  const seenComplaints = new Set<string>();

  const addComplaintsFromHtml = (html: string) => {
    if (!html.trim()) return;
    const section = extractChiefComplaints(html);
    if (!section) return;
    for (const c of section.complaints) {
      const k = c.trim().toLowerCase();
      if (k && !seenComplaints.has(k)) {
        seenComplaints.add(k);
        complaints.push(c.trim());
      }
    }
  };

  // Prefer full encounter rows (includes macro_runs answers + SOAP) when encounter writer is available
  const fullRes = await caller.encounters.encountersForPatient(caller.workspaceId, patient.id);
  if (fullRes.ok && fullRes.data.length) {
    for (const enc of fullRes.data) {
      const macroAnswers: string[] = [];
      for (const run of enc.macro_runs ?? []) {
        const answersObj = (run as unknown as { answers?: Record<string, unknown> }).answers;
        if (answersObj && typeof answersObj === "object") {
          for (const val of Object.values(answersObj)) {
            if (typeof val === "string" && val.trim()) macroAnswers.push(val.trim());
          }
        }
      }
      encounters.push({
        id: enc.id,
        encounterDate: enc.encounter_date,
        appointmentType: enc.appointment_type,
        subjective: enc.soap?.subjective ?? "",
        objective: enc.soap?.objective ?? "",
        assessment: enc.soap?.assessment ?? "",
        plan: enc.soap?.plan ?? "",
        macroAnswers,
      });
    }
  } else {
    // Fallback to read-only encounterNotesForPatient
    const textRes = await caller.reader.encounterNotesForPatient(caller.workspaceId, patient.id);
    if (textRes.ok) {
      for (const enc of textRes.data) {
        const soap = (enc.soap ?? {}) as Record<string, unknown>;
        encounters.push({
          id: enc.id,
          encounterDate: enc.encounter_date,
          appointmentType: enc.appointment_type,
          subjective: str(soap.subjective),
          objective: str(soap.objective),
          assessment: str(soap.assessment),
          plan: str(soap.plan),
        });
      }
    }
  }

  // Prioritize Initial Exam for chief complaints, then scan other encounters if none found yet.
  const ordered = [...encounters].sort((a, b) => {
    const aInit = /initial|new patient|eval/i.test(a.appointmentType ?? "") ? 0 : 1;
    const bInit = /initial|new patient|eval/i.test(b.appointmentType ?? "") ? 0 : 1;
    if (aInit !== bInit) return aInit - bInit;
    return (a.encounterDate ?? "").localeCompare(b.encounterDate ?? "");
  });
  for (const enc of ordered) {
    addComplaintsFromHtml(enc.objective ?? "");
    addComplaintsFromHtml(enc.subjective ?? "");
    if (complaints.length > 0 && /initial|new patient|eval/i.test(enc.appointmentType ?? "")) break;
  }

  return { encounters, chiefComplaints: complaints };
}

// ============================================================================
// Tool 1: goat_list_diagnosis_bundles (read-only)
// ============================================================================

const listBundlesInput = z.object({});

export const listDiagnosisBundlesTool: ToolDef<typeof listBundlesInput> = {
  name: "goat_list_diagnosis_bundles",
  title: "List Diagnosis Bundles",
  logTitle: "List Diagnosis Bundles",
  description:
    "Lists the office's saved Diagnosis Bundles from Settings → Billing Macro Settings, with code counts and each bundle's ICD-10 codes and descriptions.",
  kind: "read",
  area: "patients",
  input: listBundlesInput,
  async run(caller) {
    const kv = await loadKv(caller, [BILLING_MACROS_KEY]);
    if (!kv) return { ok: false, reason: "error", refusal: CANT_READ };
    const { library, bundlesSource } = loadBillingLibraryFromKv(kv.get(BILLING_MACROS_KEY));
    const dxById = new Map(library.diagnoses.map((d) => [d.id, d]));

    const bundles = library.bundles.map((b) => {
      const codes = sortBundleDiagnosisIdsSThenM(b.diagnosisIds, library.diagnoses)
        .map((id) => dxById.get(id))
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
        .map((d) => ({ code: d.code, description: d.description }));
      return {
        id: b.id,
        name: b.name,
        code_count: codes.length,
        codes,
      };
    });

    return {
      ok: true,
      data: {
        bundles_source: bundlesSource,
        bundle_count: bundles.length,
        active_office_code_count: library.diagnoses.filter((d) => d.active).length,
        bundles,
      },
    };
  },
};

// ============================================================================
// Tool 2: goat_suggest_diagnoses (read-only)
// ============================================================================

const suggestDiagnosesInput = z.object({
  ...diagnosisPatientLookupShape,
  include_specialist_pdfs: z
    .boolean()
    .optional()
    .describe("Default true. When true, scans readable uploaded specialist report PDFs for ICD-10 code suggestions (returned for approval, never auto-added)."),
});

export async function runSuggestDiagnoses(
  caller: McpCaller,
  args: z.infer<typeof suggestDiagnosesInput>,
  extractPdf: PdfExtractor = extractPdfPagesFromBytes,
): Promise<ToolResult> {
  const who = diagnosisPatientArgOf(args as Record<string, unknown>);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

  const [patients, kv] = await Promise.all([
    loadPatients(caller),
    loadKv(caller, [BILLING_MACROS_KEY, PATIENT_DIAGNOSES_STORAGE_KEY, KEYS.files]),
  ]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: CANT_READ };

  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked;
  const patient = picked.patient;

  const { library, bundlesSource } = loadBillingLibraryFromKv(kv.get(BILLING_MACROS_KEY));
  const diagMap = normalizePatientDiagnosisMap(kv.get(PATIENT_DIAGNOSES_STORAGE_KEY));
  const existingDiagnoses = diagMap[patient.id] ?? [];

  const [{ encounters, chiefComplaints }, specialistPdfRes] = await Promise.all([
    loadPatientEncountersForDiagnosis(caller, patient),
    args.include_specialist_pdfs === false
      ? Promise.resolve({ documents: [], notes: [] })
      : readSpecialistPdfs(caller, kv.get(KEYS.files), patient.id, extractPdf),
  ]);

  noteTitsRule("DX-02");
  const proposal = buildDiagnosisProposal({
    billingLibrary: library,
    existingDiagnoses,
    encounters,
    chiefComplaints,
    mriReferrals: normalizeImagingReferrals(patient.mri_referrals),
    xrayReferrals: normalizeImagingReferrals(patient.xray_referrals),
    specialistDocuments: specialistPdfRes.documents,
  });

  return {
    ok: true,
    about: { id: patient.id, name: patient.full_name },
    data: {
      patient: patientSummary(caller, patient),
      bundles_source: bundlesSource,
      ...proposal,
      specialist_pdf_notes: specialistPdfRes.notes,
      nothing_saved: true,
    },
  };
}

export const suggestDiagnosesTool: ToolDef<typeof suggestDiagnosesInput> = {
  name: "goat_suggest_diagnoses",
  title: "Suggest Diagnosis Codes",
  logTitle: "Suggest Diagnosis Codes",
  description:
    "Read-only. Inspects a patient's Objective (driver/passenger), Chief Complaints, MRI/X-Ray findings, and readable specialist report PDFs against the office's saved Diagnosis Bundles, and returns existing_diagnoses, proposed_additions, proposed_final_order, specialist_report_suggestions (for approval), unbundled_regions, and detected_inputs.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: suggestDiagnosesInput,
  async run(caller, args) {
    return runSuggestDiagnoses(caller, args);
  },
};

// ============================================================================
// Tool 3 & 4: goat_apply_diagnoses (prepare) + goat_confirm_apply_diagnoses
// ============================================================================

const includeCodeItem = z.union([
  z.string().trim().min(2).max(20),
  z.object({
    code: z.string().trim().min(2).max(20),
    description: z.string().trim().min(1).max(200).optional(),
    source: z.string().trim().min(1).max(120).optional(),
  }),
]);

const applyDiagnosesInput = z.object({
  ...diagnosisPatientLookupShape,
  include_codes: z
    .array(includeCodeItem)
    .max(30)
    .optional()
    .describe("Optional additional ICD-10 codes to include (e.g., specialist_report_suggestions that the user approved)."),
  exclude_codes: z
    .array(z.string().trim().min(2).max(20))
    .max(30)
    .optional()
    .describe("Optional proposed ICD-10 codes to skip (never removes existing codes already on the patient)."),
  include_specialist_pdfs: z.boolean().optional().describe("Default true. Scan specialist PDFs so approved include_codes can inherit their descriptions and source filenames."),
});

interface ApplyDiagnosesClaims {
  pid: string;
  pname: string;
  additions: Array<{ code: string; description: string; source: string }>;
  finalOrderKeys: string[];
}

function sameOrder(a: PatientDiagnosisEntry[], targetKeys: string[]): boolean {
  if (a.length < targetKeys.length) return false;
  for (let i = 0; i < targetKeys.length; i++) {
    if (diagnosisCodeKey(a[i].code) !== targetKeys[i]) return false;
  }
  return true;
}

export async function runPrepareApplyDiagnoses(
  caller: McpCaller,
  args: z.infer<typeof applyDiagnosesInput>,
  now: Date,
  extractPdf: PdfExtractor = extractPdfPagesFromBytes,
): Promise<ToolResult> {
  const who = diagnosisPatientArgOf(args as Record<string, unknown>);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };

  const [patients, kv] = await Promise.all([
    loadPatients(caller),
    loadKv(caller, [BILLING_MACROS_KEY, PATIENT_DIAGNOSES_STORAGE_KEY, KEYS.files]),
  ]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: CANT_READ };

  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const patient = picked.patient;

  const { library, bundlesSource } = loadBillingLibraryFromKv(kv.get(BILLING_MACROS_KEY));
  const diagMap = normalizePatientDiagnosisMap(kv.get(PATIENT_DIAGNOSES_STORAGE_KEY));
  const existingDiagnoses = diagMap[patient.id] ?? [];

  const [{ encounters, chiefComplaints }, specialistPdfRes] = await Promise.all([
    loadPatientEncountersForDiagnosis(caller, patient),
    args.include_specialist_pdfs === false
      ? Promise.resolve({ documents: [], notes: [] })
      : readSpecialistPdfs(caller, kv.get(KEYS.files), patient.id, extractPdf),
  ]);

  noteTitsRule("DX-02");
  const proposal = buildDiagnosisProposal({
    billingLibrary: library,
    existingDiagnoses,
    encounters,
    chiefComplaints,
    mriReferrals: normalizeImagingReferrals(patient.mri_referrals),
    xrayReferrals: normalizeImagingReferrals(patient.xray_referrals),
    specialistDocuments: specialistPdfRes.documents,
    includeCodes: args.include_codes,
    excludeCodes: args.exclude_codes,
  });

  const finalOrderKeys = proposal.proposed_final_order.map((item) => diagnosisCodeKey(item.code));
  const orderChanged = !sameOrder(existingDiagnoses, finalOrderKeys);
  const changed = proposal.proposed_additions.length > 0 || orderChanged;

  if (!changed) {
    return {
      ok: true,
      about: { id: patient.id, name: patient.full_name },
      data: {
        patient: patientSummary(caller, patient),
        bundles_source: bundlesSource,
        changed: false,
        message: `All suggested diagnosis codes are already on ${displayName(patient.full_name)} in the right order. Nothing to save.`,
        ...proposal,
        specialist_pdf_notes: specialistPdfRes.notes,
        nothing_saved: true,
      },
    };
  }

  const claims: ApplyDiagnosesClaims = {
    pid: patient.id,
    pname: patient.full_name,
    additions: proposal.proposed_additions.map((a: ProposedDiagnosisAddition) => ({
      code: a.code,
      description: a.description,
      source: a.source,
    })),
    finalOrderKeys,
  };

  const confirmToken = mintConfirmToken(
    caller.confirmSecret,
    { k: "patient_diagnoses", u: caller.userId, w: caller.workspaceId, p: claims },
    now.getTime(),
  );

  return {
    ok: true,
    about: { id: patient.id, name: patient.full_name },
    data: {
      patient: patientSummary(caller, patient),
      bundles_source: bundlesSource,
      changed: true,
      added_count: proposal.proposed_additions.length,
      reordered: orderChanged,
      ...proposal,
      specialist_pdf_notes: specialistPdfRes.notes,
      confirm_token: confirmToken,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
      nothing_saved: true,
    },
  };
}

export const applyDiagnosesTool: ToolDef<typeof applyDiagnosesInput> = {
  name: "goat_apply_diagnoses",
  title: "Preview Diagnosis Code Update",
  logTitle: "Preview Diagnosis Code Update",
  description:
    "Step 1 of 2 (preview, saves nothing). Computes the exact diagnosis code additions and final order (vehicle code #1, headaches #2, region bundles + MRI codes grouped together, preserving all existing codes) and returns a confirm_token. Supports optional include_codes (e.g. user-approved specialist PDF codes) and exclude_codes. Show the preview to the user and only call goat_confirm_apply_diagnoses after a clear yes.",
  kind: "prepare",
  area: "patients",
  heavy: true,
  gate: diagnosisWriteGate,
  input: applyDiagnosesInput,
  async run(caller, args, now) {
    return runPrepareApplyDiagnoses(caller, args, now);
  },
};

const confirmApplyDiagnosesInput = z.object({
  confirm_token: z.string().min(10).max(8000).describe("The exact confirm_token returned by goat_apply_diagnoses."),
});

export const confirmApplyDiagnosesTool: ToolDef<typeof confirmApplyDiagnosesInput> = {
  name: "goat_confirm_apply_diagnoses",
  title: "Save Diagnosis Codes",
  logTitle: "Save Diagnosis Codes",
  description:
    "Step 2 of 2. Saves the exact diagnosis code additions and order previewed by goat_apply_diagnoses to casemate.patient-diagnoses.v1. Never removes any existing diagnosis codes. Only call after the user clearly said yes.",
  kind: "confirm",
  area: "patients",
  gate: diagnosisWriteGate,
  input: confirmApplyDiagnosesInput,
  async run(caller, args, now) {
    const check = openConfirmToken<ApplyDiagnosesClaims>(
      caller.confirmSecret,
      args.confirm_token,
      { k: "patient_diagnoses", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!check.ok) {
      return { ok: false, reason: check.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[check.why] };
    }

    const p = check.claims.p;
    const nowIso = now.toISOString();

    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const snap = await caller.files.kvSnapshot(caller.workspaceId, PATIENT_DIAGNOSES_STORAGE_KEY);
      if (!snap.ok) return { ok: false, reason: "error", refusal: CANT_READ };

      const map = normalizePatientDiagnosisMap(snap.data.value);
      const current = map[p.pid] ?? [];
      const currentByKey = new Map(current.map((entry) => [diagnosisCodeKey(entry.code), entry]));

      // Add any missing previewed additions (never remove existing codes)
      const addedEntries: PatientDiagnosisEntry[] = [];
      for (let i = 0; i < p.additions.length; i++) {
        const add = p.additions[i];
        const key = diagnosisCodeKey(add.code);
        if (!key || currentByKey.has(key)) continue;
        const entry: PatientDiagnosisEntry = {
          id: `pdx-${now.getTime()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
          code: add.code.trim().toUpperCase(),
          description: add.description.trim(),
          source: add.source.trim() || "Manual",
          createdAt: nowIso,
        };
        currentByKey.set(key, entry);
        addedEntries.push(entry);
      }

      // Build final ordered list: previewed finalOrderKeys first (already in clinical
      // order), then any concurrently-added existing entries.
      const previewed: PatientDiagnosisEntry[] = [];
      const concurrent: PatientDiagnosisEntry[] = [];
      const placed = new Set<string>();
      for (const key of p.finalOrderKeys) {
        const entry = currentByKey.get(key);
        if (entry && !placed.has(key)) {
          placed.add(key);
          previewed.push(entry);
        }
      }
      for (const entry of current) {
        const key = diagnosisCodeKey(entry.code);
        if (!placed.has(key)) {
          placed.add(key);
          concurrent.push(entry);
        }
      }
      // Codes added to the chart after the preview (e.g. manually in NoteGoat) are
      // placed in their clinical spot too, never left tacked onto the bottom.
      const nextList: PatientDiagnosisEntry[] = insertDiagnosesInOrder(previewed, concurrent);
      noteTitsRule("DX-03");

      // Idempotency: if nothing actually changed vs current, return repeat: true
      const unchanged =
        addedEntries.length === 0 &&
        nextList.length === current.length &&
        nextList.every((e, idx) => diagnosisCodeKey(e.code) === diagnosisCodeKey(current[idx].code));

      if (unchanged) {
        return {
          ok: true,
          about: { id: p.pid, name: p.pname },
          recordId: p.pid,
          repeat: true,
          data: {
            saved: true,
            already_saved: true,
            patient_id: p.pid,
            patient_name: displayName(p.pname),
            added_count: 0,
            total_diagnoses: current.length,
            diagnoses: current,
          },
        };
      }

      const nextMap: Record<string, PatientDiagnosisEntry[]> = { ...map, [p.pid]: nextList };
      const saved = await caller.files.kvReplace(
        caller.workspaceId,
        PATIENT_DIAGNOSES_STORAGE_KEY,
        nextMap,
        snap.data.updatedAt,
      );
      if (saved.ok) {
        return {
          ok: true,
          about: { id: p.pid, name: p.pname },
          recordId: p.pid,
          data: {
            saved: true,
            patient_id: p.pid,
            patient_name: displayName(p.pname),
            added_count: addedEntries.length,
            added_codes: addedEntries.map((e) => ({ code: e.code, description: e.description, source: e.source })),
            total_diagnoses: nextList.length,
            diagnoses: nextList,
          },
        };
      }
      if (!saved.conflict) {
        return { ok: false, reason: "error", refusal: `Couldn't save diagnosis codes: ${saved.error}` };
      }
    }

    return {
      ok: false,
      reason: "error",
      refusal: "Diagnosis codes were edited by someone else at the same time. Nothing was saved — please try again.",
    };
  },
};

export const DIAGNOSIS_READ_TOOLS: ToolDef[] = [
  listDiagnosisBundlesTool as unknown as ToolDef,
  suggestDiagnosesTool as unknown as ToolDef,
];

export const DIAGNOSIS_WRITE_TOOLS: ToolDef[] = [
  applyDiagnosesTool as unknown as ToolDef,
  confirmApplyDiagnosesTool as unknown as ToolDef,
];
