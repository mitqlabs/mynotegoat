/**
 * G.O.A.T.+ Discharge pipeline: RPT-05, short confirm_ids, signed download
 * links, goat_download_file and goat_finish_discharge.
 * Made-up fixtures only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/mcp-discharge-pipeline.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMcpHandler } from "mcp-handler";
import { buildNarrativeReportContext, renderNarrativeReportBody } from "../../src/lib/report-generator";
import { sampleReportInput } from "../../src/lib/report-template-sample";
import { isPostDischargeVisit } from "../../src/lib/tits-post-discharge-guard";
import { PATIENT_DIAGNOSES_STORAGE_KEY } from "../../src/lib/patient-diagnoses";
import { buildAccess } from "../../src/lib/mcp/access";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import { CONFIRM_TTL_MS, mintConfirmToken } from "../../src/lib/mcp/confirm-token";
import type { EncounterFullRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { AppointmentRowLite, FileRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { KEYS } from "../../src/lib/mcp/records";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { mcpInstructions, registerGoatServer, registeredTools, runTool } from "../../src/lib/mcp/server";
import { OFFICE_SETTINGS_KEY, type McpCaller } from "../../src/lib/mcp/session";
import { TEMP_ID, supabaseTempStore, tempFolderFor, tempNameFor, type McpTempStore } from "../../src/lib/mcp/temp-store";
import { confirmFinishDischargeTool, finishDischargeTool } from "../../src/lib/mcp/tools/finish-discharge-tools";
import { listFilesTool } from "../../src/lib/mcp/tools/office-tools";
import { downloadFileTool, readFileTool } from "../../src/lib/mcp/tools/read-file-tool";
import { DOCUMENT_TEMPLATES_KEY } from "../../src/lib/mcp/tools/referral-pdf-tools";
import { confirmUpdateReexamFindingsTool, updateReexamFindingsTool } from "../../src/lib/mcp/tools/report-fast-path-tools";
import { confirmSaveReportPdfTool, generateReportPdfTool, REPORT_TEMPLATES_KEY, setReportPdfRendererForTests } from "../../src/lib/mcp/tools/report-pdf-tools";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const OWNER = "11111111-1111-4111-8111-111111111111";
const WS = OWNER + ":main-office";
const NOW = new Date("2026-12-27T20:00:00Z");
const FIXTURES = join(__dirname, "fixtures");
const fx = (n: string) => readFileSync(join(FIXTURES, n), "utf8");
const OFFICE_MACROS = JSON.parse(fx("office-macro-library-all.json")) as unknown[];
const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Pages /Count 1 >> endobj\n2 0 obj << /Type /Page >> endobj\n%%EOF");

let rendered = "";
let renders = 0;
setReportPdfRendererForTests(async (html) => {
  rendered = html;
  renders += 1;
  return PDF;
});

const LATE = {
  id: "sp-late",
  specialist: "Dr. Pat Example",
  sentDate: "",
  scheduledDate: "",
  completedDate: "11/19/2026",
  reportReceivedDate: "12/16/2026",
  reportReviewedDate: "",
  recommendations: "Cervical:\nRecommend cervical epidural injection.",
  findings: "Late specialist finding.",
};
const EARLY = {
  id: "sp-early",
  specialist: "Dr. Robin Sample",
  sentDate: "08/01/2026",
  scheduledDate: "",
  completedDate: "08/20/2026",
  reportReceivedDate: "08/25/2026",
  reportReviewedDate: "",
  recommendations: "Lumbar:\nRecommend lumbar physical therapy.",
};

function memoryTemp(clock: { ms: number }) {
  const objects = new Map<string, { bytes: Uint8Array; at: number }>();
  const key = (s: { ownerId: string; userId: string }, k: "confirm" | "pdf", id: string) => tempFolderFor(s) + "/" + tempNameFor(k, id);
  const store: McpTempStore = {
    async put(s, k, id, bytes) { objects.set(key(s, k, id), { bytes, at: clock.ms }); return true; },
    async get(s, k, id) { return objects.get(key(s, k, id))?.bytes ?? null; },
    async drop(s, k, id) { objects.delete(key(s, k, id)); },
    async link(s, k, id, seconds) { return objects.has(key(s, k, id)) ? "https://temp.example/" + key(s, k, id) + "?exp=" + seconds : null; },
    async prune(s, cutoff) {
      for (const [p, o] of objects) if (p.startsWith(tempFolderFor(s) + "/") && o.at < cutoff) objects.delete(p);
    },
  };
  return { objects, store };
}

function encounter(id: string, type: string, date: string, signed: boolean): EncounterFullRow {
  return {
    id, workspace_id: WS, patient_id: "pat-1", patient_name: "Rivera, Elena", provider: "Dr. Demo",
    appointment_type: type, encounter_date: date, start_time: "09:00",
    soap: {
      subjective: fx("reexam-subjective-macro-chips.html"),
      objective: fx("reexam-objective-macro-chips.html"),
      assessment: fx("reexam-assessment-macro-chips.html"),
      plan: fx("reexam-plan-macro-chips.html"),
    },
    macro_runs: [
      { id: "emr-1785261338712-hkny26", section: "objective", macroId: "macro-objective-1775356237116", macroName: "Cervical", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
      { id: "emr-1797732122424-9hhxfp", section: "plan", macroId: "macro-plan-followup", macroName: "Evaluation", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
    ] as unknown as EncounterFullRow["macro_runs"],
    diagnoses: [],
    charges: [{ id: "c-" + id, procedureCode: "99213", name: "Evaluation", unitPrice: 150, units: 1 }] as unknown as EncounterFullRow["charges"],
    signed, signed_at: signed ? "2026-07-01T18:00:00Z" : "",
    created_at_record: "2026-07-01T18:00:00Z", updated_at_record: "2026-07-01T18:00:00Z", updated_at: "v1",
  };
}

function world(opts: { specialists?: unknown[]; discharge?: string; apptStatus?: string } = {}) {
  const patient = {
    id: "pat-1", full_name: "Rivera, Elena", dob: "04/12/1988", sex: "Female", phone: "", email: "", address: "",
    attorney: "Summit Injury Law", case_status: "Active", date_of_loss: "06/20/2026",
    matrix: { initialExam: "07/01/2026", discharge: opts.discharge ?? "" },
    alerts: null, is_cash_patient: false, location_id: "", related_cases: null,
    xray_referrals: [], mri_referrals: [], specialist_referrals: opts.specialists ?? [LATE],
  } as unknown as PatientRowLite;
  const encounters = [encounter("enc-ie", "Initial Exam", "07/01/2026", true), encounter("enc-dc", "PI Discharge", "09/30/2026", false)];
  const appts: AppointmentRowLite[] = [{
    id: "ap-dc", patient_id: "pat-1", patient_name: "Rivera, Elena", provider: "Dr. Demo", location: "", appointment_type: "PI Discharge",
    room: "", date: "2026-09-30", start_time: "09:00", duration_min: 15, status: opts.apptStatus ?? "Check In",
  }];
  const kv = new Map<string, { value: unknown; at: string }>();
  const set = (k: string, value: unknown) => kv.set(k, { value, at: "t0" });
  set(OFFICE_SETTINGS_KEY, { officeName: "Demo Clinic", doctorName: "Dr. Demo" });
  set(KEYS.contacts, [{ id: "a1", name: "Summit Injury Law", category: "Attorney", email: "records@summit.example" }]);
  set(KEYS.files, {
    folders: [{ id: "SYSTEM-PATIENT-pat-1", patientId: "pat-1", name: "Rivera, Elena", isSystemFolder: true, deleted: false }],
    files: [{ id: "manual-1", folderId: "SYSTEM-PATIENT-pat-1", name: "Manual Discharge Report.pdf", storagePath: OWNER + "/SYSTEM-PATIENT-pat-1/manual.pdf", mimeType: "application/pdf", sizeBytes: PDF.byteLength, createdAt: "2026-12-01T00:00:00Z" }],
  });
  set(DOCUMENT_TEMPLATES_KEY, { header: { active: false, body: "" }, templates: [] });
  set(REPORT_TEMPLATES_KEY, { templates: [{
    id: "tpl-dc", name: "Personal Injury Discharge", fontFamily: "Georgia, serif", active: true, prompts: [],
    body: "<p>Patient: {{PATIENT_FULL_NAME}}</p><p><b>Specialists</b></p><p>{{SPECIALIST_SUMMARY}}</p><p>Patient was referred to {{SPECIALIST_NAME}}.</p><p>Diagnoses: {{DIAGNOSIS_LIST}}</p>",
  }] });
  set(PATIENT_DIAGNOSES_STORAGE_KEY, { "pat-1": [{ id: "dx-1", code: "S13.4XXA", description: "Sprain of ligaments of cervical spine", source: "Manual", createdAt: "2026-07-01" }] });
  set("casemate.macro-library.v1", { templates: OFFICE_MACROS });

  const blobs = new Map<string, Uint8Array>([[OWNER + "/SYSTEM-PATIENT-pat-1/manual.pdf", PDF]]);
  const sqlFiles: FileRowLite[] = [];
  const reader: McpReader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_w, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) if (kv.has(k)) m.set(k, structuredClone(kv.get(k)!.value));
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: [structuredClone(patient)] }; },
    async appointments() { return { ok: true, data: structuredClone(appts) }; },
    async encounters() { return { ok: true, data: structuredClone(encounters) as never }; },
    async encounterNotesForPatient() { return { ok: true, data: structuredClone(encounters) as never }; },
    async encounterNoteById(_w, id) { return { ok: true, data: (structuredClone(encounters.find((e) => e.id === id)) ?? null) as never }; },
    async files() { return { ok: true, data: sqlFiles }; },
    async downloadFile(p) { return { ok: true, data: blobs.get(p) ?? null }; },
  };
  let v = 1;
  const encWriter: McpEncounterWriter = {
    async encountersForPatient() { return { ok: true, data: structuredClone(encounters) }; },
    async encounterById(_w, id) { return { ok: true, data: structuredClone(encounters.find((e) => e.id === id)) ?? null }; },
    async insertEncounter() { return { ok: false, error: "no" }; },
    async updateEncounter(_w, id, expected, patch) {
      const e = encounters.find((x) => x.id === id)!;
      if (e.updated_at !== expected || e.signed) return { ok: false, error: "conflict", conflict: true };
      Object.assign(e, patch, { updated_at: "v" + ++v });
      return { ok: true };
    },
    async closeEncounter(_w, id, expected, at) {
      const e = encounters.find((x) => x.id === id)!;
      if (e.updated_at !== expected || e.signed) return { ok: false, error: "conflict", conflict: true };
      Object.assign(e, { signed: true, signed_at: at, updated_at: "v" + ++v });
      return { ok: true };
    },
  };
  const clock = { ms: NOW.getTime() };
  const temp = memoryTemp(clock);
  const caller: McpCaller = {
    userId: OWNER, email: "demo@example.test", label: "Dr. Demo", ownerId: OWNER, workspaceId: WS, demo: false,
    access: buildAccess({ member: null, moduleVisibility: null, adminAccessRow: null, roleSettingsRow: null, patientPagePrefsRow: null }),
    office: { officeName: "Demo Clinic", locations: [], multiLocation: false } as unknown as McpCaller["office"],
    timezone: "America/Los_Angeles", mainLocationId: "", closedStatuses: ["Closed"],
    reader, audit: { async append() { return true; } }, writer: {} as McpCaller["writer"],
    demoOnly: false, confirmSecret: "test-secret-discharge-pipeline-0123456789", referralWrites: true, officeWrites: true,
    referrals: NO_REFERRAL_WRITER,
    files: {
      async kvSnapshot(_w, k) { const r = kv.get(k); return { ok: true, data: r ? { value: structuredClone(r.value), updatedAt: r.at } : { value: null, updatedAt: null } }; },
      async kvReplace(_w, k, value, expected) {
        const r = kv.get(k);
        if ((r?.at ?? null) !== expected) return { ok: false, error: "conflict", conflict: true };
        kv.set(k, { value: structuredClone(value), at: "t" + ++v });
        return { ok: true };
      },
      async uploadPdf(p, b) { blobs.set(p, b); return { ok: true }; },
      async signedUrl(p, s) { return blobs.has(p) ? "https://files.example/" + p + "?exp=" + s : null; },
    },
    encounters: encWriter,
    appointmentStatus: {
      async checkInScheduledAppointment() { return { ok: false, error: "no" }; },
      async checkOutAppointment(_w, _p, id) {
        const a = appts.find((x) => x.id === id)!;
        if (a.status !== "Check In") return { ok: false, error: "conflict", conflict: true };
        a.status = "Check Out";
        return { ok: true };
      },
    },
    tempStore: temp.store,
    clientId: "test",
  };
  const files = () => (kv.get(KEYS.files)!.value as { files: Array<{ id: string; name: string }> }).files;
  const dxCodes = () => (kv.get(PATIENT_DIAGNOSES_STORAGE_KEY)!.value as Record<string, Array<{ code: string }>>)["pat-1"].map((d) => d.code);
  return { caller, encounters, appts, kv, blobs, sqlFiles, temp, clock, files, dxCodes };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
async function call(tool: unknown, caller: McpCaller, args: Record<string, unknown>, now = NOW) {
  resetRateLimits();
  return runTool(tool as ToolDef, caller, args, now);
}
async function ok(tool: unknown, caller: McpCaller, args: Record<string, unknown>, now = NOW): Promise<Any> {
  const r = await call(tool, caller, args, now);
  assert.equal(r.ok, true, r.ok ? "" : r.refusal);
  return (r as { data: Any }).data;
}
const REPORT = { patient_id: "pat-1", recommend_decompression: false };

const tests: Array<[string, () => Promise<void> | void]> = [];
const test = (name: string, fn: () => Promise<void> | void) => tests.push([name, fn]);

// ---- RPT-05 ----
test("RPT-05: G.O.A.T.+ uses the Discharge visit date when the Discharge box is empty", async () => {
  const w = world();
  await ok(generateReportPdfTool, w.caller, REPORT);
  assert.match(rendered, /Referred to Dr\. Pat Example/);
  assert.doesNotMatch(rendered, /Recommendations:/);
  assert.doesNotMatch(rendered, /epidural injection|Late specialist finding/);
  assert.doesNotMatch(rendered, /Patient was referred to -\./);
});

test("RPT-05: falls back to the Discharge encounter when no attended appointment is found", async () => {
  const w = world({ apptStatus: "Scheduled" });
  await ok(generateReportPdfTool, w.caller, REPORT);
  assert.match(rendered, /Referred to Dr\. Pat Example/);
  assert.doesNotMatch(rendered, /Recommendations:/);
});

test("RPT-05: a specialist seen before Discharge keeps Recommendations", async () => {
  const w = world({ specialists: [EARLY, LATE] });
  await ok(generateReportPdfTool, w.caller, REPORT);
  assert.match(rendered, /lumbar physical therapy/);
  assert.equal((rendered.match(/Recommendations:/g) ?? []).length, 1);
  assert.match(rendered, /Referred to Dr\. Pat Example/);
  assert.doesNotMatch(rendered, /epidural injection/);
});

test("RPT-05: the shared website report builder suppresses the same post-discharge visit", () => {
  const input = sampleReportInput(["Initial Exam", "Discharge"], true);
  input.reportName = "Personal Injury Discharge";
  input.additional.dischargeDate = "09/30/2026";
  input.specialistReferrals = [LATE];
  const { context, rawHtmlTokens } = buildNarrativeReportContext(input);
  const html = renderNarrativeReportBody("<p><b>Specialists</b></p><p>{{SPECIALIST_SUMMARY}}</p>", context, rawHtmlTokens);
  assert.match(html, /Referred to Dr\. Pat Example/);
  assert.doesNotMatch(html, /Recommendations:|Findings:/);
  assert.equal(context.SPECIALIST_1_RECOMMENDATIONS, "");
  assert.equal(context.SPECIALIST_RECOMMENDATIONS, "Referred to Dr. Pat Example");
  assert.equal(isPostDischargeVisit({ specialist: "X", completed_date: "2026-11-19" }, "09/30/2026"), true);
  assert.equal(isPostDischargeVisit({ specialist: "X", completedDate: "09/30/2026" }, "09/30/2026"), false);
});

test("RPT-05: a blank specialist name never prints a referral to nobody", () => {
  const input = sampleReportInput(["Initial Exam"], true);
  input.reportName = "Personal Injury Discharge";
  input.additional.dischargeDate = "09/30/2026";
  input.specialistReferrals = [{ ...LATE, specialist: "-" }];
  const { context, rawHtmlTokens } = buildNarrativeReportContext(input);
  const html = renderNarrativeReportBody("<p>Seen. Patient was referred to {{SPECIALIST_NAME}}.</p><p>{{SPECIALIST_SUMMARY}}</p>", context, rawHtmlTokens);
  assert.doesNotMatch(html, /referred to -/i);
});

// ---- confirm_id ----
const ROM = { patient_id: "pat-1", encounter_id: "enc-dc", rom_updates: [{ region: "Cervical", movement: "Flexion", degrees: 30 }] };

test("confirm_id: short, stored server-side, works on another instance, single use", async () => {
  const w = world();
  const p = await ok(updateReexamFindingsTool, w.caller, ROM);
  assert.match(p.confirm_id, TEMP_ID);
  assert.equal(p.confirm_token, p.confirm_id);
  assert.equal(w.temp.objects.size, 1);
  const otherInstance = { ...w.caller };
  await ok(confirmUpdateReexamFindingsTool, otherInstance, { confirm_id: p.confirm_id });
  assert.match(w.encounters[1].soap.objective, /cervical_flexion_60_norm">30</);
  assert.equal(w.temp.objects.size, 0);
  const again = await call(confirmUpdateReexamFindingsTool, w.caller, { confirm_id: p.confirm_id });
  assert.equal(again.ok, false);
});

test("confirm_id: also accepted through confirm_token; wrong tool keeps it; expiry refuses", async () => {
  const w = world();
  const p = await ok(updateReexamFindingsTool, w.caller, ROM);
  const wrong = await call(confirmSaveReportPdfTool, w.caller, { confirm_token: p.confirm_token });
  assert.equal(wrong.ok, false);
  await ok(confirmUpdateReexamFindingsTool, w.caller, { confirm_token: p.confirm_token });

  const q = await ok(updateReexamFindingsTool, w.caller, { ...ROM, rom_updates: [{ region: "Cervical", movement: "Flexion", degrees: 40 }] });
  const late = await call(confirmUpdateReexamFindingsTool, w.caller, { confirm_id: q.confirm_id }, new Date(NOW.getTime() + CONFIRM_TTL_MS));
  assert.equal(late.ok, false);
  assert.equal(!late.ok && late.reason, "expired");
  assert.equal(w.temp.objects.size, 0);
});

test("confirm_id: another login can't use it, and old entries are pruned", async () => {
  const w = world();
  const p = await ok(updateReexamFindingsTool, w.caller, ROM);
  const stranger = { ...w.caller, userId: "22222222-2222-4222-8222-222222222222" };
  assert.equal((await call(confirmUpdateReexamFindingsTool, stranger, { confirm_id: p.confirm_id })).ok, false);
  w.clock.ms = NOW.getTime() + 3 * CONFIRM_TTL_MS;
  await ok(updateReexamFindingsTool, w.caller, ROM, new Date(w.clock.ms));
  assert.equal(w.temp.objects.size, 1);
});

test("confirm_id: legacy signed confirm_token still works; storage failure falls back to it", async () => {
  const w = world();
  const legacyCaller = { ...w.caller, tempStore: undefined };
  const legacy = await ok(updateReexamFindingsTool, legacyCaller, ROM);
  assert.equal(legacy.confirm_id, undefined);
  assert.match(legacy.confirm_token, /\./);
  await ok(confirmUpdateReexamFindingsTool, w.caller, { confirm_token: legacy.confirm_token });

  const broken = { ...w.caller, tempStore: { ...w.temp.store, put: async () => false } };
  const fb = await ok(updateReexamFindingsTool, broken, ROM);
  assert.match(fb.confirm_token, /\./);
  const forged = mintConfirmToken("nope", { k: "reexam_findings", u: OWNER, w: WS, p: {} }, NOW.getTime());
  assert.equal((await call(confirmUpdateReexamFindingsTool, w.caller, { confirm_token: forged })).ok, false);
});

test("confirm_id: the Supabase store only touches its own temporary folder", async () => {
  const removed: string[] = [];
  const bucket = {
    list: async () => ({ data: [{ name: "confirm-33333333-3333-4333-8333-333333333333.json", created_at: "2020-01-01" }, { name: "Patient.pdf", created_at: "2020-01-01" }], error: null }),
    remove: async (paths: string[]) => { removed.push(...paths); return { error: null }; },
    upload: async () => ({ error: null }),
  };
  const store = supabaseTempStore({ storage: { from: () => bucket } } as never);
  const scope = { ownerId: OWNER, userId: OWNER };
  await store.prune(scope, NOW.getTime());
  assert.deepEqual(removed, [OWNER + "/goat-mcp-temp/" + OWNER + "/confirm-33333333-3333-4333-8333-333333333333.json"]);
  assert.equal(await store.put(scope, "confirm", "../x", PDF), false);
});

test("confirm_id: MCP clients are offered confirm_id on confirm tools", async () => {
  const w = world();
  const handler = createMcpHandler((server) => registerGoatServer(server, w.caller, { writesEnabled: false, referralWrites: true, now: () => NOW }), {
    serverInfo: { name: "mynotegoat", version: "test" }, instructions: "test",
  });
  const post = async (body: unknown) => {
    const res = await handler(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(line ? line.slice(5) : text);
  };
  const listed = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const tools = listed.result.tools as Any[];
  for (const t of tools.filter((x) => x.name.startsWith("goat_confirm_"))) {
    assert.ok(t.inputSchema.properties.confirm_id, t.name);
    assert.ok(!(t.inputSchema.required ?? []).includes("confirm_token"), t.name);
  }
  const p = await ok(updateReexamFindingsTool, w.caller, ROM);
  resetRateLimits();
  const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "goat_confirm_update_reexam_findings", arguments: { confirm_id: p.confirm_id } } });
  assert.equal(res.result.structuredContent.saved, true);
});

// ---- download links ----
test("goat_generate_report_pdf: download_url by default, pdf_base64 only when asked", async () => {
  const w = world();
  const p = await ok(generateReportPdfTool, w.caller, REPORT);
  assert.match(p.report_pdf.download_url, /^https:\/\/temp\.example\/.*exp=900$/);
  assert.equal(p.report_pdf.pdf_base64, undefined);
  assert.equal(w.files().length, 1, "preview adds nothing to Patient Files");
  const withBytes = await ok(generateReportPdfTool, w.caller, { ...REPORT, include_pdf_base64: true });
  assert.equal(withBytes.report_pdf.pdf_base64, Buffer.from(PDF).toString("base64"));

  const saved = await ok(confirmSaveReportPdfTool, w.caller, { confirm_id: p.confirm_id });
  assert.match(saved.report_pdf.download_url, /^https:\/\/files\.example\//);
  assert.equal(saved.report_pdf.pdf_base64, undefined);
  const saved2 = await ok(confirmSaveReportPdfTool, w.caller, { confirm_id: withBytes.confirm_id, include_pdf_base64: true });
  assert.ok(saved2.report_pdf.pdf_base64);
});

test("goat_download_file: signed link for a manually saved Discharge PDF", async () => {
  const w = world();
  const d = await ok(downloadFileTool, w.caller, { patient_id: "pat-1", file: "Discharge" });
  assert.equal(d.file_name, "Manual Discharge Report.pdf");
  assert.equal(d.mime_type, "application/pdf");
  assert.equal(d.size_bytes, PDF.byteLength);
  assert.equal(d.expires_in_seconds, 900);
  assert.match(d.download_url, /^https:\/\/files\.example\//);
  assert.equal(d.base64, undefined);
  const b = await ok(downloadFileTool, w.caller, { patient_id: "pat-1", file_id: "manual-1", include_base64: true });
  assert.equal(b.base64, Buffer.from(PDF).toString("base64"));

  w.blobs.set(OWNER + "/x/sql.pdf", PDF);
  w.sqlFiles.push({ id: "sql-1", folder_id: "SYSTEM-PATIENT-pat-1", name: "Intake.pdf", mime_type: "application/pdf", size_bytes: 10, deleted: false, created_at_record: "2026-07-01", storage_path: OWNER + "/x/sql.pdf" });
  assert.equal((await ok(downloadFileTool, w.caller, { patient_id: "pat-1", file_name: "Intake.pdf" })).file_id, "sql-1");
  assert.equal((await ok(downloadFileTool, w.caller, { patient_id: "pat-1", file: "pdf" })).needs_choice, true);
  assert.equal((await ok(downloadFileTool, w.caller, { patient_id: "pat-1", file: "nothing" })).found, false);
});

test("goat_list_files and goat_read_file can hand out download links", async () => {
  const w = world();
  const plain = await ok(listFilesTool, w.caller, { patient: "pat-1" });
  assert.equal(plain.files[0].download_url, undefined);
  const linked = await ok(listFilesTool, w.caller, { patient: "pat-1", include_download_url: true });
  assert.equal(linked.files[0].file_id, "manual-1");
  assert.match(linked.files[0].download_url, /^https:\/\/files\.example\//);
  const r = await ok(readFileTool, w.caller, { patient_id: "pat-1", file_id: "manual-1" });
  assert.match(r.download_url, /^https:\/\/files\.example\//);
});

// ---- finish discharge ----
const FINISH = {
  patient_id: "pat-1",
  rom_updates: [{ region: "Cervical", movement: "Flexion", degrees: 30 }],
  prompt_updates: [{ section: "plan", prompt_id: "treatment_frequency", to: "1-2" }],
  include_diagnosis_codes: [{ code: "S33.5XXA", description: "Sprain of ligaments of lumbar spine" }],
  recommend_decompression: false,
};

test("goat_finish_discharge: preview saves nothing; confirm runs all four steps", async () => {
  const w = world();
  renders = 0;
  const p = await ok(finishDischargeTool, w.caller, FINISH);
  assert.equal(p.preview, true);
  assert.match(p.confirm_id, TEMP_ID);
  assert.equal(p.encounter.encounter_id, "enc-dc");
  assert.equal(p.steps.findings.will_save, true);
  assert.ok(p.steps.diagnoses.adding.includes("S33.5XXA"));
  assert.equal(p.steps.sign_and_checkout.action, "close_and_checkout");
  assert.equal(p.steps.discharge_pdf.template_name, "Personal Injury Discharge");
  const pj = JSON.stringify(p);
  assert.ok(pj.length < 8000, "compact preview: " + pj.length);
  assert.doesNotMatch(pj, /<span|<blockquote|pdf_base64/);
  assert.equal(renders, 0);
  assert.equal(w.encounters[1].signed, false);
  assert.deepEqual(w.dxCodes(), ["S13.4XXA"]);

  const c = await ok(confirmFinishDischargeTool, w.caller, { confirm_id: p.confirm_id });
  assert.equal(c.saved, true);
  const dc = w.encounters[1];
  assert.match(dc.soap.objective, /cervical_flexion_60_norm">30</);
  assert.match(dc.soap.plan, /treatment_frequency">1-2</);
  assert.ok(w.dxCodes().includes("S33.5XXA"));
  assert.equal(dc.signed, true);
  assert.equal(w.appts[0].status, "Check Out");
  assert.equal(renders, 1);
  assert.equal(w.files().length, 2);
  assert.equal(c.report_pdf.file_id, w.files()[1].id);
  assert.equal(c.report_pdf.attached_billing, true);
  assert.equal(c.report_pdf.attached_encounters_count, 2);
  assert.match(c.download_url, /^https:\/\/files\.example\//);
  assert.match(rendered, /S33\.5XXA/);
  assert.match(rendered, /Referred to Dr\. Pat Example/);
  assert.doesNotMatch(rendered, /Recommendations:/);
  const cj = JSON.stringify(c);
  assert.doesNotMatch(cj, /pdf_base64|<blockquote/);
  assert.ok(cj.length < 12000, "compact result: " + cj.length);
});

test("goat_finish_discharge: refuses a Discharge visit with no charges and can skip diagnoses", async () => {
  const w = world();
  w.encounters[1].charges = [];
  const r = await call(finishDischargeTool, w.caller, FINISH);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.refusal : "", /can't be signed and checked out/);

  const w2 = world();
  const p = await ok(finishDischargeTool, w2.caller, { patient_id: "pat-1", apply_diagnoses: false, recommend_decompression: false });
  assert.equal(p.steps.diagnoses.will_save, false);
  assert.equal(p.steps.findings.will_save, false);
  await ok(confirmFinishDischargeTool, w2.caller, { confirm_id: p.confirm_id });
  assert.deepEqual(w2.dxCodes(), ["S13.4XXA"]);
  assert.equal(w2.encounters[1].signed, true);
});

test("goat_finish_discharge: a failed PDF can be retried without redoing saved steps", async () => {
  const w = world();
  const p = await ok(finishDischargeTool, w.caller, FINISH);
  setReportPdfRendererForTests(async () => { throw new Error("down"); });
  const failed = await call(confirmFinishDischargeTool, w.caller, { confirm_id: p.confirm_id });
  setReportPdfRendererForTests(async (html) => { rendered = html; renders += 1; return PDF; });
  assert.equal(failed.ok, false);
  assert.match(!failed.ok ? failed.refusal : "", /Already saved: findings, diagnosis codes, sign and check out/);
  const c = await ok(confirmFinishDischargeTool, w.caller, { confirm_id: p.confirm_id });
  assert.equal(c.saved, true);
  assert.equal(w.files().length, 2);
});

test("registry and instructions include the new tools", () => {
  const ro = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(ro.includes("goat_download_file"));
  assert.ok(!ro.includes("goat_finish_discharge"));
  const all = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(all.includes("goat_finish_discharge") && all.includes("goat_confirm_finish_discharge"));
  const text = mcpInstructions(false, true);
  for (const n of ["goat_download_file", "goat_finish_discharge", "goat_confirm_finish_discharge", "confirm_id"]) assert.ok(text.includes(n), n);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); passed += 1; console.log("  PASS  " + name); }
    catch (err) { console.error("  FAIL  " + name); console.error(err); process.exitCode = 1; }
  }
  console.log("\n" + passed + "/" + tests.length + " discharge pipeline tests passed.");
  setReportPdfRendererForTests(null);
})();
