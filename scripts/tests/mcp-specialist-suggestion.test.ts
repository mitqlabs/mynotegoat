/**
 * G.O.A.T.+ fast-path Specialist G.O.A.T. Suggestion tools (GOA-137).
 * Fictional data only, in-memory stand-ins + real pdfjs-dist extraction test.
 * Run: npx tsx scripts/tests/mcp-specialist-suggestion.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AuditRowInput, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter, ReferralColumn } from "../../src/lib/mcp/referral-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { applyRecsSuggestion, specialistRecsSuggestion } from "../../src/lib/specialist-recs-suggestion";
import { goatSidecarPath } from "../../src/lib/mcp/pdf-text";
import {
  applySpecialistSuggestionTool,
  confirmApplySpecialistSuggestionTool,
  prepareApplySpecialistSuggestion,
} from "../../src/lib/mcp/tools/specialist-suggestion-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const STAFF_VIEW = "33333333-3333-4333-8333-333333333333";
const STAFF_NO_FILES = "44444444-4444-4444-8444-444444444444";
let clockMs = Date.parse("2026-12-17T21:00:00Z");
const nextNow = () => { clockMs += 61 * 1000; return new Date(clockMs); };
const SECRET = "test-secret-0123456789-abcdefghij";

/** Build a tiny valid PDF with plain text lines so pdfjs-dist parses it for real. */
function buildPdfBytes(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const cmds = ["BT", "/F1 11 Tf", "50 740 Td", "14 TL"];
  for (const line of lines) {
    cmds.push(`(${esc(line)}) Tj T*`);
  }
  cmds.push("ET");
  const stream = cmds.join("\n");
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += obj + "\n";
  }
  const xrefPos = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

const PM_REPORT_LINES = [
  "MOCK PAIN CENTER",
  "ARMEN HAROUTUNIAN, M.D.",
  "Patient: Boyadzhyan, Grigor",
  "Consultation Visit 12/14/2026",
  "RECOMMENDATIONS:",
  "1. Recommend cervical epidural steroid injection at C5-C6. Estimated cost $4,500.",
  "2. Recommend lumbar medial branch blocks at L4-L5 and L5-S1.",
  "3. Recommend right shoulder subacromial corticosteroid injection.",
  "4. Continue Meloxicam 15 mg daily.",
  "Follow up in 4 weeks.",
];

const PM_REPORT_PDF = buildPdfBytes(PM_REPORT_LINES);
const SCANNED_EMPTY_PDF = buildPdfBytes([]);
const NO_RECS_PDF = buildPdfBytes([
  "PAIN MANAGEMENT CONSULTATION REPORT",
  "Provider: Dr. Armen Haroutunian, MD",
  "Date of Service: 12/14/2026",
  "Patient seen for brief check-in. Exam unremarkable.",
]);
const CORRUPT_PDF = new TextEncoder().encode("not a real pdf at all %%%");

type Row = Record<string, unknown> & { id: string };
let row: Row;
let rowVersion: number;
let kvStore: Map<string, unknown>;
let storageFiles: Map<string, Uint8Array>;
let downloadedPaths: string[];
let caseUpdates: number;
let auditRows: AuditRowInput[];
let forceCaseConflictCount: number;
let allowWritesSwitch: boolean;

function reset() {
  row = {
    id: "p1",
    full_name: "Boyadzhyan, Grigor",
    dob: "03/14/1984",
    sex: "Male",
    phone: "555-0199",
    email: null,
    address: null,
    attorney: "Lantern Law",
    case_status: "Active",
    date_of_loss: "09/09/2026",
    matrix: { initialExam: "2026-09-12", mri: "2026-12-01" },
    alerts: null,
    is_cash_patient: false,
    location_id: null,
    related_cases: null,
    specialist_referrals: [
      {
        id: "sp-1",
        specialist: "Dr. Armen Haroutunian",
        sentDate: "12/10/2026",
        scheduledDate: "12/14/2026",
        completedDate: "12/14/2026",
        reportReceivedDate: "12/17/2026",
        reportReviewedDate: "",
        recommendations: "",
      },
    ],
    mri_referrals: [],
    xray_referrals: [],
    last_update: "2026-12-10",
  };
  rowVersion = 1;
  caseUpdates = 0;
  auditRows = [];
  downloadedPaths = [];
  forceCaseConflictCount = 0;
  allowWritesSwitch = true;

  storageFiles = new Map<string, Uint8Array>([
    [`${OWNER}/fold-p1/pm-report-armen.pdf`, PM_REPORT_PDF],
    [`${OWNER}/fold-p1/mri-cervical.pdf`, buildPdfBytes(["MRI CERVICAL SPINE", "Impression: C5-C6 disc protrusion. Recommended clinical correlation."])],
    [`${OWNER}/fold-p1/referral-armen.pdf`, buildPdfBytes(["SPECIALIST REFERRAL FORM", "Referred to Dr. Armen Haroutunian"])],
  ]);

  kvStore = new Map<string, unknown>([
    ["casemate.office-settings.v1", { officeName: "Prime Spine & Wellness - Glendale", timezone: "America/Los_Angeles" }],
    ["casemate.contact-directory.v1", [
      { id: "c-sp", name: "Dr. Armen Haroutunian", category: "Specialist", subCategory: "Pain Management", email: "armen@spine.example" },
      { id: "c-ortho", name: "Dr. Ortho", category: "Specialist", subCategory: "Orthopedic", email: "ortho@bone.example" },
    ]],
    ["casemate.files.v1", {
      folders: [
        { id: "fold-p1", name: "Boyadzhyan, Grigor", parentId: "root", isSystemFolder: true, patientId: "p1", createdAt: "2026-09-12T00:00:00Z", updatedAt: "2026-09-12T00:00:00Z" },
      ],
      files: [
        {
          id: "file-pm-1",
          folderId: "fold-p1",
          name: "Boyadzhyan, Grigor - Dr. Armen Haroutunian Report.pdf",
          storagePath: `${OWNER}/fold-p1/pm-report-armen.pdf`,
          mimeType: "application/pdf",
          sizeBytes: PM_REPORT_PDF.byteLength,
          createdAt: "2026-12-17T20:00:00Z",
          updatedAt: "2026-12-17T20:00:00Z",
        },
        {
          id: "file-mri-1",
          folderId: "fold-p1",
          name: "Boyadzhyan, Grigor - MRI Cervical.pdf",
          storagePath: `${OWNER}/fold-p1/mri-cervical.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 512,
          createdAt: "2026-12-05T10:00:00Z",
          updatedAt: "2026-12-05T10:00:00Z",
        },
        {
          id: "file-ref-1",
          folderId: "fold-p1",
          name: "Boyadzhyan, Grigor - Specialist Referral.pdf",
          storagePath: `${OWNER}/fold-p1/referral-armen.pdf`,
          mimeType: "application/pdf",
          sizeBytes: 512,
          createdAt: "2026-12-10T10:00:00Z",
          updatedAt: "2026-12-10T10:00:00Z",
        },
      ],
    }],
  ]);
}

function makeBackend(): McpBackend {
  const users: Record<string, McpUser> = {
    owner: { id: OWNER, email: "mike@glendale.example", email_confirmed_at: "2026-01-01T00:00:00Z" },
    other: { id: OTHER_USER, email: "other@glendale.example", email_confirmed_at: "2026-01-01T00:00:00Z" },
    staffView: { id: STAFF_VIEW, email: "view@glendale.example", email_confirmed_at: "2026-01-01T00:00:00Z" },
    staffNoFiles: { id: STAFF_NO_FILES, email: "nofiles@glendale.example", email_confirmed_at: "2026-01-01T00:00:00Z" },
  };
  const members: Record<string, { workspace_owner_id: string; label: string; permissions: unknown } | null> = {
    [OWNER]: null,
    [OTHER_USER]: { workspace_owner_id: OWNER, label: "Other Manager", permissions: { roleTier: "manager" } },
    [STAFF_VIEW]: { workspace_owner_id: OWNER, label: "View Only Staff", permissions: { roleTier: "staff", pages: { patients: "view", myFiles: "view" } } },
    [STAFF_NO_FILES]: { workspace_owner_id: OWNER, label: "No Files Manager", permissions: { roleTier: "manager", hiddenModules: ["files"] } },
  };

  const reader: McpReader = {
    async memberRow(uid) { return { ok: true, data: members[uid] ?? null }; },
    async profile() { return { ok: true, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) {
        if (k === "casemate.mcp-connector.v1") {
          m.set(k, { enabled: true, timezone: "America/Los_Angeles", allowWrites: allowWritesSwitch, updatedAt: "2026-12-17T00:00:00Z" });
        } else if (k === "casemate.role-settings.v1") {
          m.set(k, { rolePages: { staff: { patients: "view", myFiles: "view" }, manager: { patients: "edit", myFiles: "none" } } });
        } else if (kvStore.has(k)) {
          m.set(k, kvStore.get(k));
        }
      }
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: [row as unknown as PatientRowLite] }; },
    async appointments() { return { ok: true, data: [] }; },
    async encounters() { return { ok: true, data: [] }; },
    async files() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
    async downloadFile(storagePath) {
      downloadedPaths.push(storagePath);
      const bytes = storageFiles.get(storagePath);
      return { ok: true, data: bytes ?? null };
    },
  };

  const referrals: McpReferralWriter = {
    async caseForUpdate(_ws, pid) {
      if (pid !== row.id) return { ok: true, data: null };
      return { ok: true, data: { row: structuredClone(row), updatedAt: "v" + rowVersion } };
    },
    async updateCaseReferrals(_ws, _pid, expectedUpdatedAt, patch: { column: ReferralColumn; referrals: unknown[]; matrix: Record<string, unknown>; last_update: string }) {
      if (forceCaseConflictCount > 0) {
        forceCaseConflictCount--;
        return { ok: false, error: "changed", conflict: true };
      }
      if (expectedUpdatedAt !== "v" + rowVersion) return { ok: false, error: "changed", conflict: true };
      row[patch.column] = structuredClone(patch.referrals);
      row.matrix = structuredClone(patch.matrix);
      row.last_update = patch.last_update;
      rowVersion++;
      caseUpdates++;
      return { ok: true };
    },
    async notesSnapshot() { return { ok: true, data: { entries: [], updatedAt: null } }; },
    async notesReplace() { return { ok: true }; },
  };

  return {
    async getUser(t) { return users[t] ?? null; },
    readerFor() { return reader; },
    auditFor() { return { async append(r) { auditRows.push(r); return true; } }; },
    writerFor() {
      return {
        async insertPatient() { return { ok: false, error: "unused" }; },
        async insertAppointment() { return { ok: false, error: "unused" }; },
      };
    },
    referralsFor() { return referrals; },
    filesFor() { return NO_FILE_WRITER; },
  };
}

async function callerFor(token: string, opts: { demoOnly?: boolean; referralWrites?: boolean; confirmSecret?: string } = {}): Promise<McpCaller> {
  const res = await resolveSession(token, makeBackend(), {
    demoOnly: opts.demoOnly ?? false,
    referralWrites: opts.referralWrites ?? true,
    confirmSecret: opts.confirmSecret ?? SECRET,
  });
  assert.equal(res.ok, true, res.ok ? "" : res.message);
  return res.caller;
}

// ============================================================================
// Tests
// ============================================================================

test("tools are registered only when referralWrites is on, and instructions mention them", () => {
  const off = registeredTools({ writesEnabled: false, referralWrites: false }).map((t) => t.name);
  assert.ok(!off.includes("goat_apply_specialist_suggestion"));
  assert.ok(!off.includes("goat_confirm_apply_specialist_suggestion"));

  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_apply_specialist_suggestion"));
  assert.ok(on.includes("goat_confirm_apply_specialist_suggestion"));

  const instr = mcpInstructions(false, true);
  assert.match(instr, /goat_apply_specialist_suggestion/);
  assert.match(instr, /goat_confirm_apply_specialist_suggestion/);
});

test("end-to-end with real pdfjs-dist extraction matches UI specialistRecsSuggestion + applyRecsSuggestion exactly", async () => {
  reset();
  const c = await callerFor("owner");

  // Compute UI's exact suggestion directly for parity check
  const uiSugg = specialistRecsSuggestion({
    files: [
      {
        id: "file-pm-1",
        name: "Boyadzhyan, Grigor - Dr. Armen Haroutunian Report.pdf",
        folder: "Boyadzhyan, Grigor",
        uploaded: "2026-12-17T20:00:00Z",
        status: "read",
        method: "text",
        pages: [PM_REPORT_LINES.join("\n")],
      },
    ],
    specialist: "Dr. Armen Haroutunian",
    people: [{ name: "Dr. Armen Haroutunian", specialty: "Pain Management", referred: true, referralSent: "12/10/2026" }],
  });
  assert.equal(uiSugg.status, "found");

  // Step 1: Preview (file_id omitted — auto-selects PM report, skips MRI & referral PDFs)
  const preview = await runTool(
    applySpecialistSuggestionTool as unknown as ToolDef,
    c,
    { patient_id: "p1", contact: "Dr. Armen Haroutunian" },
    nextNow(),
  );
  assert.equal(preview.ok, true, preview.ok ? "" : preview.refusal);
  const pd = preview.data as {
    suggestion_found: boolean;
    confirm_token: string;
    preview: {
      source_file: { id: string; name: string; text_source: string };
      mode: string;
      suggestion_text: string;
      before: string;
      after: string;
    };
  };
  assert.equal(pd.suggestion_found, true);
  assert.equal(pd.preview.source_file.id, "file-pm-1");
  assert.equal(pd.preview.source_file.text_source, "pdf");
  assert.equal(pd.preview.mode, "append");
  assert.equal(pd.preview.suggestion_text, uiSugg.text);
  assert.equal(pd.preview.after, applyRecsSuggestion("", uiSugg.text));
  assert.match(pd.preview.suggestion_text, /Cervical/);
  assert.match(pd.preview.suggestion_text, /Lumbar/);
  assert.match(pd.preview.suggestion_text, /Shoulder/);
  assert.match(pd.preview.suggestion_text, /Follow up/);
  assert.equal(caseUpdates, 0, "preview must not write");

  // Privacy: never leak storagePath anywhere in preview output, and skip MRI/referral PDFs
  assert.doesNotMatch(JSON.stringify(pd), /storagePath|fold-p1\/pm-report-armen\.pdf/);
  assert.ok(!downloadedPaths.some((p) => p.includes("mri-cervical.pdf")), "should skip imaging filename");
  assert.ok(!downloadedPaths.some((p) => p.includes("referral-armen.pdf")), "should skip referral form filename");

  // Step 2: Confirm saves Recommendations with CAS & idempotency
  const confirm1 = await runTool(
    confirmApplySpecialistSuggestionTool as unknown as ToolDef,
    c,
    { confirm_token: pd.confirm_token },
    nextNow(),
  );
  assert.equal(confirm1.ok, true, confirm1.ok ? "" : confirm1.refusal);
  assert.equal(caseUpdates, 1);
  const savedRecs = (row.specialist_referrals as Array<{ recommendations: string }>)[0].recommendations;
  assert.equal(savedRecs, uiSugg.text);

  // Confirming twice is idempotent (no second write)
  const confirm2 = await runTool(
    confirmApplySpecialistSuggestionTool as unknown as ToolDef,
    c,
    { confirm_token: pd.confirm_token },
    nextNow(),
  );
  assert.equal(confirm2.ok, true);
  assert.equal((confirm2.data as { already_saved?: boolean }).already_saved, true);
  assert.equal(caseUpdates, 1);
});

test("reuses .goat-text sidecar cache (including OCR text) without downloading raw PDF", async () => {
  reset();
  const pdfPath = `${OWNER}/fold-p1/pm-report-armen.pdf`;
  const sidePath = goatSidecarPath(pdfPath)!;
  assert.equal(sidePath, `${OWNER}/.goat-text/fold-p1/pm-report-armen.pdf.json`);

  // Put sidecar JSON in storage and remove raw PDF so test proves raw PDF wasn't needed
  storageFiles.delete(pdfPath);
  storageFiles.set(
    sidePath,
    new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        path: pdfPath,
        size: 1000,
        method: "ocr",
        pages: [PM_REPORT_LINES.join("\n")],
        pageCount: 1,
        pendingOcrPages: [],
        extractedAt: "2026-12-17T20:05:00Z",
      }),
    ),
  );

  const c = await callerFor("owner");
  const preview = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(preview.ok, true);
  const pd = preview.data as { suggestion_found: boolean; preview: { source_file: { text_source: string }; suggestion_text: string } };
  assert.equal(pd.suggestion_found, true);
  assert.equal(pd.preview.source_file.text_source, "sidecar");
  assert.match(pd.preview.suggestion_text, /Cervical/);
  assert.ok(!downloadedPaths.includes(pdfPath), "raw PDF should not be downloaded when sidecar is present");
});

test("respects workspace G.O.A.T. answer prefs (showCosts: false)", async () => {
  reset();
  kvStore.set("casemate.goat-answer-prefs.v1", { showCosts: false, regionOrder: ["Lumbar", "Cervical"], updatedAt: "2026-12-17T00:00:00Z" });
  const c = await callerFor("owner");
  const preview = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(preview.ok, true);
  const text = (preview.data as { preview: { suggestion_text: string } }).preview.suggestion_text;
  assert.doesNotMatch(text, /\$4,500/);
  assert.ok(text.indexOf("Lumbar") < text.indexOf("Cervical"), "regionOrder preference should be respected");
});

test("append mode matches UI Use button (appends below existing text, no_change if already included); replace mode overwrites with warning", async () => {
  reset();
  (row.specialist_referrals as Array<{ recommendations: string }>)[0].recommendations = "Prior note from intake.";
  const c = await callerFor("owner");

  // Default mode = append
  const app = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(app.ok, true);
  const appData = app.data as { preview: { before: string; after: string; suggestion_text: string }; warnings: string[]; confirm_token: string };
  assert.equal(appData.preview.before, "Prior note from intake.");
  assert.equal(appData.preview.after, "Prior note from intake.\n\n" + appData.preview.suggestion_text);
  assert.equal(appData.warnings.length, 0);

  // Replace mode warns about overwriting
  const rep = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1", mode: "replace" }, nextNow());
  assert.equal(rep.ok, true);
  const repData = rep.data as { preview: { after: string; suggestion_text: string }; warnings: string[] };
  assert.equal(repData.preview.after, repData.preview.suggestion_text);
  assert.ok(repData.warnings.some((w) => /overwrite/i.test(w)));

  // If already included, append returns no_change
  (row.specialist_referrals as Array<{ recommendations: string }>)[0].recommendations = appData.preview.after;
  const dup = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1", mode: "append" }, nextNow());
  assert.equal(dup.ok, true);
  assert.equal((dup.data as { no_change?: boolean }).no_change, true);
  assert.equal((dup.data as { confirm_token?: string }).confirm_token, undefined);
});

test("handles scanned PDF (needs OCR), corrupt PDF, no-recs PDF, and missing file_id cleanly", async () => {
  reset();
  const c = await callerFor("owner");

  // Scanned PDF with no text layer
  storageFiles.set(`${OWNER}/fold-p1/pm-report-armen.pdf`, SCANNED_EMPTY_PDF);
  const scanned = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(scanned.ok, true);
  assert.equal((scanned.data as { suggestion_found: boolean; needs_ocr?: boolean; confirm_token?: string }).suggestion_found, false);
  assert.equal((scanned.data as { needs_ocr?: boolean }).needs_ocr, true);
  assert.equal((scanned.data as { confirm_token?: string }).confirm_token, undefined);

  // Corrupt PDF
  storageFiles.set(`${OWNER}/fold-p1/pm-report-armen.pdf`, CORRUPT_PDF);
  const corrupt = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(corrupt.ok, true);
  assert.equal((corrupt.data as { suggestion_found: boolean; status: string }).suggestion_found, false);
  assert.equal((corrupt.data as { status: string }).status, "parse-failed");

  // PDF with text but no recommendations
  storageFiles.set(`${OWNER}/fold-p1/pm-report-armen.pdf`, NO_RECS_PDF);
  const noRecs = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(noRecs.ok, true);
  assert.equal((noRecs.data as { suggestion_found: boolean; status: string }).suggestion_found, false);
  assert.equal((noRecs.data as { status: string }).status, "no-recs");

  // Unknown file_id returns file-not-found + available_files
  const missing = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "does-not-exist" }, nextNow());
  assert.equal(missing.ok, true);
  assert.equal((missing.data as { status: string; available_files: unknown[] }).status, "file-not-found");
  assert.ok((missing.data as { available_files: unknown[] }).available_files.length > 0);
});

test("multiple specialist referrals without selector returns needs_choice", async () => {
  reset();
  (row.specialist_referrals as unknown[]).push({
    id: "sp-2",
    specialist: "Dr. Ortho",
    sentDate: "12/12/2026",
    recommendations: "",
  });
  const c = await callerFor("owner");
  const res = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1" }, nextNow());
  assert.equal(res.ok, true);
  assert.equal((res.data as { needs_choice?: boolean; referrals?: unknown[] }).needs_choice, true);
  assert.equal((res.data as { referrals?: unknown[] }).referrals?.length, 2);
});

test("confirm retries CAS conflict, refuses if Recommendations changed since preview, and validates token", async () => {
  reset();
  const c = await callerFor("owner");
  const preview = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(preview.ok, true);
  const token = (preview.data as { confirm_token: string }).confirm_token;

  // Tampered token refused
  const bad = await runTool(confirmApplySpecialistSuggestionTool as unknown as ToolDef, c, { confirm_token: token + "x" }, nextNow());
  assert.equal(bad.ok, false);

  // Wrong user refused
  const other = await callerFor("other");
  const wrongUser = await runTool(confirmApplySpecialistSuggestionTool as unknown as ToolDef, other, { confirm_token: token }, nextNow());
  assert.equal(wrongUser.ok, false);

  // Expired token refused
  const expired = await runTool(
    confirmApplySpecialistSuggestionTool as unknown as ToolDef,
    c,
    { confirm_token: token },
    new Date(clockMs + 60 * 60 * 1000),
  );
  assert.equal(expired.ok, false);

  // CAS conflict retried and succeeds
  forceCaseConflictCount = 1;
  const okAfterRetry = await runTool(confirmApplySpecialistSuggestionTool as unknown as ToolDef, c, { confirm_token: token }, nextNow());
  assert.equal(okAfterRetry.ok, true, okAfterRetry.ok ? "" : okAfterRetry.refusal);
  assert.equal(caseUpdates, 1);

  // Changed since preview refused
  reset();
  const p2 = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, c, { patient_id: "p1", file_id: "file-pm-1" }, nextNow());
  assert.equal(p2.ok, true);
  (row.specialist_referrals as Array<{ recommendations: string }>)[0].recommendations = "Edited in UI concurrently.";
  const conflict = await runTool(
    confirmApplySpecialistSuggestionTool as unknown as ToolDef,
    c,
    { confirm_token: (p2.data as { confirm_token: string }).confirm_token },
    nextNow(),
  );
  assert.equal(conflict.ok, false);
  assert.match(conflict.refusal, /changed since the preview/i);
});

test("gates: G.O.A.T.+ Write switch off, view-only role, and hidden My Files role are all refused", async () => {
  reset();
  allowWritesSwitch = false;
  const ownerOff = await callerFor("owner");
  const rOff = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, ownerOff, { patient_id: "p1" }, nextNow());
  assert.equal(rOff.ok, false);

  reset();
  const viewOnly = await callerFor("staffView");
  const rView = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, viewOnly, { patient_id: "p1" }, nextNow());
  assert.equal(rView.ok, false);

  const noFiles = await callerFor("staffNoFiles");
  const rNoFiles = await runTool(applySpecialistSuggestionTool as unknown as ToolDef, noFiles, { patient_id: "p1" }, nextNow());
  assert.equal(rNoFiles.ok, false);
  assert.match(rNoFiles.refusal, /My Files/i);
});

test("custom extractor injection works cleanly via prepareApplySpecialistSuggestion", async () => {
  reset();
  const c = await callerFor("owner");
  let called = false;
  const res = await prepareApplySpecialistSuggestion(
    c,
    { patient_id: "p1", file_id: "file-pm-1" },
    nextNow(),
    async () => {
      called = true;
      return { pages: [PM_REPORT_LINES.join("\n")], pageCount: 1, scannedPages: [] };
    },
  );
  assert.equal(res.ok, true);
  assert.equal(called, true);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log("  ok:", name);
    } catch (e) {
      console.error("FAIL:", name);
      console.error(e);
      process.exitCode = 1;
    }
  }
  console.log(`${pass}/${tests.length} passed`);
})();
