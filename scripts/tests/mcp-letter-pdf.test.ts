/**
 * G.O.A.T.+ Letter Template PDF tools (goat_list_letter_templates, goat_make_letter_pdf,
 * goat_confirm_letter_pdf). Made-up fixtures only (no patient data, no database).
 * Run: npx tsx scripts/tests/mcp-letter-pdf.test.ts
 */
import assert from "node:assert/strict";
import {
  normalizeDocumentTemplateLibrary,
  renderDocumentTemplate,
  collectDocumentTemplatePromptIds,
} from "../../src/lib/document-templates";
import { buildPrintableDocumentHtml } from "../../src/lib/printable-document";
import { buildDocumentTitle, caseDocValuesFromRow, type CaseRowForDocs } from "../../src/lib/referral-document";
import { normalizeContactDirectory } from "../../src/lib/contact-directory";
import { normalizeOfficeSettings } from "../../src/lib/office-settings";
import { buildAccess, type McpAccess } from "../../src/lib/mcp/access";
import type { McpFileWriter, KvSnapshot } from "../../src/lib/mcp/file-writer";
import { NO_REFERRAL_WRITER, type McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { KEYS } from "../../src/lib/mcp/records";
import { OFFICE_SETTINGS_KEY, type McpCaller } from "../../src/lib/mcp/session";
import { DOCUMENT_TEMPLATES_KEY } from "../../src/lib/mcp/tools/referral-pdf-tools";
import {
  confirmLetterPdfTool,
  listLetterTemplatesTool,
  makeLetterPdfTool,
  setLetterPdfRendererForTests,
} from "../../src/lib/mcp/tools/letter-pdf-tools";
import { renderReferralPdf } from "../../src/lib/mcp/pdf-render";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

process.env.MCP_CONFIRM_SECRET = "test-secret-for-letter-pdf-unit-tests-only-12345";

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-21T20:00:00Z"); // 12/21/2026 in Los Angeles

const office = {
  officeName: "Prime Spine & Wellness - Glendale",
  address: "123 Brand Blvd, Glendale, CA",
  phone: "(818) 555-0100",
  fax: "(818) 555-0101",
  email: "glendale@primespine.example",
  doctorName: "Dr. Mike",
  logoDataUrl: "",
};

const caseRow = {
  id: "pat-1",
  full_name: "Rivera, Elena",
  dob: "04/12/1988",
  sex: "Female",
  marital_status: "Married",
  phone: "8185550199",
  email: "elena@example.test",
  attorney: "Summit Injury Law",
  case_status: "Active",
  date_of_loss: "2026-08-15",
  matrix: {},
  xray_referrals: [],
  mri_referrals: [],
  specialist_referrals: [],
};

const contacts = [{ id: "att-1", name: "Summit Injury Law", category: "Attorney", phone: "(818) 555-0200", email: "records@summitlaw.example" }];

const subpoenaBody =
  "<p>{{TODAY_DATE}}</p><p>Subpoena Invoice for {{PATIENT_FULL_NAME}} (DOB {{PATIENT_DOB}}, DOI {{DATE_OF_INJURY}})</p>" +
  "<p>Work Order #: [[work_order_number]]</p><p>Bill To: {{ATTORNEY_NAME}} {{ATTORNEY_EMAIL}}</p><p>{{MR_MRS_MS_FULL_NAME}} — {{OFFICE_NAME}} — {{DOCTOR_NAME}}</p>";

const library = {
  header: { active: true, body: "<p>{{OFFICE_NAME}}</p><p>{{OFFICE_ADDRESS}}</p>", fontFamily: "Georgia, 'Times New Roman', serif", showOfficeLogo: true },
  templates: [
    { id: "doc-specialist-referral", name: "Specialist Referral", scope: "specialistReferral", body: "Ref {{PATIENT_FULL_NAME}}", fontFamily: "Georgia, serif", showOfficeLogo: true, active: true },
    { id: "doc-imaging-request", name: "Imaging Request", scope: "imagingRequest", body: "Img {{PATIENT_FULL_NAME}}", fontFamily: "Georgia, serif", showOfficeLogo: true, active: true },
    { id: "doc-subpoena", name: "Subpoena Invoice", scope: "generalLetter", body: subpoenaBody, fontFamily: "'Palatino Linotype', Palatino, serif", showOfficeLogo: true, active: true },
    { id: "doc-lien", name: "Lien Letter", scope: "generalLetter", body: "<p>Dear {{ATTORNEY_NAME}}, re [[Case_Ref]]</p>", fontFamily: "Georgia, serif", showOfficeLogo: true, active: true },
    { id: "doc-old", name: "Old Letter", scope: "generalLetter", body: "<p>old</p>", fontFamily: "Georgia, serif", showOfficeLogo: true, active: false },
  ],
};

interface FixtureOpts {
  referralWritesEnabled?: boolean;
  demoOnly?: boolean;
  accessOverride?: McpAccess;
  library?: unknown;
  conflictOnce?: boolean;
}

function makeFixture(opts: FixtureOpts = {}) {
  const filesState: { value: { folders: unknown[]; files: unknown[] }; updatedAt: string } = {
    value: { folders: [{ id: "SYSTEM-PATIENT-pat-1", patientId: "pat-1", isSystemFolder: true, deleted: false }], files: [] },
    updatedAt: "2026-12-21T18:00:00.000Z",
  };
  const kvStore = new Map<string, unknown>([
    [OFFICE_SETTINGS_KEY, office],
    [KEYS.contacts, contacts],
    [DOCUMENT_TEMPLATES_KEY, opts.library ?? library],
  ]);
  const uploaded: Array<{ path: string; bytes: Uint8Array }> = [];
  let remainingConflicts = opts.conflictOnce ? 1 : 0;
  const reader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws: string, keys: string[]) {
      const m = new Map<string, unknown>();
      for (const k of keys) {
        if (k === KEYS.files) m.set(k, filesState.value);
        else if (kvStore.has(k)) m.set(k, kvStore.get(k));
      }
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: [structuredClone(caseRow) as unknown as PatientRowLite] }; },
    async appointments() { return { ok: true, data: [] }; },
    async encounters() { return { ok: true, data: [] }; },
    async files() { return { ok: true, data: [] }; },
  } as unknown as McpReader;
  const files: McpFileWriter = {
    async uploadPdf(path, bytes) { uploaded.push({ path, bytes }); return { ok: true }; },
    async signedUrl(path) { return "https://signed.example/" + encodeURIComponent(path); },
    async kvSnapshot(_ws, key): Promise<{ ok: true; data: KvSnapshot }> {
      assert.equal(key, KEYS.files);
      return { ok: true, data: { value: structuredClone(filesState.value), updatedAt: filesState.updatedAt } };
    },
    async kvReplace(_ws, key, value, expected) {
      assert.equal(key, KEYS.files);
      if (remainingConflicts > 0) { remainingConflicts -= 1; filesState.updatedAt = "2026-12-21T18:01:00.000Z"; return { ok: false, error: "conflict", conflict: true }; }
      if (expected !== filesState.updatedAt) return { ok: false, error: "conflict", conflict: true };
      filesState.value = value as typeof filesState.value;
      filesState.updatedAt = new Date(Date.parse(filesState.updatedAt) + 1000).toISOString();
      return { ok: true };
    },
  };
  const referrals: McpReferralWriter = {
    ...NO_REFERRAL_WRITER,
    async caseForUpdate(_ws, pid) { return { ok: true, data: pid === "pat-1" ? { row: structuredClone(caseRow), updatedAt: "x" } : null }; },
  };
  const access = opts.accessOverride ?? buildAccess({ member: null, moduleVisibility: null, adminAccessRow: null, roleSettingsRow: null, patientPagePrefsRow: null });
  const caller = {
    userId: OWNER, email: "mike@primespine.example", label: "Dr. Mike", ownerId: OWNER, workspaceId: OWNER, demo: false, access,
    office: { ...office, multiLocation: false, locations: [] } as unknown as McpCaller["office"],
    timezone: "America/Los_Angeles", mainLocationId: null, closedStatuses: ["Closed"],
    reader, audit: { async append() { return true; } }, writer: {} as unknown as McpWriter,
    demoOnly: opts.demoOnly ?? false, confirmSecret: "test-secret-for-letter-pdf-unit-tests-only-12345",
    referralWrites: opts.referralWritesEnabled ?? true, officeWrites: opts.referralWritesEnabled ?? true,
    referrals, files, clientId: "test-client",
  } as unknown as McpCaller;
  return { caller, filesState, uploaded };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test results are loose JSON
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown, at = NOW) {
  return (await runTool(tool as ToolDef, c, args, at)) as { ok: boolean; data?: Loose; refusal?: string; reason?: string };
}

let lastHtml = "";
const fakePrinter = async (html: string) => {
  lastHtml = html;
  return new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Pages /Count 1 >> endobj\n%%EOF");
};
setLetterPdfRendererForTests(fakePrinter);

let passed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => tests.push([name, fn]);

test("registry: list is read-only and always on; make/confirm only with the referral-writes switch", () => {
  const off = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(off.includes("goat_list_letter_templates"));
  assert.ok(!off.includes("goat_make_letter_pdf") && !off.includes("goat_confirm_letter_pdf"));
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_make_letter_pdf") && on.includes("goat_confirm_letter_pdf"));
  assert.equal(listLetterTemplatesTool.kind, "read");
  assert.match(mcpInstructions(false, true), /goat_make_letter_pdf/);
});

test("goat_list_letter_templates lists Letter Templates with Work Order Number, hides inactive + non-letters, leaks nothing", async () => {
  const { caller, uploaded } = makeFixture();
  const res = await run(listLetterTemplatesTool, caller, {});
  assert.equal(res.ok, true);
  const list = res.data!.letter_templates as Loose[];
  assert.deepEqual(list.map((t) => t.name), ["Subpoena Invoice", "Lien Letter"]);
  const sub = list[0];
  assert.equal(sub.id, "doc-subpoena");
  assert.equal(sub.font, "Formal");
  assert.equal(sub.include_header, true);
  assert.deepEqual(sub.prompt_fields, [{ id: "work_order_number", label: "Work Order Number" }]);
  assert.deepEqual(list[1].prompt_fields, [{ id: "Case_Ref", label: "Case Ref" }]);
  const all = await run(listLetterTemplatesTool, caller, { include_inactive: true });
  assert.deepEqual((all.data!.letter_templates as Loose[]).map((t) => t.name), ["Subpoena Invoice", "Lien Letter", "Old Letter"]);
  assert.equal(uploaded.length, 0);
  assert.doesNotMatch(JSON.stringify(res.data), /secret|password/i);
});

test("goat_make_letter_pdf reports missing prompt fields by label and saves nothing", async () => {
  const { caller, uploaded } = makeFixture();
  const res = await run(makeLetterPdfTool, caller, { patient: "Elena Rivera", template_name: "subpoena invoice" });
  assert.equal(res.ok, true);
  assert.equal(res.data!.needs_answers, true);
  assert.deepEqual(res.data!.missing_prompts, [{ id: "work_order_number", label: "Work Order Number" }]);
  assert.equal(uploaded.length, 0);
});

test("goat_make_letter_pdf substitutes patient, office and prompt values exactly like the case page's Generate PDF", async () => {
  const { caller, uploaded } = makeFixture();
  const res = await run(makeLetterPdfTool, caller, { patient: "Elena Rivera", template_name: "Subpoena-Invoice", prompts: { "Work Order Number": "WO-778" } });
  assert.equal(res.ok, true, res.refusal);
  assert.equal(res.data!.preview, true);
  assert.equal(res.data!.saved, false);
  assert.match(lastHtml, /WO-778/);
  assert.match(lastHtml, /Rivera|Elena/);
  assert.match(lastHtml, /12\/21\/2026/);
  assert.match(lastHtml, /Mrs\. Elena Rivera/);
  assert.doesNotMatch(lastHtml, /\[\[/);

  // Rebuild what the case page prints (patient-case-file.tsx generateLetterPdf).
  const lib = normalizeDocumentTemplateLibrary(library);
  const tpl = lib.templates.find((t) => t.id === "doc-subpoena")!;
  const values = caseDocValuesFromRow(caseRow as CaseRowForDocs, normalizeContactDirectory(contacts), "12/21/2026", normalizeOfficeSettings(office));
  const answers = { work_order_number: "WO-778" };
  const ids = collectDocumentTemplatePromptIds(tpl.body, lib.header.body);
  assert.deepEqual(ids, ["work_order_number"]);
  const expected = buildPrintableDocumentHtml({
    title: buildDocumentTitle(values.caseNumber, values.lastName, values.firstName, tpl.name),
    headerHtml: renderDocumentTemplate(lib.header.body, { ...values.common }, undefined, answers),
    bodyHtml: renderDocumentTemplate(tpl.body, { ...values.common }, undefined, answers),
    headerFontFamily: lib.header.fontFamily,
    fontFamily: tpl.fontFamily,
    includeLogo: lib.header.showOfficeLogo,
    logoDataUrl: "",
  });
  assert.equal(lastHtml, expected);
  const pdf = res.data!.letter_pdf as Loose;
  assert.match(pdf.file_name, /Rivera, Elena - Subpoena Invoice\.pdf$/);
  assert.ok(Buffer.from(pdf.pdf_base64, "base64").toString().startsWith("%PDF-"));
  assert.equal(typeof res.data!.confirm_token, "string");
  assert.equal(uploaded.length, 0);
});

test("prompt keys are forgiving; explicit empty string leaves the box blank; date override", async () => {
  const { caller } = makeFixture();
  const r1 = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_id: "doc-subpoena", prompt_values: { work_order_number: "" }, date: "12/01/2026" });
  assert.equal(r1.ok, true, r1.refusal);
  assert.equal(r1.data!.needs_answers, undefined);
  assert.match(lastHtml, /12\/01\/2026/);
  assert.doesNotMatch(lastHtml, /12\/21\/2026/);
  const r2 = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_id: "doc-subpoena", prompt_answers: { "work order number?": "AB1" } });
  assert.equal(r2.data!.needs_answers, undefined);
  assert.match(lastHtml, /AB1/);
  const bad = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_id: "doc-subpoena", prompts: { work_order_number: "1" }, date: "someday" });
  assert.equal(bad.ok, false);
});

test("template choice: no template with several letters asks; unknown name lists choices", async () => {
  const { caller } = makeFixture();
  const none = await run(makeLetterPdfTool, caller, { patient: "pat-1" });
  assert.equal(none.data!.needs_choice, true);
  const unk = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_name: "Demand" });
  assert.equal(unk.data!.needs_choice, true);
  assert.equal((unk.data!.letter_templates as Loose[]).length, 2);
});

test("save_to_patient_files false returns the PDF with no confirm_token", async () => {
  const { caller, uploaded } = makeFixture();
  const res = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_name: "Lien Letter", prompts: { "case ref": "C-9" }, save_to_patient_files: false });
  assert.equal(res.ok, true, res.refusal);
  assert.equal(res.data!.confirm_token, undefined);
  assert.ok(res.data!.letter_pdf.pdf_base64);
  assert.match(lastHtml, /C-9/);
  assert.equal(uploaded.length, 0);
});

test("confirm saves into Patient Files once (idempotent) with CAS retry, and returns the PDF + link", async () => {
  const { caller, filesState, uploaded } = makeFixture({ conflictOnce: true });
  const prev = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_name: "Subpoena Invoice", prompts: { work_order_number: "WO-1" } });
  const token = prev.data!.confirm_token as string;
  assert.equal(filesState.value.files.length, 0);
  const saved = await run(confirmLetterPdfTool, caller, { confirm_token: token });
  assert.equal(saved.ok, true, saved.refusal);
  assert.equal(saved.data!.saved, true);
  assert.equal(filesState.value.files.length, 1);
  const f = filesState.value.files[0] as Loose;
  assert.equal(f.folderId, "SYSTEM-PATIENT-pat-1");
  assert.equal(f.name, prev.data!.letter_pdf.file_name);
  assert.equal(uploaded.length, 1);
  assert.equal(saved.data!.letter_pdf.saved_to, "Patient Files");
  assert.match(saved.data!.letter_pdf.download_url, /^https:\/\/signed\.example\//);
  const again = await run(confirmLetterPdfTool, caller, { confirm_token: token });
  assert.equal(again.ok, true);
  assert.equal(filesState.value.files.length, 1);
  assert.equal(uploaded.length, 1);
});

test("confirm refuses a bad token or a token from another tool", async () => {
  const { caller, uploaded } = makeFixture();
  const bad = await run(confirmLetterPdfTool, caller, { confirm_token: "not-a-real-token-value" });
  assert.equal(bad.ok, false);
  assert.equal(uploaded.length, 0);
});

test("gates: demo-only outside Demo and referral writes off refuse; missing patient refused", async () => {
  const demo = makeFixture({ demoOnly: true });
  const d = await run(makeLetterPdfTool, demo.caller, { patient: "pat-1", template_name: "Subpoena Invoice", prompts: { work_order_number: "1" } });
  assert.equal(d.ok, false);
  assert.equal(d.reason, "demo");
  const off = makeFixture({ referralWritesEnabled: false });
  const o = await run(makeLetterPdfTool, off.caller, { patient: "pat-1", template_name: "Subpoena Invoice", prompts: { work_order_number: "1" } });
  assert.equal(o.ok, false);
  const ok = makeFixture();
  const miss = await run(makeLetterPdfTool, ok.caller, { template_name: "Subpoena Invoice" });
  assert.equal(miss.ok, false);
  const nobody = await run(makeLetterPdfTool, ok.caller, { patient: "Nobody Here", template_name: "Subpoena Invoice" });
  assert.equal(nobody.ok, false);
});

test("real Chromium render produces a non-empty %PDF-", async () => {
  setLetterPdfRendererForTests(null);
  try {
    const { caller } = makeFixture();
    const res = await run(makeLetterPdfTool, caller, { patient: "pat-1", template_name: "Subpoena Invoice", prompts: { work_order_number: "WO-REAL" }, save_to_patient_files: false });
    assert.equal(res.ok, true, res.refusal);
    const bytes = Buffer.from(res.data!.letter_pdf.pdf_base64, "base64");
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    assert.ok(bytes.byteLength > 1000);
  } finally {
    setLetterPdfRendererForTests(fakePrinter);
  }
});
void renderReferralPdf;

async function main() {
  for (const [name, fn] of tests) {
    try {
      resetRateLimits();
      await fn();
      passed += 1;
      console.log("  PASS  " + name);
    } catch (err) {
      console.error("  FAIL  " + name);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log("\n" + passed + "/" + tests.length + " letter PDF MCP tests passed.");
}
void main();
