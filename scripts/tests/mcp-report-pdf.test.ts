/**
 * G.O.A.T.+ narrative report PDF generation, Patient Files save, and
 * Outlook attorney R&B draft tests (GOA-139).
 * Made-up fixtures only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/mcp-report-pdf.test.ts
 */
import assert from "node:assert/strict";
import {
  fillPatientNameBlanks,
  estimatePdfPageCount,
  buildNarrativeLetterheadHtml,
  joinNarrativeLetterheadAndBody,
  narrativeReportShowsLogo,
} from "../../src/lib/narrative-document";
import { prepareSoapPrintHtml } from "../../src/lib/print-soap";
import {
  FUTURE_CARE_AMOUNT_TOKEN,
  correctNarrativeAmountTypos,
  HOW_MANY_TREATMENTS_TOKEN,
  RECOMMEND_DECOMPRESSION_TOKEN,
  SPINE_REGION_TOKEN,
} from "../../src/lib/narrative-inputs";
import { EMAIL_TEMPLATES_STORAGE_KEY } from "../../src/lib/email-template-core";
import { PATIENT_DIAGNOSES_STORAGE_KEY } from "../../src/lib/patient-diagnoses";
import { buildAccess, type McpAccess } from "../../src/lib/mcp/access";
import type { McpFileWriter, KvSnapshot } from "../../src/lib/mcp/file-writer";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type {
  AppointmentRowLite,
  EncounterNoteTextRow,
  EncounterRowLite,
  FileRowLite,
  McpReader,
  PatientRowLite,
} from "../../src/lib/mcp/reader";
import { KEYS } from "../../src/lib/mcp/records";
import { OFFICE_SETTINGS_KEY, type McpCaller } from "../../src/lib/mcp/session";
import { DOCUMENT_TEMPLATES_KEY } from "../../src/lib/mcp/tools/referral-pdf-tools";
import {
  confirmSaveReportPdfTool,
  generateReportPdfTool,
  REPORT_TEMPLATES_KEY,
  reportPdfOptionsTool,
  setReportPdfRendererForTests,
} from "../../src/lib/mcp/tools/report-pdf-tools";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";

process.env.MCP_CONFIRM_SECRET = "test-secret-for-report-pdf-unit-tests-only-12345";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-18T19:00:00Z");

function makeFakePdfBytes(tag: string): Uint8Array {
  const body =
    "%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n% " +
    tag +
    "\n%%EOF";
  return new TextEncoder().encode(body);
}

const piDischargeTemplate = {
  id: "tpl-pi-discharge",
  name: "Personal Injury Discharge",
  fontFamily: "Georgia, serif",
  active: true,
  body:
    "<p><strong>Patient:</strong> {{PATIENT_FULL_NAME}} (DOB {{PATIENT_DOB}}, DOI {{DATE_OF_INJURY}})</p>" +
    "<p><strong>Treatment:</strong> Patient completed {{PROMPT_HOW_MANY_TREATMENTS}} treatments to the {{PROMPT_WHICH_REGION_OF_THE_SPINE}} spine.</p>" +
    "<p><strong>Future Care:</strong> We recommend spinal decompression with estimated future care of {{PROMPT_FUTURE_CARE_AMOUNT}}.</p>" +
    "<p><strong>Objective:</strong> {{ALL_OBJECTIVE}}</p>" +
    "<p><strong>Diagnoses:</strong> {{DIAGNOSIS_LIST}}</p>",
  prompts: [
    {
      id: "p-treatments",
      label: "How Many Treatments",
      token: HOW_MANY_TREATMENTS_TOKEN,
      options: ["six to eight", "ten to twelve"],
      required: true,
      input: "choices",
    },
    {
      id: "p-region",
      label: "Which Region of the Spine",
      token: SPINE_REGION_TOKEN,
      options: ["cervical", "lumbar", "cervical and lumbar"],
      required: true,
      input: "choices",
    },
    {
      id: "p-future",
      label: "Future Care Amount",
      token: FUTURE_CARE_AMOUNT_TOKEN,
      options: ["$5,5000.00", "$7,0000.00", "$11,0000.00"],
      required: false,
      input: "choices",
    },
  ],
};

function makePatient(overrides: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id: "pat-1",
    full_name: "Rivera, Elena",
    dob: "04/12/1988",
    sex: "Female",
    phone: "(818) 555-0199",
    email: "elena@example.test",
    address: "100 Main St, Glendale, CA",
    attorney: "Summit Injury Law",
    case_status: "Active",
    date_of_loss: "08/15/2026",
    matrix: {
      caseNumber: "260815-RE",
      initialExam: "08/20/2026",
      discharge: "12/10/2026",
      billed: "4200",
    },
    alerts: null,
    is_cash_patient: false,
    location_id: "loc-glendale",
    related_cases: null,
    xray_referrals: [],
    mri_referrals: [],
    specialist_referrals: [],
    ...overrides,
  };
}

interface FixtureOpts {
  patients?: PatientRowLite[];
  kvExtra?: Record<string, unknown>;
  referralWritesEnabled?: boolean;
  demoOnly?: boolean;
  accessOverride?: McpAccess;
  userId?: string;
  conflictOnce?: boolean;
}

function makeFixture(opts: FixtureOpts = {}) {
  const patients = opts.patients ?? [makePatient()];
  const encountersLite: EncounterRowLite[] = [
    {
      id: "enc-1",
      patient_id: "pat-1",
      patient_name: "Rivera, Elena",
      provider: "Dr. Mitchell",
      appointment_type: "Initial Exam",
      encounter_date: "08/20/2026",
      start_time: "09:00",
      diagnoses: [{ code: "S13.4XXA", description: "Sprain of ligaments of cervical spine" }],
      charges: [
        { id: "c1", procedureCode: "99203", name: "Initial Evaluation", unitPrice: 250, units: 1 },
        { id: "c2", procedureCode: "98941", name: "Chiropractic Manipulation", unitPrice: 85, units: 2 },
      ],
      signed: true,
      signed_at: "2026-08-20T18:00:00Z",
    },
  ];
  const encounterText: EncounterNoteTextRow[] = [
    {
      id: "enc-1",
      patient_id: "pat-1",
      patient_name: "Rivera, Elena",
      provider: "Dr. Mitchell",
      appointment_type: "Initial Exam",
      encounter_date: "08/20/2026",
      signed: true,
      signed_at: "2026-08-20T18:00:00Z",
      soap: {
        subjective: "<p>Neck and low back pain after rear-end collision.</p>",
        objective: "<p>Decreased cervical flexion 35 degrees with paraspinal spasm.</p>",
        assessment: "<p>Cervical and lumbar sprain/strain.</p>",
        plan: "<p>Begin conservative chiropractic care 3x/week.</p>",
      },
      macro_runs: [],
    },
  ];

  const filesState: { value: { folders: unknown[]; files: unknown[] }; updatedAt: string } = {
    value: {
      folders: [{ id: "SYSTEM-PATIENT-pat-1", patientId: "pat-1", isSystemFolder: true, deleted: false }],
      files: [],
    },
    updatedAt: "2026-12-18T18:00:00.000Z",
  };

  const kvStore = new Map<string, unknown>([
    [
      OFFICE_SETTINGS_KEY,
      {
        officeName: "Prime Spine & Wellness - Glendale",
        address: "123 Brand Blvd, Glendale, CA",
        phone: "(818) 555-0100",
        fax: "(818) 555-0101",
        email: "glendale@primespine.example",
        doctorName: "Dr. Mike",
        logoDataUrl: "",
      },
    ],
    [
      KEYS.contacts,
      [
        {
          id: "att-1",
          name: "Summit Injury Law",
          category: "Attorney",
          phone: "(818) 555-0200",
          email: "records@summitlaw.example",
        },
      ],
    ],
    [KEYS.files, filesState.value],
    [KEYS.caseNotes, []],
    [KEYS.overrides, {}],
    [
      DOCUMENT_TEMPLATES_KEY,
      {
        header: { active: true, body: "<p>{{OFFICE_NAME}}</p>", fontFamily: "Georgia, serif", showOfficeLogo: true },
        templates: [],
      },
    ],
    [REPORT_TEMPLATES_KEY, { templates: [piDischargeTemplate] }],
    [
      PATIENT_DIAGNOSES_STORAGE_KEY,
      {
        "pat-1": [
          {
            id: "dx-1",
            code: "S13.4XXA",
            description: "Sprain of ligaments of cervical spine",
            source: "Manual",
            createdAt: "2026-08-20",
          },
        ],
      },
    ],
    ...Object.entries(opts.kvExtra ?? {}),
  ]);

  const uploadedPaths: Array<{ path: string; bytes: Uint8Array }> = [];
  let kvReplaceCalls = 0;
  let remainingConflicts = opts.conflictOnce ? 1 : 0;

  const reader: McpReader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) {
        if (k === KEYS.files) m.set(k, filesState.value);
        else if (kvStore.has(k)) m.set(k, kvStore.get(k));
      }
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: patients }; },
    async appointments(): Promise<{ ok: true; data: AppointmentRowLite[] }> { return { ok: true, data: [] }; },
    async encounters() { return { ok: true, data: encountersLite }; },
    async encounterNotesForPatient() { return { ok: true, data: encounterText }; },
    async encounterNoteById() { return { ok: true, data: encounterText[0] ?? null }; },
    async files(): Promise<{ ok: true; data: FileRowLite[] }> { return { ok: true, data: [] }; },
  };

  const files: McpFileWriter = {
    async uploadPdf(storagePath, bytes) {
      uploadedPaths.push({ path: storagePath, bytes });
      return { ok: true };
    },
    async signedUrl(storagePath) {
      return "https://signed.example/" + encodeURIComponent(storagePath);
    },
    async kvSnapshot(_ws, key): Promise<{ ok: true; data: KvSnapshot }> {
      assert.equal(key, KEYS.files);
      return { ok: true, data: { value: structuredClone(filesState.value), updatedAt: filesState.updatedAt } };
    },
    async kvReplace(_ws, key, value, expectedUpdatedAt) {
      assert.equal(key, KEYS.files);
      kvReplaceCalls += 1;
      if (remainingConflicts > 0) {
        remainingConflicts -= 1;
        filesState.updatedAt = "2026-12-18T18:01:00.000Z";
        return { ok: false, error: "conflict", conflict: true };
      }
      if (expectedUpdatedAt !== filesState.updatedAt) {
        return { ok: false, error: "conflict", conflict: true };
      }
      filesState.value = value as { folders: unknown[]; files: unknown[] };
      filesState.updatedAt = new Date(Date.parse(filesState.updatedAt) + 1000).toISOString();
      return { ok: true };
    },
  };

  const access =
    opts.accessOverride ??
    buildAccess({
      member: null,
      moduleVisibility: null,
      adminAccessRow: null,
      roleSettingsRow: null,
      patientPagePrefsRow: null,
    });

  const caller: McpCaller = {
    userId: opts.userId ?? OWNER,
    email: "mike@primespine.example",
    label: "Dr. Mike",
    ownerId: OWNER,
    workspaceId: OWNER,
    demo: false,
    access,
    office: {
      officeName: "Prime Spine & Wellness - Glendale",
      address: "123 Brand Blvd, Glendale, CA",
      phone: "(818) 555-0100",
      fax: "(818) 555-0101",
      email: "glendale@primespine.example",
      doctorName: "Dr. Mike",
      multiLocation: false,
      locations: [],
      showLocationOnSchedule: false,
      showLocationOnPatients: false,
      autoSignOutMinutes: 0,
      appointmentTypes: [],
      providers: [],
      rooms: [],
      scheduleStartHour: 8,
      scheduleEndHour: 18,
      slotMinutes: 15,
    } as unknown as McpCaller["office"],
    timezone: "America/Los_Angeles",
    mainLocationId: "loc-glendale",
    closedStatuses: ["Closed", "Settled", "Dropped"],
    reader,
    audit: { async append() { return true; } },
    writer: {} as unknown as McpWriter,
    demoOnly: opts.demoOnly ?? false,
    confirmSecret: "test-secret-for-report-pdf-unit-tests-only-12345",
    referralWrites: opts.referralWritesEnabled ?? true,
    officeWrites: opts.referralWritesEnabled ?? true,
    referrals: NO_REFERRAL_WRITER,
    files,
    clientId: "test-client",
  };

  return { caller, kvStore, filesState, uploadedPaths, getKvReplaceCalls: () => kvReplaceCalls };
}

let passed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push([name, fn]);
}

let lastRenderedHtml = "";
setReportPdfRendererForTests(async (html) => {
  lastRenderedHtml = html;
  return makeFakePdfBytes("len=" + html.length);
});

test("fillPatientNameBlanks fills underline blanks and standard placeholders", () => {
  assert.equal(
    fillPatientNameBlanks("Please find R&B for _____ attached.", "Elena Rivera"),
    "Please find R&B for Elena Rivera attached.",
  );
  assert.equal(
    fillPatientNameBlanks("Re: {{PATIENT_NAME}} / [Patient Name] / ________", "Elena Rivera"),
    "Re: Elena Rivera / Elena Rivera / Elena Rivera",
  );
  assert.equal(estimatePdfPageCount(makeFakePdfBytes("test")), 2);
});

test("goat_report_pdf_options returns Recommend Decompression? + conditional Future Care + typo fixes + attorney email", async () => {
  const { caller } = makeFixture();
  const res = await runTool(reportPdfOptionsTool, caller, { patient: "Elena Rivera" }, NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const d = res.data as Record<string, unknown>;
  assert.equal(d.has_decompression_prompt, true);
  const prompts = d.prompts as Array<Record<string, unknown>>;
  const decomp = prompts.find((p) => p.token === RECOMMEND_DECOMPRESSION_TOKEN);
  assert.ok(decomp, "Recommend Decompression? prompt must be auto-injected");
  assert.equal(decomp.input, "yesno");
  assert.deepEqual(decomp.options, ["Yes", "No"]);

  const future = prompts.find((p) => p.token === FUTURE_CARE_AMOUNT_TOKEN);
  assert.ok(future);
  assert.equal(future.visible, false, "Future Care Amount stays hidden until Recommend Decompression = Yes");
  assert.deepEqual(future.options, ["$5,500.00", "$7,000.00", "$11,000.00"], "Amount typos corrected");
  assert.deepEqual((future.show_when as Record<string, unknown>).parent_token, RECOMMEND_DECOMPRESSION_TOKEN);

  const resYes = await runTool(
    reportPdfOptionsTool,
    caller,
    { patient: "Elena Rivera", prompt_answers: { [RECOMMEND_DECOMPRESSION_TOKEN]: "Yes" } },
    NOW,
  );
  assert.equal(resYes.ok, true);
  if (!resYes.ok) return;
  const promptsYes = (resYes.data as Record<string, unknown>).prompts as Array<Record<string, unknown>>;
  const futureYes = promptsYes.find((p) => p.token === FUTURE_CARE_AMOUNT_TOKEN);
  assert.equal(futureYes?.visible, true);

  const atty = d.attorney_email as Record<string, unknown>;
  assert.equal(atty.to, "records@summitlaw.example");
  assert.equal(atty.has_email, true);
  assert.equal(atty.template_name, "Bill / Records Sent");
  assert.match(String(atty.body_preview), /Elena Rivera/);
});

test("goat_report_pdf_options flags missing attorney email clearly", async () => {
  const { caller } = makeFixture({
    kvExtra: { [KEYS.contacts]: [{ id: "att-1", name: "Summit Injury Law", category: "Attorney", phone: "(818) 555-0200" }] },
  });
  const res = await runTool(reportPdfOptionsTool, caller, { patient: "Elena Rivera" }, NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const atty = (res.data as Record<string, unknown>).attorney_email as Record<string, unknown>;
  assert.equal(atty.has_email, false);
  assert.equal(atty.to, "");
  assert.ok((atty.notes as string[]).some((n) => /no email address in Contacts/i.test(n)));
});

test("goat_generate_report_pdf asks when Recommend Decompression? or required prompts are missing", async () => {
  const { caller, uploadedPaths } = makeFixture();
  const res = await runTool(generateReportPdfTool, caller, { patient: "Elena Rivera" }, NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const d = res.data as Record<string, unknown>;
  assert.equal(d.status, "needs_inputs");
  assert.equal(d.saved, false);
  const missing = (d.missing_prompts as Array<{ token: string }>).map((p) => p.token);
  assert.ok(missing.includes(RECOMMEND_DECOMPRESSION_TOKEN));
  assert.ok(missing.includes(HOW_MANY_TREATMENTS_TOKEN));
  assert.ok(missing.includes(SPINE_REGION_TOKEN));
  assert.equal(uploadedPaths.length, 0);
});

test("goat_generate_report_pdf omits Future Care when recommend_decompression = false", async () => {
  const { caller, uploadedPaths } = makeFixture();
  const res = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: false,
      how_many_treatments: "ten to twelve",
      spine_region: "lumbar",
    },
    NOW,
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const d = res.data as Record<string, unknown>;
  assert.equal(d.preview, true);
  assert.equal(d.saved, false);
  assert.equal(uploadedPaths.length, 0);
  assert.doesNotMatch(lastRenderedHtml, /recommend spinal decompression/i);
  assert.match(lastRenderedHtml, /ten to twelve treatments to the lumbar spine/i);
});

test("Full flow: preview with Decompression = Yes + Billing + Outlook R&B underline blank -> confirm save + idempotency + CAS retry", async () => {
  const { caller, filesState, uploadedPaths, getKvReplaceCalls } = makeFixture({ conflictOnce: true });

  const previewRes = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: true,
      future_care_amount: "$7,0000.00",
      how_many_treatments: "ten to twelve",
      spine_region: "cervical and lumbar",
      attach_billing: true,
      include_pdf_base64: true,
      email_template_body: "Hello,\n\nPlease find attached the Report & Bills (R&B) for _____.\n\nBest,\nDr. Mike",
    },
    NOW,
  );
  assert.equal(previewRes.ok, true);
  if (!previewRes.ok) return;
  const p = previewRes.data as Record<string, unknown>;
  assert.equal(p.preview, true);
  assert.equal(p.saved, false);
  assert.equal(uploadedPaths.length, 0, "Preview must save nothing");
  assert.match(lastRenderedHtml, /\$7,000\.00/, "Typo fixed in rendered HTML");
  assert.match(lastRenderedHtml, /Statement for Reimbursement/, "Billing statement attached");

  const pdfMeta = p.report_pdf as Record<string, unknown>;
  assert.equal(pdfMeta.page_count, 2);
  assert.equal(pdfMeta.attached_billing, true);
  assert.ok(typeof pdfMeta.sha256 === "string" && pdfMeta.sha256.length === 64);
  assert.ok(typeof pdfMeta.pdf_base64 === "string" && pdfMeta.pdf_base64.length > 20);
  assert.match(String(pdfMeta.filename), /^081526RIEL.*Personal Injury Discharge\.pdf$/);

  const token = String(p.confirm_token);
  assert.ok(token.length > 20 && token.length < 1500, "confirm_token must stay compact (no PDF bytes inside)");
  assert.ok(!token.includes(String(pdfMeta.pdf_base64)), "PDF bytes must never be in confirm_token");

  const draft = p.attorney_email_draft as Record<string, unknown>;
  assert.equal(draft.to, "records@summitlaw.example");
  assert.match(String(draft.body), /Report & Bills \(R&B\) for Elena Rivera\./);
  assert.doesNotMatch(String(draft.body), /_____/);
  assert.match(String(draft.draft_only), /NEVER call send_draft, send_mail/i);

  const confirmRes = await runTool(confirmSaveReportPdfTool, caller, { confirm_token: token }, NOW);
  assert.equal(confirmRes.ok, true);
  if (!confirmRes.ok) return;
  assert.equal(confirmRes.repeat, false);
  assert.equal(uploadedPaths.length, 1);
  assert.equal(filesState.value.files.length, 1);
  assert.equal(getKvReplaceCalls(), 2, "Retried once after CAS conflict");
  const cData = confirmRes.data as Record<string, unknown>;
  assert.equal(cData.saved, true);
  assert.match(String((cData.report_pdf as Record<string, unknown>).download_url), /^https:\/\/signed\.example\//);

  const repeatRes = await runTool(confirmSaveReportPdfTool, caller, { confirm_token: token }, NOW);
  assert.equal(repeatRes.ok, true);
  if (!repeatRes.ok) return;
  assert.equal(repeatRes.repeat, true);
  assert.equal(uploadedPaths.length, 1);
  assert.equal(filesState.value.files.length, 1);
});

test("Confirm refuses when case/template changed since preview (SHA-256 mismatch)", async () => {
  const { caller, kvStore, uploadedPaths } = makeFixture();
  const previewRes = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: false,
      how_many_treatments: "six to eight",
      spine_region: "cervical",
    },
    NOW,
  );
  assert.equal(previewRes.ok, true);
  if (!previewRes.ok) return;
  const token = String((previewRes.data as Record<string, unknown>).confirm_token);

  kvStore.set(REPORT_TEMPLATES_KEY, {
    templates: [{ ...piDischargeTemplate, body: piDischargeTemplate.body + "<p>Changed!</p>" }],
  });

  const confirmRes = await runTool(confirmSaveReportPdfTool, caller, { confirm_token: token }, NOW);
  assert.equal(confirmRes.ok, false);
  if (confirmRes.ok) return;
  assert.equal(confirmRes.reason, "conflict");
  assert.equal(uploadedPaths.length, 0);
});

test("Write-switch, Demo-only, role gates, wrong-user token, and NoteGoat saved R&B template", async () => {
  const off = makeFixture({ referralWritesEnabled: false });
  const rOff = await runTool(
    generateReportPdfTool,
    off.caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "six to eight", spine_region: "cervical" },
    NOW,
  );
  assert.equal(rOff.ok, false);

  const demo = makeFixture({ demoOnly: true });
  const rDemo = await runTool(
    generateReportPdfTool,
    demo.caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "six to eight", spine_region: "cervical" },
    NOW,
  );
  assert.equal(rDemo.ok, false);
  if (!rDemo.ok) assert.equal(rDemo.reason, "demo");

  const viewOnlyFilesAccess: McpAccess = {
    roleTier: "staff",
    access: (f) => (f === "myFiles" ? "view" : "edit"),
    canView: () => true,
    sectionHidden: () => false,
    isAdmin: false,
  };
  const viewOnly = makeFixture({ accessOverride: viewOnlyFilesAccess });
  const rRole = await runTool(
    generateReportPdfTool,
    viewOnly.caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "six to eight", spine_region: "cervical" },
    NOW,
  );
  assert.equal(rRole.ok, false);
  if (!rRole.ok) assert.equal(rRole.reason, "role");

  const owner = makeFixture();
  const prev = await runTool(
    generateReportPdfTool,
    owner.caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "six to eight", spine_region: "cervical" },
    NOW,
  );
  assert.equal(prev.ok, true);
  if (!prev.ok) return;
  const other = makeFixture({ userId: OTHER_USER });
  const rOther = await runTool(
    confirmSaveReportPdfTool,
    other.caller,
    { confirm_token: String((prev.data as Record<string, unknown>).confirm_token) },
    NOW,
  );
  assert.equal(rOther.ok, false);

  const rbOffice = makeFixture({
    kvExtra: {
      [EMAIL_TEMPLATES_STORAGE_KEY]: [
        {
          id: "EMAIL-rb",
          kind: "attorney",
          name: "R&B Sent",
          subject: "R&B for _____",
          body: "Attached is the R&B for _____.",
          createdAt: "2026-12-01",
          updatedAt: "2026-12-01",
        },
      ],
    },
  });
  const rRb = await runTool(
    generateReportPdfTool,
    rbOffice.caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "six to eight", spine_region: "cervical" },
    NOW,
  );
  assert.equal(rRb.ok, true);
  if (!rRb.ok) return;
  const rbDraft = (rRb.data as Record<string, unknown>).attorney_email_draft as Record<string, unknown>;
  assert.equal(rbDraft.template_used, "R&B Sent");
  assert.equal(rbDraft.subject, "R&B for Elena Rivera");
  assert.equal(rbDraft.body, "Attached is the R&B for Elena Rivera.");
});

// ---- X-Ray "Completed Prior Care" keeps the Radiological Exam section ------
const radiologicalTemplate = {
  ...piDischargeTemplate,
  body:
    piDischargeTemplate.body +
    "<blockquote><strong><u>Radiological Exam<br></u></strong>{{XRAY_SUMMARY}}</blockquote>" +
    "<blockquote><br><strong><u>Magnetic Resonance Imaging</u></strong><br>{{MRI_CT_SUMMARY}}</blockquote>",
};

const mriStudy = [
  {
    id: "mri-1",
    modalityLabel: "MRI",
    sentDate: "08/21/2026",
    center: "Sample Imaging Center",
    regions: ["Cervical"],
    doneDate: "08/24/2026",
    reportReceivedDate: "08/25/2026",
    reportReviewedDate: "08/26/2026",
    findings: "Cervical:\nDisc herniation at C4-5.",
  },
];

async function renderRadiological(opts: {
  xray?: unknown[];
  mri?: unknown[];
  overrides?: Record<string, unknown>;
}): Promise<string> {
  const { caller } = makeFixture({
    patients: [
      makePatient({
        xray_referrals: (opts.xray ?? []) as PatientRowLite["xray_referrals"],
        mri_referrals: (opts.mri ?? mriStudy) as PatientRowLite["mri_referrals"],
      }),
    ],
    kvExtra: {
      [REPORT_TEMPLATES_KEY]: { templates: [radiologicalTemplate] },
      [KEYS.overrides]: opts.overrides ? { "pat-1": opts.overrides } : {},
    },
  });
  const res = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: false,
      how_many_treatments: "ten to twelve",
      spine_region: "cervical",
    },
    NOW,
  );
  assert.equal(res.ok, true);
  return lastRenderedHtml;
}

function plainText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
}

test("goat_generate_report_pdf: X-Ray marked Completed Prior Care with no X-Ray entries keeps Radiological Exam before MRI", async () => {
  const html = await renderRadiological({
    overrides: {
      xray: { notNeeded: false, patientRefused: false, completedPriorCare: true },
      mriCt: { notNeeded: false, patientRefused: false, completedPriorCare: false },
    },
  });
  const text = plainText(html);
  const rad = text.indexOf("Radiological Exam");
  const prior = text.indexOf("Completed Prior Care");
  const mri = text.indexOf("Magnetic Resonance Imaging");
  assert.ok(rad >= 0, "Radiological Exam heading should stay in the report");
  assert.ok(prior > rad, "Completed Prior Care should print under Radiological Exam");
  assert.ok(mri > prior, "Magnetic Resonance Imaging should follow the X-Ray status");
  assert.match(text, /Sample Imaging Center/);
});

test("goat_generate_report_pdf: no X-Ray and no Completed Prior Care still prints no X-Ray status", async () => {
  const text = plainText(await renderRadiological({}));
  // Nothing on file and nothing marked -> no X-Ray status line. Like the on-site
  // preview (same cleanup), the empty Radiological Exam heading is dropped and
  // MRI follows directly.
  assert.doesNotMatch(text, /Completed Prior Care/);
  assert.doesNotMatch(text, /Radiological Exam/);
  assert.match(text, /Magnetic Resonance Imaging/);
  assert.match(text, /Magnetic Resonance Imaging/);
});

test("goat_generate_report_pdf: X-Ray entries on file print normally even when Completed Prior Care is checked", async () => {
  const text = plainText(
    await renderRadiological({
      xray: [
        {
          id: "xr-1",
          modalityLabel: "X-Ray",
          sentDate: "08/20/2026",
          center: "Other Imaging Center",
          regions: ["Lumbar"],
          doneDate: "08/20/2026",
          reportReceivedDate: "",
          reportReviewedDate: "",
          findings: "",
        },
      ],
      overrides: { xray: { completedPriorCare: true } },
    }),
  );
  assert.match(text, /Radiological Exam/);
  assert.match(text, /Other Imaging Center/);
  assert.doesNotMatch(text, /Completed Prior Care/);
});

test("goat_generate_report_pdf: Patient Refused still wins over Completed Prior Care for an empty X-Ray", async () => {
  const text = plainText(
    await renderRadiological({
      overrides: { xray: { patientRefused: true, completedPriorCare: true } },
    }),
  );
  assert.match(text, /Patient refused radiological imaging/);
  assert.doesNotMatch(text, /Completed Prior Care/);
});

test("goat_generate_report_pdf: MRI marked Completed Prior Care with no MRI entries prints Completed Prior Care", async () => {
  const text = plainText(
    await renderRadiological({ mri: [], overrides: { mriCt: { completedPriorCare: true } } }),
  );
  const mri = text.indexOf("Magnetic Resonance Imaging");
  assert.ok(mri >= 0);
  assert.ok(text.indexOf("Completed Prior Care") > mri);
});

test("goat_generate_report_pdf: office letterhead prints at the top of the body like the on-site Report Generator", async () => {
  const { caller } = makeFixture({
    kvExtra: {
      [DOCUMENT_TEMPLATES_KEY]: {
        header: {
          active: true,
          body: "<p>LETTERHEAD {{OFFICE_NAME}}</p>",
          fontFamily: "Georgia, serif",
          showOfficeLogo: true,
        },
        templates: [],
      },
    },
  });
  const res = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: false,
      how_many_treatments: "ten to twelve",
      spine_region: "cervical",
    },
    NOW,
  );
  assert.equal(res.ok, true);
  const content = lastRenderedHtml.slice(lastRenderedHtml.indexOf('<div class="content">'));
  assert.match(content, /LETTERHEAD Prime Spine/);
  assert.doesNotMatch(lastRenderedHtml, /<div class="header">/);
  const letterhead = content.indexOf("LETTERHEAD");
  const patient = content.indexOf("Patient:");
  assert.ok(letterhead >= 0 && patient > letterhead, "letterhead comes before the report body");
  assert.match(content.slice(letterhead, patient), /<br\s*\/?>/);
});

test("Attached SOAP notes keep the editor's blank line between sections", () => {
  const html =
    "<blockquote><blockquote><span><u>Chief Complaints</u></span></blockquote><blockquote>Headaches, neck.</blockquote>" +
    "<blockquote><br></blockquote>" +
    "<blockquote><blockquote><strong><u>Head Exam<br></u></strong>Abrasions: Unremarkable</blockquote>" +
    "<blockquote><br></blockquote>" +
    "<blockquote><blockquote><b><u>Cervical Exam</u></b></blockquote><blockquote>Abrasions: Unremarkable</blockquote>";
  const out = prepareSoapPrintHtml(html);
  assert.equal((out.match(/soap-blank/g) ?? []).length, 2);
  const chief = out.indexOf("Headaches, neck.");
  const head = out.indexOf("Head Exam");
  const cervical = out.indexOf("Cervical Exam");
  const blanks = [...out.matchAll(/soap-blank/g)].map((m) => m.index ?? -1);
  assert.ok(chief < blanks[0] && blanks[0] < head, "blank line between Chief Complaints and Head Exam");
  assert.ok(head < blanks[1] && blanks[1] < cervical, "blank line between Head Exam and Cervical Exam");
});

test("Inline <b><u> broken across <br> in an attached note never stays open (no bold/underline bleed)", () => {
  const out = prepareSoapPrintHtml(
    "<blockquote><blockquote><b><u>Ankle/Foot Exam-left </u></b><strong><u><br></u></strong><br>&nbsp;<br>" +
      "<strong><u>Ankle Range of Motion<br></u></strong>Flexion: 40/50 degrees</blockquote>",
  );
  for (const tag of ["strong", "u", "b"]) {
    const open = (out.match(new RegExp("<" + tag + "(?=[\\s>])", "gi")) ?? []).length;
    const close = (out.match(new RegExp("</" + tag + "\\s*>", "gi")) ?? []).length;
    assert.equal(open, close, tag + " tags balanced in printed note");
  }
});

test("goat_generate_report_pdf: attached Initial + Discharge notes with <br> inside <b><u> do not bold/underline Prognosis / Future Care", async () => {
  const objective =
    "<blockquote><blockquote><b><u>Ankle/Foot Exam-left </u></b><strong><u><br></u></strong><br>&nbsp;<br>" +
    "<strong><u>Ankle Range of Motion<br></u></strong>Flexion: 40/50 degrees</blockquote><blockquote><br></blockquote>";
  const note = (id: string, date: string, type: string) => ({
    id,
    patient_id: "pat-1",
    patient_name: "Rivera, Elena",
    provider: "Dr. Mitchell",
    appointment_type: type,
    encounter_date: date,
    signed: true,
    signed_at: null,
    soap: { subjective: "<p>Pain.</p>", objective, assessment: "<p>Progress.</p>", plan: "<p>Plan.</p>" },
    macro_runs: [],
  });
  const { caller } = makeFixture({
    kvExtra: {
      [REPORT_TEMPLATES_KEY]: {
        templates: [
          {
            ...piDischargeTemplate,
            body:
              piDischargeTemplate.body +
              "<p><strong><u>Prognosis</u></strong><br>Examination findings indicated guarded.</p>" +
              "<div><b><u>Future Care</u></b>Patient is anticipated to require care.</div>",
          },
        ],
      },
    },
  });
  const notes = [
    note("enc-np", "08/20/2026", "Personal Injury New Patient"),
    note("enc-dc", "12/10/2026", "Personal Injury Discharge Visit"),
  ];
  caller.reader.encounterNotesForPatient = async () => ({ ok: true, data: notes as never });
  const res = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: false,
      how_many_treatments: "ten to twelve",
      spine_region: "cervical",
      attach_encounter_ids: ["enc-np", "enc-dc"],
      attach_billing: true,
    },
    NOW,
  );
  assert.equal(res.ok, true);
  assert.match(lastRenderedHtml, /soap-pages/);
  const fragment = lastRenderedHtml.slice(lastRenderedHtml.indexOf('<div class="soap-pages'));
  const soap = fragment.slice(0, fragment.indexOf("<main"));
  for (const tag of ["strong", "u", "b"]) {
    const open = (soap.match(new RegExp("<" + tag + "(?=[\\s>])", "gi")) ?? []).length;
    const close = (soap.match(new RegExp("</" + tag + "\\s*>", "gi")) ?? []).length;
    assert.equal(open, close, tag + " tags balanced across attached encounter pages");
  }
});

test("Server registration and instructions include report PDF tools and Outlook draft-only rules", () => {
  const readOnlyNames = registeredTools({ writesEnabled: false, referralWrites: false }).map((t) => t.name);
  assert.ok(readOnlyNames.includes("goat_report_pdf_options"));
  assert.ok(!readOnlyNames.includes("goat_generate_report_pdf"));
  assert.ok(!readOnlyNames.includes("goat_confirm_save_report_pdf"));

  const withRefNames = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(withRefNames.includes("goat_report_pdf_options"));
  assert.ok(withRefNames.includes("goat_generate_report_pdf"));
  assert.ok(withRefNames.includes("goat_confirm_save_report_pdf"));

  const instr = mcpInstructions(false, true);
  assert.match(instr, /goat_report_pdf_options/);
  assert.match(instr, /Recommend Decompression\?/);
  assert.match(instr, /Outlook DRAFT ONLY/);
  assert.match(instr, /_____/);
});

// ---- Future Care Amount auto-link (GOA-148) ----
const SAVED_FC_AMOUNTS = [
  "$2,000.00 to $2,5000.00",
  "$3,000.00 to $3,5000.00",
  "$4,250.00 to $5,5000.00",
  "$4,000.00 to $5,0000.00 ($2,000.00 to $2,500.00 per region)",
  "$6,000.00 to $7,0000.00 ($3,000.00 to $3,500.00 per region)",
  "$8,500.00 to $11,0000.00 ($4,250.00 to $5,500.00 per region)",
];
const FIXED_FC_AMOUNTS = SAVED_FC_AMOUNTS.map(correctNarrativeAmountTypos);

function fixtureWithAmounts(amounts: string[]) {
  const fx = makeFixture();
  fx.kvStore.set(REPORT_TEMPLATES_KEY, {
    templates: [
      {
        ...piDischargeTemplate,
        prompts: piDischargeTemplate.prompts.map((p) =>
          p.token === FUTURE_CARE_AMOUNT_TOKEN
            ? { ...p, options: amounts }
            : p.token === HOW_MANY_TREATMENTS_TOKEN
              ? { ...p, options: ["six to eight", "ten to twelve", "fifteen to twenty"] }
              : p,
        ),
      },
    ],
  });
  return fx;
}

async function appliedAnswers(fx: ReturnType<typeof makeFixture>, args: Record<string, unknown>) {
  const res = await runTool(generateReportPdfTool, fx.caller, { patient: "Elena Rivera", ...args }, NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return {};
  const d = res.data as Record<string, unknown>;
  if (d.status === "needs_inputs") return { __needs: d };
  return ((d.report_pdf as Record<string, unknown>).prompt_answers_applied ?? {}) as Record<string, unknown>;
}

test("Future Care auto-link: all 6 combinations fill from Region + Treatments when no amount is given", async () => {
  const combos: Array<[string, string, number]> = [
    ["cervical", "six to eight", 0],
    ["lumbar", "ten to twelve", 1],
    ["cervical", "fifteen to twenty", 2],
    ["cervical and lumbar", "six to eight", 3],
    ["lumbar and cervical", "ten to twelve", 4],
    ["cervical and lumbar", "fifteen to twenty", 5],
  ];
  for (const [region, treatments, idx] of combos) {
    const fx = fixtureWithAmounts(SAVED_FC_AMOUNTS);
    const applied = await appliedAnswers(fx, {
      recommend_decompression: true,
      spine_region: region,
      how_many_treatments: treatments,
    });
    assert.equal(applied[FUTURE_CARE_AMOUNT_TOKEN], FIXED_FC_AMOUNTS[idx], region + " / " + treatments);
    assert.equal(fx.uploadedPaths.length, 0);
  }
});

test("Future Care auto-link: price-edited saved choices still match", async () => {
  const edited = [
    "$2,200.00 to $2,700.00",
    "$3,200.00 to $3,700.00",
    "$4,500.00 to $5,750.00",
    "$4,400.00 to $5,400.00 ($2,200.00 to $2,700.00 per region)",
    "$6,400.00 to $7,400.00 ($3,200.00 to $3,700.00 per region)",
    "$9,000.00 to $11,500.00 ($4,500.00 to $5,750.00 per region)",
  ];
  const fx = fixtureWithAmounts(edited);
  const a = await appliedAnswers(fx, { recommend_decompression: true, spine_region: "lumbar", how_many_treatments: "10-12" });
  assert.equal(a[FUTURE_CARE_AMOUNT_TOKEN], edited[1]);
  const b = await appliedAnswers(fx, {
    recommend_decompression: true,
    prompt_answers: { [SPINE_REGION_TOKEN]: "cervical and lumbar", [HOW_MANY_TREATMENTS_TOKEN]: "fifteen to twenty" },
  });
  assert.equal(b[FUTURE_CARE_AMOUNT_TOKEN], edited[5]);
});

test("Future Care auto-link: an explicit caller amount always wins", async () => {
  const fx = fixtureWithAmounts(SAVED_FC_AMOUNTS);
  const a = await appliedAnswers(fx, {
    recommend_decompression: true,
    spine_region: "cervical",
    how_many_treatments: "six to eight",
    future_care_amount: "$9,999.00",
  });
  assert.equal(a[FUTURE_CARE_AMOUNT_TOKEN], "$9,999.00");
  const b = await appliedAnswers(fx, {
    recommend_decompression: true,
    spine_region: "cervical and lumbar",
    how_many_treatments: "ten to twelve",
    prompt_answers: { "Future Care Amount": FIXED_FC_AMOUNTS[0] },
  });
  assert.equal(b[FUTURE_CARE_AMOUNT_TOKEN], FIXED_FC_AMOUNTS[0]);
});

test("Future Care auto-link: custom / 3-region / blank inputs are not guessed", async () => {
  const fx = fixtureWithAmounts(SAVED_FC_AMOUNTS);
  for (const [region, treatments] of [
    ["cervical, thoracic and lumbar", "six to eight"],
    ["whole spine", "six to eight"],
    ["cervical", "a few"],
    ["", "six to eight"],
  ]) {
    const a = await appliedAnswers(fx, {
      recommend_decompression: true,
      spine_region: region,
      how_many_treatments: treatments,
    });
    assert.ok(!a[FUTURE_CARE_AMOUNT_TOKEN], "no auto amount for " + JSON.stringify([region, treatments]));
  }
});

test("Future Care auto-link: Recommend Decompression = No leaves the amount blank", async () => {
  const fx = fixtureWithAmounts(SAVED_FC_AMOUNTS);
  const a = await appliedAnswers(fx, {
    recommend_decompression: false,
    spine_region: "cervical",
    how_many_treatments: "six to eight",
  });
  assert.ok(!a[FUTURE_CARE_AMOUNT_TOKEN]);
  assert.doesNotMatch(lastRenderedHtml, /estimated future care of \\$/i);
});

test("goat_report_pdf_options annotates Future Care Amount as auto-filled", async () => {
  const fx = fixtureWithAmounts(SAVED_FC_AMOUNTS);
  const res = await runTool(reportPdfOptionsTool, fx.caller, { patient: "Elena Rivera" }, NOW);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const prompts = (res.data as Record<string, unknown>).prompts as Array<Record<string, unknown>>;
  const future = prompts.find((p) => p.token === FUTURE_CARE_AMOUNT_TOKEN);
  assert.ok(future);
  const info = future.future_care_auto_amount as Record<string, unknown>;
  assert.ok(info, "future_care_auto_amount metadata present");
  assert.deepEqual(info.auto_filled_from, [SPINE_REGION_TOKEN, HOW_MANY_TREATMENTS_TOKEN]);
  const mapping = info.auto_amount_mapping as Array<Record<string, unknown>>;
  assert.equal(mapping.length, 6);
  assert.deepEqual(mapping.map((m) => m.future_care_amount), FIXED_FC_AMOUNTS);
  assert.match(mcpInstructions(false, true), /Future Care Amount is filled in automatically/);
});

// ---- Future Care -> Future Non-Surgical Spinal Decompression gap (server cleanup parity) ----
// Exact HTML pattern from the saved Glendale Personal Injury Discharge template:
// the empty {{#if DECOMPRESSION_SUMMARY}} block sits between two "\n\n" blank
// lines, so dropping it leaves 4 newlines (3-4 blank lines) unless the
// narrative cleanup runs. The on-site preview runs that cleanup in the
// browser; G.O.A.T.+ PDFs must run it on the server too.
const futureCareGapTemplate = {
  ...piDischargeTemplate,
  body:
    '<div><b><u><span style="font-size: 14px;">Future Care\n</span></u></b>Patient is anticipated to require care at a frequency of twenty to thirty-six treatments within the next twelve months. With these figures it is safe to assume that {{MR_MRS_MS_LAST_NAME}} will require at the minimum of $5,000.00 to $8,600.00 for future care.\n\n' +
    '<b><u>{{#if DECOMPRESSION_SUMMARY}}Spinal Decompression</u></b></div><div>{{DECOMPRESSION_SUMMARY}}</div><div>{{/if}}\n\n' +
    '<b><u>Future Non-Surgical Spinal Decompression</u></b></div><div>{{MR_MRS_MS_LAST_NAME}} would benefit from future non-surgical spinal decompression treatments. This amount is inclusive of two examinations.\n\n</div>' +
    '<div><span style="font-size: 14px;"><b style="text-decoration-line: underline;">Research Articles\n</b></span></div>',
};

test("goat_generate_report_pdf: Future Care -> Future Non-Surgical Spinal Decompression keeps the on-site single blank line", async () => {
  const { caller } = makeFixture({
    kvExtra: { [REPORT_TEMPLATES_KEY]: { templates: [futureCareGapTemplate] } },
  });
  const res = await runTool(
    generateReportPdfTool,
    caller,
    {
      patient: "Elena Rivera",
      recommend_decompression: true,
      how_many_treatments: "ten to twelve",
      spine_region: "cervical",
    },
    NOW,
  );
  assert.equal(res.ok, true);
  const html = lastRenderedHtml;
  const start = html.indexOf("for future care.");
  const end = html.indexOf("Future Non-Surgical Spinal Decompression", start);
  assert.ok(start >= 0 && end > start, "both Future Care and Future Non-Surgical Spinal Decompression present");
  const between = html.slice(start + "for future care.".length, end);
  // Same output the browser cleanup gives the on-site preview.
  assert.equal(between, "\n</div><div>\n<b><u>", "exactly one blank line between the sections: " + JSON.stringify(between));
  assert.doesNotMatch(between, /\n\n/, "no doubled blank lines");
  assert.doesNotMatch(between, /<b><u><\/u><\/b>|<div><\/div>/, "no leftover empty tags from the dropped conditional");
  // The intentional single blank line before Research Articles is kept.
  assert.match(html, /inclusive of two examinations\.\n\n<\/div><div><span[^>]*><b[^>]*>Research Articles/);
});

// ── Side-by-side report letterhead: logo left, office details right ──
const TEST_LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("letterhead: logo + office details render side by side (logo left, details right-aligned)", () => {
  const html = buildNarrativeLetterheadHtml({
    headerHtml: "Prime Spine &amp; Wellness\n815 E. Colorado St.",
    logoDataUrl: TEST_LOGO,
    includeLogo: true,
    headerFontFamily: "Georgia, serif",
  });
  assert.match(html, /^<table class="narrative-letterhead narrative-letterhead-split"/);
  const logoCell = html.indexOf("narrative-letterhead-logo-cell");
  const logo = html.indexOf("<img");
  const infoCell = html.indexOf("narrative-letterhead-info\"");
  const info = html.indexOf("Prime Spine");
  assert.ok(logoCell >= 0 && logo > logoCell && infoCell > logo && info > infoCell, "logo cell comes before the office details cell");
  assert.match(html, /narrative-letterhead-info" style="[^"]*text-align:right/);
  assert.match(html, /narrative-letterhead-info" style="[^"]*vertical-align:middle/);
  assert.match(html, /font-family:Georgia, serif/);
  assert.doesNotMatch(html, />\s+</, "no source whitespace between tags that pre-wrap would show");
});

test("letterhead fallback: no logo leaves the office details alone, left-aligned", () => {
  for (const opts of [
    { logoDataUrl: "", includeLogo: true },
    { logoDataUrl: TEST_LOGO, includeLogo: false },
  ]) {
    const html = buildNarrativeLetterheadHtml({ headerHtml: "<p>Prime Spine</p>", ...opts });
    assert.match(html, /^<div class="narrative-letterhead narrative-letterhead-info-only" style="text-align:left;">/);
    assert.doesNotMatch(html, /<img|<table/);
    assert.match(html, /<p>Prime Spine<\/p>/);
  }
});

test("letterhead fallback: no office details leaves the logo alone on the left", () => {
  const html = buildNarrativeLetterheadHtml({ headerHtml: "   ", logoDataUrl: TEST_LOGO, includeLogo: true });
  assert.match(html, /^<div class="narrative-letterhead narrative-letterhead-logo-only" style="text-align:left;"><img /);
  assert.doesNotMatch(html, /<table/);
});

test("letterhead fallback: neither logo nor office details renders nothing", () => {
  assert.equal(buildNarrativeLetterheadHtml({ headerHtml: "", logoDataUrl: "", includeLogo: true }), "");
  assert.equal(joinNarrativeLetterheadAndBody("", "<p>Body</p>"), "<p>Body</p>");
  assert.equal(joinNarrativeLetterheadAndBody("<table></table>", "<p>Body</p>"), "<table></table><br/><p>Body</p>");
});

test("letterhead: logo shows unless the active document header turns it off", () => {
  assert.equal(narrativeReportShowsLogo({ active: true, showOfficeLogo: true }), true);
  assert.equal(narrativeReportShowsLogo({ active: true, showOfficeLogo: false }), false);
  assert.equal(narrativeReportShowsLogo({ active: false, showOfficeLogo: false }), true);
});

async function renderLetterheadPdfHtml(header: Record<string, unknown>, logoDataUrl: string) {
  const { caller } = makeFixture({
    kvExtra: {
      [OFFICE_SETTINGS_KEY]: {
        officeName: "Prime Spine & Wellness - Glendale",
        address: "123 Brand Blvd, Glendale, CA",
        phone: "(818) 555-0100",
        fax: "(818) 555-0101",
        email: "glendale@primespine.example",
        doctorName: "Dr. Mike",
        logoDataUrl,
      },
      [DOCUMENT_TEMPLATES_KEY]: { header, templates: [] },
    },
  });
  const res = await runTool(
    generateReportPdfTool,
    caller,
    { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "ten to twelve", spine_region: "cervical" },
    NOW,
  );
  assert.equal(res.ok, true);
  return lastRenderedHtml;
}

test("goat_generate_report_pdf: letterhead puts the logo left and office details right, with no second logo on top", async () => {
  const html = await renderLetterheadPdfHtml(
    { active: true, body: "LETTERHEAD {{OFFICE_NAME}}", fontFamily: "Georgia, serif", showOfficeLogo: true },
    TEST_LOGO,
  );
  const content = html.slice(html.indexOf('<div class="content">'));
  assert.match(content, /<table class="narrative-letterhead narrative-letterhead-split"/);
  assert.ok(content.indexOf("<img") < content.indexOf("LETTERHEAD"), "logo is left of the office details");
  assert.ok(content.indexOf("LETTERHEAD") < content.indexOf("Patient:"), "letterhead comes before the report body");
  // RPT-03: the Discharge report now always attaches the Billing Statement, which has its own heading.
  assert.equal((html.split('class="billing-pages"')[0].match(/<img alt="Office Logo"/g) ?? []).length, 1, "logo appears once");
  assert.doesNotMatch(html, /class="office-logo"/, "no separate logo above the letterhead");
  assert.doesNotMatch(html, /<div class="header-top">/);
  // Survives the print layout pass (label/value hanging indent) unchanged.
  assert.match(content, /narrative-letterhead-info" style="[^"]*text-align:right[^>]*>LETTERHEAD/);
});

test("goat_generate_report_pdf: letterhead without a logo keeps the office details alone", async () => {
  const html = await renderLetterheadPdfHtml(
    { active: true, body: "LETTERHEAD {{OFFICE_NAME}}", fontFamily: "Georgia, serif", showOfficeLogo: true },
    "",
  );
  assert.match(html, /narrative-letterhead-info-only/);
  assert.doesNotMatch(html, /narrative-letterhead-split|<img alt="Office Logo"/);
});

test("goat_generate_report_pdf: logo only (document header off) stays on the left", async () => {
  const html = await renderLetterheadPdfHtml(
    { active: false, body: "LETTERHEAD {{OFFICE_NAME}}", fontFamily: "Georgia, serif", showOfficeLogo: true },
    TEST_LOGO,
  );
  assert.match(html, /narrative-letterhead-logo-only/);
  assert.doesNotMatch(html, /LETTERHEAD|class="office-logo"/);
  assert.equal((html.split('class="billing-pages"')[0].match(/<img alt="Office Logo"/g) ?? []).length, 1);
});

const PREVIEW_ARGS = { patient: "Elena Rivera", recommend_decompression: false, how_many_treatments: "ten to twelve", spine_region: "cervical" };

test("RPT-03 / RPT-02 / RPT-07: a Discharge report attaches the Initial Exam and Billing Statement without being asked", async () => {
  const { caller } = makeFixture();
  const res = await runTool(generateReportPdfTool, caller, { ...PREVIEW_ARGS, attach_billing: false }, NOW);
  assert.equal(res.ok, true);
  assert.match(lastRenderedHtml, /class="billing-pages"/);
  assert.match(lastRenderedHtml, /Begin conservative chiropractic care/);
});

test("DX-01: a Discharge report is refused while there are no ICD-10 codes", async () => {
  const { caller, uploadedPaths } = makeFixture();
  const res = await runTool(generateReportPdfTool, caller, { ...PREVIEW_ARGS, exclude_diagnosis_codes: ["S13.4XXA"] }, NOW);
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.refusal, /no ICD-10 diagnosis codes/);
  assert.equal(uploadedPaths.length, 0);
});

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
  console.log("\n" + passed + "/" + tests.length + " report PDF MCP tests passed.");
  setReportPdfRendererForTests(null);
}

void main();
