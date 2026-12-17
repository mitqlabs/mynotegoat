/**
 * G.O.A.T.+ fast-path Patient File upload and Referral Findings / Specialist
 * Recommendations tools (GOA-134). Fictional data only, in-memory stand-ins.
 * Run: npx tsx scripts/tests/mcp-files-and-findings.test.ts
 */
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AuditRowInput, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter, ReferralColumn } from "../../src/lib/mcp/referral-writer";
import type { McpFileWriter } from "../../src/lib/mcp/file-writer";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import {
  buildPatientUploadFileName,
  confirmUpdateReferralFindingsTool,
  confirmUploadPatientFileTool,
  MAX_PATIENT_FILE_BYTES,
  updateReferralFindingsTool,
  uploadPatientFileTool,
} from "../../src/lib/mcp/tools/files-and-findings-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF_VIEW = "33333333-3333-4333-8333-333333333333";
const STAFF_PATIENTS_ONLY = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-17T21:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

type Row = Record<string, unknown> & { id: string };
let row: Row;
let rowVersion: number;
let kvStore: Map<string, { value: unknown; v: number }>;
let uploads: Array<{ path: string; bytes: Uint8Array; contentType?: string }>;
let caseUpdates: number;
let auditRows: AuditRowInput[];
let forceKvConflictCount: number;
let forceCaseConflictCount: number;
let allowWritesSwitch: boolean;
let officeNameSetting: string;

const SAMPLE_PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n");
const SAMPLE_PDF_B64 = Buffer.from(SAMPLE_PDF_BYTES).toString("base64");
const SAMPLE_PDF_SHA = hash("sha256", SAMPLE_PDF_BYTES, "hex");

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
        scheduledDate: "12/18/2026",
        completedDate: "",
        reportReceivedDate: "",
        reportReviewedDate: "",
        recommendations: "",
        findings: "",
      },
    ],
    mri_referrals: [
      {
        id: "mri-1",
        center: "Insight Imaging Center",
        sentDate: "12/01/2026",
        regions: ["Cervical", "Lumbar"],
        scheduledDate: "12/05/2026",
        doneDate: "12/05/2026",
        reportReceivedDate: "12/17/2026",
        reportReviewedDate: "",
        findings: "",
      },
      {
        id: "mri-2",
        center: "Insight Imaging Center",
        sentDate: "12/10/2026",
        regions: ["Right Shoulder"],
        scheduledDate: "",
        doneDate: "",
        reportReceivedDate: "",
        reportReviewedDate: "",
        findings: "Existing shoulder finding.",
      },
    ],
    xray_referrals: [
      {
        id: "xr-1",
        center: "Glendale X-Ray",
        sentDate: "09/15/2026",
        regions: ["Cervical"],
        scheduledDate: "",
        doneDate: "09/16/2026",
        reportReceivedDate: "09/17/2026",
        reportReviewedDate: "",
        findings: "",
      },
    ],
  };
  rowVersion = 1;
  kvStore = new Map();
  kvStore.set("casemate.files.v1", {
    value: {
      folders: [{ id: "f-p1", name: "Boyadzhyan, Grigor", patientId: "p1", isSystemFolder: true }],
      files: [],
    },
    v: 1,
  });
  uploads = [];
  caseUpdates = 0;
  auditRows = [];
  forceKvConflictCount = 0;
  forceCaseConflictCount = 0;
  allowWritesSwitch = true;
  officeNameSetting = "Demo Office";
}
reset();

const contacts = [
  { id: "c1", name: "Lantern Law", category: "Attorney", email: "intake@lantern.example" },
  { id: "c2", name: "Dr. Armen Haroutunian", category: "Specialist", email: "armen@example.test" },
  { id: "c3", name: "Insight Imaging Center", category: "Imaging Center", email: "insight@example.test" },
  { id: "c4", name: "Glendale X-Ray", category: "Imaging Center", email: "gxray@example.test" },
];

const referralsWriter: McpReferralWriter = {
  async caseForUpdate(_ws, pid) {
    return { ok: true, data: pid === row.id ? { row: structuredClone(row), updatedAt: "v" + rowVersion } : null };
  },
  async updateCaseReferrals(_ws, pid, expectedUpdatedAt, patch: { column: ReferralColumn; referrals: unknown[]; matrix: Record<string, unknown>; last_update: string }) {
    if (pid !== row.id) return { ok: false, error: "not found" };
    if (forceCaseConflictCount > 0) {
      forceCaseConflictCount -= 1;
      rowVersion += 1;
      return { ok: false, error: "changed since it was read", conflict: true };
    }
    if (expectedUpdatedAt !== "v" + rowVersion) return { ok: false, error: "changed since it was read", conflict: true };
    row[patch.column] = structuredClone(patch.referrals);
    row.matrix = structuredClone(patch.matrix);
    row.last_update = patch.last_update;
    rowVersion += 1;
    caseUpdates += 1;
    return { ok: true };
  },
  async notesSnapshot() {
    return { ok: false, error: "not used" };
  },
  async notesReplace() {
    return { ok: false, error: "not used" };
  },
};

const filesWriter: McpFileWriter = {
  async kvSnapshot(_ws, key) {
    const e = kvStore.get(key);
    return { ok: true, data: { value: e ? structuredClone(e.value) : null, updatedAt: e ? "v" + e.v : null } };
  },
  async kvReplace(_ws, key, value, expected) {
    if (forceKvConflictCount > 0) {
      forceKvConflictCount -= 1;
      const cur = kvStore.get(key);
      if (cur) cur.v += 1;
      return { ok: false, error: "changed", conflict: true };
    }
    const e = kvStore.get(key);
    if (expected === null ? Boolean(e) : !e || "v" + e.v !== expected) return { ok: false, error: "changed", conflict: true };
    kvStore.set(key, { value: structuredClone(value), v: (e?.v ?? 0) + 1 });
    return { ok: true };
  },
  async uploadPdf(path, bytes, contentType) {
    if (uploads.some((u) => u.path === path)) return { ok: false, error: "The resource already exists" };
    uploads.push({ path, bytes: new Uint8Array(bytes), contentType });
    return { ok: true };
  },
  async signedUrl(path) {
    return "https://files.example.test/" + path;
  },
};

function backend(): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "owner@example.test", email_confirmed_at: "2026-01-01" },
    "tok-staff-view": { id: STAFF_VIEW, email: "staff@example.test", email_confirmed_at: "2026-01-01" },
    "tok-staff-patients": { id: STAFF_PATIENTS_ONLY, email: "staff2@example.test", email_confirmed_at: "2026-01-01" },
  };
  const reader = {
    async memberRow(uid: string) {
      if (uid === STAFF_VIEW) return { ok: true as const, data: { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", pages: { patients: "view", myFiles: "view" } } } };
      if (uid === STAFF_PATIENTS_ONLY) {
        return { ok: true as const, data: { workspace_owner_id: OWNER, label: "Manager Patients", permissions: { roleTier: "manager" } } };
      }
      return { ok: true as const, data: null };
    },
    async profile() {
      return { ok: true as const, data: { approval_status: "approved", is_admin: false } };
    },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.role-settings.v1": { rolePages: { staff: { patients: "view", myFiles: "view" }, manager: { patients: "edit", myFiles: "view" } } },
        "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles", allowWrites: allowWritesSwitch },
        "casemate.contact-directory.v1": contacts,
        "casemate.office-settings.v1": { officeName: officeNameSetting },
      };
      for (const [k, e] of kvStore) all[k] = e.value;
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: [structuredClone(row) as unknown as PatientRowLite] };
    },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => ({ insertPatient: async () => ({ ok: false as const, error: "no" }), insertAppointment: async () => ({ ok: false as const, error: "no" }) }),
    referralsFor: () => referralsWriter,
    filesFor: () => filesWriter,
    auditFor: () => ({
      append: async (entry: AuditRowInput) => {
        auditRows.push(entry);
        return true;
      },
    }),
  } as McpBackend;
}

async function caller(
  token = "tok-owner",
  opts: { demoOnly?: boolean; confirmSecret?: string; referralWrites?: boolean } = {},
): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), {
    demoOnly: opts.demoOnly ?? false,
    confirmSecret: opts.confirmSecret ?? SECRET,
    referralWrites: opts.referralWrites ?? true,
  });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test assertions inspect JSON payloads
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown, at = NOW): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, at)) as never;
}

// ============================================================================
// Registry & instructions
// ============================================================================

test("registry: all 4 new tools only when referralWrites is on; instructions updated", () => {
  const off = registeredTools({ writesEnabled: false }).map((t) => t.name);
  const phase2Only = registeredTools({ writesEnabled: true, referralWrites: false }).map((t) => t.name);
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  const newNames = [
    "goat_upload_patient_file",
    "goat_confirm_upload_patient_file",
    "goat_update_referral_findings",
    "goat_confirm_update_referral_findings",
  ];
  for (const n of newNames) {
    assert.ok(!off.includes(n), "off should not include " + n);
    assert.ok(!phase2Only.includes(n), "phase2-only should not include " + n);
    assert.ok(on.includes(n), "referralWrites should include " + n);
  }
  assert.match(mcpInstructions(false, true), /goat_upload_patient_file/);
  assert.match(mcpInstructions(false, true), /goat_update_referral_findings/);
  assert.doesNotMatch(mcpInstructions(false), /goat_upload_patient_file/);
});

// ============================================================================
// Auto-naming helper
// ============================================================================

test("auto-naming: matches NoteGoat exact convention for MRI, X-Ray, Specialist, and avoids double prefix", () => {
  const pt = { dateOfLoss: "09/09/2026", fullName: "Boyadzhyan, Grigor", matrix: {} };
  const mri = buildPatientUploadFileName({ label: "MRI REPORT", mime: "application/pdf" }, pt);
  assert.ok(mri.ok);
  assert.equal(mri.fileName, "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf");

  const xray = buildPatientUploadFileName({ label: "X-RAY REPORT", mime: "application/pdf" }, pt);
  assert.ok(xray.ok);
  assert.equal(xray.fileName, "090926BOGR Boyadzhyan, Grigor - X-RAY REPORT.pdf");

  const spec = buildPatientUploadFileName({ label: "SPECIALIST VISIT NOTE", mime: "application/pdf" }, pt);
  assert.ok(spec.ok);
  assert.equal(spec.fileName, "090926BOGR Boyadzhyan, Grigor - SPECIALIST VISIT NOTE.pdf");

  // Already prefixed does not double-prefix
  const already = buildPatientUploadFileName({ fileName: "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf", mime: "application/pdf" }, pt);
  assert.ok(already.ok);
  assert.equal(already.fileName, "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf");

  // Image extension
  const img = buildPatientUploadFileName({ label: "ID Card", mime: "image/jpeg" }, pt);
  assert.ok(img.ok);
  assert.equal(img.fileName, "090926BOGR Boyadzhyan, Grigor - ID Card.jpg");
});

// ============================================================================
// Upload Patient File
// ============================================================================

test("upload patient file: preview with file_base64 (tiny token, no base64 inside) -> confirm -> uploads & logs", async () => {
  reset();
  const c = await caller();
  // Create a 300 KB PDF to prove confirm_token stays tiny
  const bigPdf = new Uint8Array(300 * 1024);
  bigPdf.set(new TextEncoder().encode("%PDF-1.4\n"));
  const bigB64 = Buffer.from(bigPdf).toString("base64");
  const bigSha = hash("sha256", bigPdf, "hex");

  const prev = await run(uploadPatientFileTool, c, {
    patient: "Boyadzhyan, Grigor",
    label: "MRI REPORT",
    file_base64: "data:application/pdf;base64," + bigB64,
  });
  assert.ok(prev.ok, prev.refusal);
  assert.equal(prev.data!.nothing_saved_yet, true);
  assert.equal(prev.data!.preview.file_name, "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf");
  assert.equal(prev.data!.preview.sha256, bigSha);
  assert.equal(prev.data!.preview.size_bytes, bigPdf.byteLength);
  assert.ok(prev.data!.confirm_token.length < 700, "confirm_token must stay tiny, got " + prev.data!.confirm_token.length);
  assert.equal(uploads.length, 0, "preview uploads nothing");

  const conf = await run(confirmUploadPatientFileTool, c, {
    confirm_token: prev.data!.confirm_token,
    file_base64: bigB64,
  });
  assert.ok(conf.ok, conf.refusal);
  assert.equal(conf.data!.saved, true);
  assert.equal(conf.data!.file.file_name, "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].contentType, "application/pdf");
  assert.match(uploads[0].path, new RegExp("^" + OWNER + "/f-p1/" + NOW.getTime() + "-090926BOGR_Boyadzhyan"));

  const filesState = kvStore.get("casemate.files.v1")!.value as { files: Array<Record<string, unknown>> };
  assert.equal(filesState.files.length, 1);
  assert.equal(filesState.files[0].name, "090926BOGR Boyadzhyan, Grigor - MRI REPORT.pdf");
  assert.equal(filesState.files[0].folderId, "f-p1");
  assert.equal(filesState.files[0].mimeType, "application/pdf");
  assert.equal(filesState.files[0].sizeBytes, bigPdf.byteLength);

  // Activity Log recorded both preview and confirm
  assert.equal(auditRows.length, 2);
  assert.equal(auditRows[0].action, "connector.goat_upload_patient_file");
  assert.equal(auditRows[1].action, "connector.goat_confirm_upload_patient_file");
});

test("upload patient file: preview with file_sha256 + file_size_bytes (no base64) -> confirm with file_base64", async () => {
  reset();
  const c = await caller();
  const prev = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "X-RAY REPORT",
    file_sha256: SAMPLE_PDF_SHA,
    file_size_bytes: SAMPLE_PDF_BYTES.byteLength,
  });
  assert.ok(prev.ok, prev.refusal);
  assert.equal(prev.data!.preview.file_name, "090926BOGR Boyadzhyan, Grigor - X-RAY REPORT.pdf");

  const conf = await run(confirmUploadPatientFileTool, c, {
    confirm_token: prev.data!.confirm_token,
    file_base64: SAMPLE_PDF_B64,
  });
  assert.ok(conf.ok, conf.refusal);
  assert.equal(uploads.length, 1);

  // Idempotent repeat confirm adds nothing
  const repeat = await run(confirmUploadPatientFileTool, c, {
    confirm_token: prev.data!.confirm_token,
    file_base64: SAMPLE_PDF_B64,
  });
  assert.ok(repeat.ok, repeat.refusal);
  assert.equal(repeat.data!.already_saved, true);
  assert.equal(uploads.length, 1, "no second storage upload on repeat");
  const filesState = kvStore.get("casemate.files.v1")!.value as { files: unknown[] };
  assert.equal(filesState.files.length, 1, "no duplicate file record on repeat");
});

test("upload patient file: SHA-256 mismatch on confirm refuses and writes nothing", async () => {
  reset();
  const c = await caller();
  const prev = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "MRI REPORT",
    file_sha256: SAMPLE_PDF_SHA,
    file_size_bytes: SAMPLE_PDF_BYTES.byteLength,
  });
  assert.ok(prev.ok);

  const altered = new TextEncoder().encode("%PDF-1.4\nDIFFERENT CONTENT\n%%EOF");
  const conf = await run(confirmUploadPatientFileTool, c, {
    confirm_token: prev.data!.confirm_token,
    file_base64: Buffer.from(altered).toString("base64"),
  });
  assert.equal(conf.ok, false);
  assert.match(conf.refusal!, /SHA-256|mismatch/i);
  assert.equal(uploads.length, 0);
});

test("upload patient file: size limit, MIME type, PDF header, duplicate warning, and CAS retry", async () => {
  reset();
  const c = await caller();

  // Over 3 MB rejected
  const tooBig = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "MRI REPORT",
    file_sha256: SAMPLE_PDF_SHA,
    file_size_bytes: MAX_PATIENT_FILE_BYTES + 1,
  });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.refusal!, /3 MB/);

  // Unsupported MIME type rejected
  const badMime = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "script",
    content_type: "application/javascript",
    file_sha256: SAMPLE_PDF_SHA,
    file_size_bytes: 100,
  });
  assert.equal(badMime.ok, false);
  assert.match(badMime.refusal!, /isn't supported/);

  // Non-PDF bytes when PDF expected rejected
  const badPdf = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "MRI REPORT",
    file_base64: Buffer.from("not a pdf at all").toString("base64"),
  });
  assert.equal(badPdf.ok, false);
  assert.match(badPdf.refusal!, /%PDF-/);

  // Transient KV conflict retries cleanly
  forceKvConflictCount = 1;
  const prev = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "MRI REPORT",
    file_base64: SAMPLE_PDF_B64,
  });
  assert.ok(prev.ok);
  const conf = await run(confirmUploadPatientFileTool, c, {
    confirm_token: prev.data!.confirm_token,
    file_base64: SAMPLE_PDF_B64,
  });
  assert.ok(conf.ok, conf.refusal);

  // Previewing same name again warns already_in_patient_files
  const prevDup = await run(uploadPatientFileTool, c, {
    patient: "p1",
    label: "MRI REPORT",
    file_base64: SAMPLE_PDF_B64,
  });
  assert.ok(prevDup.ok);
  assert.match(prevDup.data!.already_in_patient_files, /already in Patient Files/);
});

// ============================================================================
// Referral Findings & Specialist Recommendations
// ============================================================================

test("referral findings: MRI/CT disambiguation, replace, append, and idempotency", async () => {
  reset();
  const c = await caller();

  // Ambiguous: 2 Insight Imaging Center MRI referrals -> returns needs_choice
  const ambig = await run(updateReferralFindingsTool, c, {
    patient: "Boyadzhyan, Grigor",
    type: "mri_ct",
    contact: "Insight Imaging Center",
    findings: "Cervical:\n1. C5-6 disc bulge.",
  });
  assert.ok(ambig.ok);
  assert.equal(ambig.data!.needs_choice, true);
  assert.equal(ambig.data!.referrals.length, 2);
  assert.equal(caseUpdates, 0);

  // Disambiguate by current_sent_date
  const mriText = "Cervical:\n1. C5-6 3mm disc protrusion.\n\nLumbar:\n1. L4-5 disc bulge.";
  const prev = await run(updateReferralFindingsTool, c, {
    patient: "Boyadzhyan, Grigor",
    type: "mri_ct",
    contact: "Insight Imaging Center",
    current_sent_date: "12/01/2026",
    findings: mriText,
  });
  assert.ok(prev.ok, prev.refusal);
  assert.equal(prev.data!.preview.field, "findings");
  assert.equal(prev.data!.preview.before, "");
  assert.equal(prev.data!.preview.after, mriText);
  assert.equal(prev.data!.warnings.length, 0);

  const conf = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: prev.data!.confirm_token });
  assert.ok(conf.ok, conf.refusal);
  assert.equal(conf.data!.saved, true);
  assert.equal(conf.data!.field, "findings");
  assert.equal(caseUpdates, 1);
  assert.equal((row.mri_referrals as Array<Record<string, unknown>>)[0].findings, mriText);
  // Matrix untouched
  assert.deepEqual(row.matrix, { initialExam: "2026-09-12", mri: "2026-12-01" });

  // Repeat confirm is idempotent
  const rep = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: prev.data!.confirm_token });
  assert.ok(rep.ok);
  assert.equal(rep.data!.already_saved, true);
  assert.equal(caseUpdates, 1);

  // Append mode adds \n\n separator
  const prevAppend = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "mri_ct",
    referral_id: "mri-1",
    text: "Thoracic:\n1. Unremarkable.",
    mode: "append",
  });
  assert.ok(prevAppend.ok);
  assert.equal(prevAppend.data!.preview.after, mriText + "\n\nThoracic:\n1. Unremarkable.");
  const confAppend = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: prevAppend.data!.confirm_token });
  assert.ok(confAppend.ok);
  assert.equal((row.mri_referrals as Array<Record<string, unknown>>)[0].findings, mriText + "\n\nThoracic:\n1. Unremarkable.");

  // Overwrite warning when replacing non-empty text
  const prevOverwrite = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "mri_ct",
    referral_id: "mri-2",
    text: "Updated shoulder findings.",
    mode: "replace",
  });
  assert.ok(prevOverwrite.ok);
  assert.ok(prevOverwrite.data!.warnings.some((w: string) => /overwrite existing Findings/i.test(w)));
});

test("referral findings: X-Ray findings and Specialist recommendations (NOT findings)", async () => {
  reset();
  const c = await caller();

  // X-Ray findings
  const xrPrev = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "xray",
    contact: "Glendale X-Ray",
    text: "Cervical:\n1. Loss of normal cervical lordosis.",
  });
  assert.ok(xrPrev.ok, xrPrev.refusal);
  assert.equal(xrPrev.data!.preview.field, "findings");
  const xrConf = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: xrPrev.data!.confirm_token });
  assert.ok(xrConf.ok, xrConf.refusal);
  assert.equal((row.xray_referrals as Array<Record<string, unknown>>)[0].findings, "Cervical:\n1. Loss of normal cervical lordosis.");

  // Specialist recommendations
  const spPrev = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "specialist",
    contact: "Dr. Armen Haroutunian",
    recommendations: "1. Continue conservative care 4 weeks.\n2. Consider LESI if no improvement.",
  });
  assert.ok(spPrev.ok, spPrev.refusal);
  assert.equal(spPrev.data!.preview.field, "recommendations");
  const spConf = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: spPrev.data!.confirm_token });
  assert.ok(spConf.ok, spConf.refusal);
  const spEntry = (row.specialist_referrals as Array<Record<string, unknown>>)[0];
  assert.equal(spEntry.recommendations, "1. Continue conservative care 4 weeks.\n2. Consider LESI if no improvement.");
  assert.equal(spEntry.findings, "", "Specialist findings must stay untouched");
});

test("referral findings: refuses if field changed since preview; handles CAS retry", async () => {
  reset();
  const c = await caller();

  const prev = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "xray",
    referral_id: "xr-1",
    text: "New X-Ray findings",
  });
  assert.ok(prev.ok);

  // Someone else edits findings in the app before confirm
  (row.xray_referrals as Array<Record<string, unknown>>)[0].findings = "Edited by nurse in app";
  const conflict = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: prev.data!.confirm_token });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, "conflict");
  assert.match(conflict.refusal!, /changed since the preview/);

  // Transient CAS conflict retries cleanly
  reset();
  forceCaseConflictCount = 1;
  const prev2 = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "xray",
    referral_id: "xr-1",
    text: "Clean retry findings",
  });
  assert.ok(prev2.ok);
  const conf2 = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: prev2.data!.confirm_token });
  assert.ok(conf2.ok, conf2.refusal);
  assert.equal((row.xray_referrals as Array<Record<string, unknown>>)[0].findings, "Clean retry findings");
});

// ============================================================================
// Tokens & write gates
// ============================================================================

test("tokens: expired, tampered, wrong-tool, and wrong-user tokens refused", async () => {
  reset();
  const c = await caller();
  const prev = await run(updateReferralFindingsTool, c, {
    patient: "p1",
    type: "xray",
    referral_id: "xr-1",
    text: "Test",
  });
  assert.ok(prev.ok);
  const tok = prev.data!.confirm_token as string;

  // Expired (+16 min)
  const exp = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: tok }, new Date(NOW.getTime() + 16 * 60_000));
  assert.equal(exp.ok, false);
  assert.equal(exp.reason, "expired");

  // Tampered
  const bad = await run(confirmUpdateReferralFindingsTool, c, { confirm_token: tok.slice(0, -4) + "AAAA" });
  assert.equal(bad.ok, false);

  // Wrong tool (findings token passed to file upload confirm)
  const wrongTool = await run(confirmUploadPatientFileTool, c, { confirm_token: tok, file_base64: SAMPLE_PDF_B64 });
  assert.equal(wrongTool.ok, false);
  assert.match(wrongTool.refusal!, /different kind of save/);

  // Wrong user
  const staffPatients = await caller("tok-staff-patients");
  const wrongUser = await run(confirmUpdateReferralFindingsTool, staffPatients, { confirm_token: tok });
  assert.equal(wrongUser.ok, false);
  assert.match(wrongUser.refusal!, /different NoteGoat login/);
});

test("gates: allowWrites off, role permissions, demo-only, and referralWrites off", async () => {
  // allowWrites off
  reset();
  allowWritesSwitch = false;
  const cOff = await caller();
  assert.equal((await run(uploadPatientFileTool, cOff, { patient: "p1", label: "MRI REPORT", file_base64: SAMPLE_PDF_B64 })).ok, false);
  assert.equal((await run(updateReferralFindingsTool, cOff, { patient: "p1", type: "xray", referral_id: "xr-1", text: "X" })).ok, false);

  // Staff with patients:view cannot use either tool
  reset();
  const cStaffView = await caller("tok-staff-view");
  assert.equal((await run(uploadPatientFileTool, cStaffView, { patient: "p1", label: "MRI REPORT", file_base64: SAMPLE_PDF_B64 })).ok, false);
  assert.equal((await run(updateReferralFindingsTool, cStaffView, { patient: "p1", type: "xray", referral_id: "xr-1", text: "X" })).ok, false);

  // Staff with patients:edit + myFiles:view CAN update findings, CANNOT upload patient files
  const cStaffPatients = await caller("tok-staff-patients");
  assert.equal((await run(updateReferralFindingsTool, cStaffPatients, { patient: "p1", type: "xray", referral_id: "xr-1", text: "X" })).ok, true);
  const noFiles = await run(uploadPatientFileTool, cStaffPatients, { patient: "p1", label: "MRI REPORT", file_base64: SAMPLE_PDF_B64 });
  assert.equal(noFiles.ok, false);
  assert.equal(noFiles.reason, "role");

  // Demo-only blocks non-demo office at session AND at tool gate
  reset();
  officeNameSetting = "Prime Spine Wellness";
  const sessBlocked = await resolveSession("tok-owner", backend(), { demoOnly: true, confirmSecret: SECRET, referralWrites: true });
  assert.equal(sessBlocked.ok, false);
  const cNonDemo: McpCaller = { ...(await caller("tok-owner", { demoOnly: false })), demoOnly: true, isDemoOffice: false };
  assert.equal((await run(uploadPatientFileTool, cNonDemo, { patient: "p1", label: "MRI REPORT", file_base64: SAMPLE_PDF_B64 })).ok, false);
  assert.equal((await run(updateReferralFindingsTool, cNonDemo, { patient: "p1", type: "xray", referral_id: "xr-1", text: "X" })).ok, false);

  // referralWrites flag off blocks both
  reset();
  const cFlagOff = await caller("tok-owner", { referralWrites: false });
  assert.equal((await run(uploadPatientFileTool, cFlagOff, { patient: "p1", label: "MRI REPORT", file_base64: SAMPLE_PDF_B64 })).ok, false);
  assert.equal((await run(updateReferralFindingsTool, cFlagOff, { patient: "p1", type: "xray", referral_id: "xr-1", text: "X" })).ok, false);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    pass += 1;
    console.log("ok - " + name);
  }
  console.log("\n" + pass + "/" + tests.length + " mcp-files-and-findings tests passed.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
