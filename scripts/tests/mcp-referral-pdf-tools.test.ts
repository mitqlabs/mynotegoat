/**
 * G.O.A.T.+ referral PDF + Outlook draft helper (preview + confirm, off by default).
 * Fictional data only; the PDF printer is a stand-in here (the real one is proven
 * against Generate PDF in /workspace/notegoat-shots/goat-referral-pdf).
 * Run: npx tsx scripts/tests/mcp-referral-pdf-tools.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import type { McpFileWriter } from "../../src/lib/mcp/file-writer";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import {
  cleanSignatureHtml,
  confirmReferralPdfTool,
  confirmReferralSignatureTool,
  makeReferralPdfTool,
  OUTLOOK_DRAFT_STEPS,
  pdfFileNameForTitle,
  referralEmailDraftTool,
  saveReferralSignatureTool,
  setReferralPdfRendererForTests,
  SIGNATURES_KEY,
} from "../../src/lib/mcp/tools/referral-pdf-tools";
import { buildSpecialistReferralDocument } from "../../src/lib/referral-document";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-16T20:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

type Row = Record<string, unknown> & { id: string };
let row: Row;
let kvStore: Map<string, { value: unknown; v: number }>;
let uploads: string[];
let kvWrites: string[];
let printed: string[];

function reset() {
  row = {
    id: "p1", full_name: "Quill, Rosa", dob: "01/02/1990", sex: null, phone: "", email: null, address: null, attorney: "Lantern Law", case_status: "Active",
    date_of_loss: "10/01/2026", matrix: { initialExam: "2026-10-05" }, alerts: null, is_cash_patient: false, location_id: null, related_cases: null,
    specialist_referrals: [
      { id: "sp-1", specialist: "Dr. Oak", sentDate: "12/15/2026", scheduledDate: "", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "", includeImaging: true },
    ],
    mri_referrals: [{ id: "mri-1", center: "Cedar Imaging", sentDate: "12/15/2026", regions: ["Cervical"], scheduledDate: "", doneDate: "", reportReceivedDate: "", reportReviewedDate: "" }],
    xray_referrals: [],
  };
  kvStore = new Map();
  kvStore.set("casemate.files.v1", { value: { folders: [{ id: "f-p1", name: "Quill, Rosa", patientId: "p1", isSystemFolder: true }], files: [] }, v: 1 });
  uploads = [];
  kvWrites = [];
  printed = [];
}
reset();

const contacts = [
  { id: "c1", name: "Lantern Law", category: "Attorney", phone: "555-0100", email: "intake@lantern.example" },
  { id: "c2", name: "Dr. Oak", category: "Specialist", phone: "555-0101", fax: "555-0102", address: "1 Oak St", email: "oak@example.test" },
  { id: "c4", name: "Cedar Imaging", category: "Imaging Center", phone: "555-0103", email: "cedar@example.test" },
];
const referralWritesSwitch = true;

const referrals: McpReferralWriter = {
  async caseForUpdate(_ws, pid) {
    return { ok: true, data: pid === row.id ? { row: structuredClone(row), updatedAt: "v1" } : null };
  },
  async updateCaseReferrals() {
    return { ok: false, error: "not used here" };
  },
  async notesSnapshot() {
    return { ok: false, error: "not used here" };
  },
  async notesReplace() {
    return { ok: false, error: "not used here" };
  },
};

const files: McpFileWriter = {
  async kvSnapshot(_ws, key) {
    const e = kvStore.get(key);
    return { ok: true, data: { value: e ? structuredClone(e.value) : null, updatedAt: e ? "v" + e.v : null } };
  },
  async kvReplace(_ws, key, value, expected) {
    const e = kvStore.get(key);
    if (expected === null ? Boolean(e) : !e || "v" + e.v !== expected) return { ok: false, error: "changed", conflict: true };
    kvStore.set(key, { value: structuredClone(value), v: (e?.v ?? 0) + 1 });
    kvWrites.push(key);
    return { ok: true };
  },
  async uploadPdf(path) {
    if (uploads.includes(path)) return { ok: false, error: "The resource already exists" };
    uploads.push(path);
    return { ok: true };
  },
  async signedUrl(path) {
    return "https://files.example.test/" + path;
  },
};

function backend(): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" },
    "tok-staff": { id: STAFF, email: "s@example.test", email_confirmed_at: "2026-01-01" },
  };
  const reader = {
    async memberRow(uid: string) {
      return { ok: true as const, data: uid === STAFF ? { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", pages: { patients: "view" } } } : null };
    },
    async profile() {
      return { ok: true as const, data: { approval_status: "approved", is_admin: false } };
    },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.role-settings.v1": { rolePages: { staff: { patients: "view" } } },
        "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles", allowWrites: true },
        "casemate.contact-directory.v1": contacts,
        "casemate.office-settings.v1": { officeName: "Test Office" },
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
    referralsFor: () => referrals,
    filesFor: () => files,
    auditFor: () => ({ append: async () => true }),
  } as McpBackend;
}

async function caller(token = "tok-owner"): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), { demoOnly: false, confirmSecret: SECRET, referralWrites: referralWritesSwitch });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test results are loose JSON
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown, at = NOW): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, at)) as never;
}

setReferralPdfRendererForTests(async (html) => {
  printed.push(html);
  return new TextEncoder().encode("%PDF-1.4 fake " + html.length);
});

test("file name: the same as Chrome's Save as PDF from the print window title", () => {
  assert.equal(pdfFileNameForTitle("Quill, Rosa - Specialist Referral"), "Quill, Rosa - Specialist Referral.pdf");
  assert.equal(pdfFileNameForTitle('A/B: "C"? <D>|E*'), "A_B_ _C__ _D__E_.pdf");
  assert.equal(pdfFileNameForTitle(""), "Document.pdf");
});

test("registry: the 4 saving tools only with the referral switch; the email helper is read-only", () => {
  const off = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(off.includes("goat_referral_email_draft"));
  for (const n of ["goat_make_referral_pdf", "goat_confirm_referral_pdf", "goat_save_referral_signature", "goat_confirm_referral_signature"]) assert.ok(!off.includes(n), n);
  const on = registeredTools({ writesEnabled: false, referralWrites: true } as never).map((t) => t.name);
  for (const n of ["goat_make_referral_pdf", "goat_confirm_referral_pdf", "goat_save_referral_signature", "goat_confirm_referral_signature"]) assert.ok(on.includes(n), n);
  assert.equal(referralEmailDraftTool.kind, "read");
});

test("staff with view-only access can't make the PDF", async () => {
  reset();
  const r = await run(makeReferralPdfTool, await caller("tok-staff"), { patient: "Rosa Quill", type: "specialist" });
  assert.equal(r.ok, false);
  assert.equal(uploads.length + kvWrites.length, 0);
});

test("preview saves nothing; confirm prints the SAME document Generate PDF builds, uploads once and lists it", async () => {
  reset();
  const c = await caller();
  const p = await run(makeReferralPdfTool, c, { patient: "Rosa Quill", type: "specialist" });
  assert.ok(p.ok, JSON.stringify(p));
  assert.ok(p.data!.confirm_token);
  assert.equal(uploads.length + kvWrites.length + printed.length, 0, "preview saves and prints nothing");
  const k = await run(confirmReferralPdfTool, c, { confirm_token: p.data!.confirm_token });
  assert.ok(k.ok, JSON.stringify(k));
  assert.equal(uploads.length, 1);
  assert.deepEqual(kvWrites, ["casemate.files.v1"]);
  const list = (kvStore.get("casemate.files.v1")!.value as Loose).files as Loose[];
  assert.equal(list.length, 1);
  assert.equal(list[0].folderId, "f-p1");
  assert.equal(list[0].mimeType, "application/pdf");
  assert.match(list[0].name, /\.pdf$/);
  assert.equal(k.data!.referral_pdf.file_name, list[0].name);
  assert.ok(k.data!.referral_pdf.pdf_base64);
  assert.match(printed[0], /Dr\. Oak/);
  assert.match(printed[0], /<title>/);
  // Confirm again: nothing new.
  const again = await run(confirmReferralPdfTool, c, { confirm_token: p.data!.confirm_token });
  assert.ok(again.ok);
  assert.equal(uploads.length, 1);
  assert.equal(((kvStore.get("casemate.files.v1")!.value as Loose).files as Loose[]).length, 1);
});

test("MRI referral: imaging request PDF", async () => {
  reset();
  const c = await caller();
  const p = await run(makeReferralPdfTool, c, { patient: "Rosa Quill", type: "mri_ct" });
  assert.ok(p.ok, JSON.stringify(p));
  const k = await run(confirmReferralPdfTool, c, { confirm_token: p.data!.confirm_token });
  assert.ok(k.ok, JSON.stringify(k));
  assert.match(printed[0], /Cedar Imaging/);
});

test("refuses when the case changed after the preview", async () => {
  reset();
  const c = await caller();
  const p = await run(makeReferralPdfTool, c, { patient: "Rosa Quill", type: "specialist" });
  row.date_of_loss = "09/01/2026";
  const k = await run(confirmReferralPdfTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(k.ok, false);
  assert.equal(uploads.length + kvWrites.length, 0);
});

test("email draft helper: To = specialist, CC = attorney, Subject = file name, body = saved signature; never sends", async () => {
  reset();
  const c = await caller();
  const before = await run(referralEmailDraftTool, c, { patient: "Rosa Quill", type: "specialist" });
  assert.ok(before.ok, JSON.stringify(before));
  const e = before.data!.email;
  assert.equal(e.to, "oak@example.test");
  assert.equal(e.cc, "intake@lantern.example");
  assert.ok(e.subject && !/\.pdf$/.test(e.subject));
  assert.equal(e.body_html, "");
  const s = await run(saveReferralSignatureTool, c, { signature_html: "<p>Mike<br>Prime Spine</p><script>x()</script>" });
  assert.ok(s.ok, JSON.stringify(s));
  assert.equal(kvWrites.length, 0);
  const sc = await run(confirmReferralSignatureTool, c, { confirm_token: s.data!.confirm_token });
  assert.ok(sc.ok, JSON.stringify(sc));
  assert.deepEqual(kvWrites, [SIGNATURES_KEY]);
  const after = await run(referralEmailDraftTool, c, { patient: "Rosa Quill", type: "specialist" });
  assert.match(after.data!.email.body_html, /Prime Spine/);
  assert.doesNotMatch(after.data!.email.body_html, /script/);
  assert.match(OUTLOOK_DRAFT_STEPS, /NEVER call send_draft, send_mail, reply or forward/);
  assert.equal(uploads.length, 0, "the email helper saves no file");
});

test("signature cleaning drops scripts, event handlers and javascript: links", () => {
  const out = cleanSignatureHtml('<p onclick="x()">Hi <a href="javascript:alert(1)">me</a></p><script>bad()</script><style>p{}</style>');
  assert.doesNotMatch(out, /script|onclick|javascript:/i);
  assert.match(out, /Hi/);
});

test("ONE document builder: Generate PDF on the case page and G.O.A.T.+ call the same functions", () => {
  const src = readFileSync(join(__dirname, "../../src/components/patient-case-file.tsx"), "utf8");
  assert.match(src, /buildSpecialistReferralDocument\(/);
  assert.match(src, /buildImagingRequestDocument\(/);
  assert.doesNotMatch(src, /function buildPrintableDocumentHtml/);
  assert.doesNotMatch(src, /function buildDocumentTitle/);
  assert.equal(typeof buildSpecialistReferralDocument, "function");
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("PASS " + name);
    } catch (e) {
      console.log("FAIL " + name);
      console.log(e);
      process.exitCode = 1;
    }
  }
  console.log(pass + " passed, " + (tests.length - pass) + " failed");
})();
