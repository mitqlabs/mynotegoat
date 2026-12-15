/**
 * G.O.A.T.+ MRI Referral (goat_prepare_mri_referral / goat_confirm_mri_referral):
 * body parts, imaging center matching, the switches (env flag, office switch,
 * role, Demo-only), preview saves nothing, confirm saves exactly the preview
 * (case entry + Case Flow date, PDF in the patient's file, Auto-Note), repeat
 * and conflict safety, the Activity Log row, and the settings switch.
 * Made-up fixtures only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/mcp-mri-referral.test.ts
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mcpReferralWritesEnabled, normalizeConnectorSwitch } from "../../src/lib/mcp/config";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AuditRowInput, McpBackend, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpCaseWriter } from "../../src/lib/mcp/case-writer";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import { confirmMriReferralTool, matchFacility, pickRegions, prepareMriReferralTool, referralGate, REFERRAL_TOOLS } from "../../src/lib/mcp/tools/referral-tools";
import { normalizeContacts } from "../../src/lib/mcp/records";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import type { ToolDef, ToolResult } from "../../src/lib/mcp/tools/shared";
import { formatImagingRegionsSummary, imagingMatrixFields, imagingRequestTokens, emptyImagingFormState } from "../../src/lib/imaging-referral";
import { nextConnectorSwitch } from "../../src/lib/mcp/connector-settings";
import { McpConnectorSettingsView } from "../../src/components/mcp-connector-settings";

let failures = 0;
const queue: Promise<void>[] = [];
let chain = Promise.resolve();
function test(name: string, fn: () => void | Promise<void>) {
  chain = chain.then(async () => {
    try {
      resetRateLimits();
      await fn();
      console.log("ok  -", name);
    } catch (e) {
      failures += 1;
      console.log("FAIL -", name);
      console.log(e);
    }
  });
  queue.push(chain);
}

const SECRET = "test-secret-0123456789-abcdefghij";
const NOW = new Date("2026-12-15T20:00:00Z");
const DEMO_USER = "demo-user-1";
const WS = DEMO_USER + ":demo-office";

function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: "Male", phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: null, related_cases: null, ...extra,
  };
}

interface World {
  patients: PatientRowLite[];
  cases: Map<string, { row: Record<string, unknown>; updatedAt: string }>;
  kv: Map<string, { value: unknown; updatedAt: string }>;
  uploads: { path: string; bytes: number }[];
  log: string[];
  html: string[];
  audit: AuditRowInput[];
  conflictsLeft: number;
  tick: number;
}

const CONTACTS = {
  contacts: [
    { id: "c1", name: "Insight Imaging", category: "Imaging Center", phone: "(555) 200-0001", fax: "(555) 200-0002", email: "", emails: [{ email: "referrals@insight.example", main: true }], address: "1 Scan Way" },
    { id: "c2", name: "Insight Imaging Burbank", category: "Imaging Center", phone: "", fax: "", email: "bur@insight.example", address: "" },
    { id: "c3", name: "Maple MRI", category: "Imaging Center", phone: "", fax: "", email: "", address: "" },
    { id: "c4", name: "Lantern Law", category: "Attorney", phone: "(555) 300-0000", fax: "", email: "cases@lantern.example", address: "" },
    { id: "c5", name: "Oak Diagnostics", category: "Specialist", phone: "", fax: "", email: "", address: "" },
  ],
};

function world(): World {
  const patients = [
    pat("p1", "Minasian, Andre", { matrix: { initialExam: "11/23/2026", xraySent: "2026-11-24", notes: "keep me" } }),
    pat("p2", "Quill, Rosa"),
    pat("p3", "Quill, Ronan"),
    pat("p4", "Harbor, Juno", { case_status: "Submitted" }),
    pat("p5", "Harbor, Juno", { date_of_loss: "11/01/2026" }),
  ];
  const cases = new Map<string, { row: Record<string, unknown>; updatedAt: string }>();
  for (const p of patients) cases.set(p.id, { row: { ...p, marital_status: "Single", mri_referrals: [], xray_referrals: [], specialist_referrals: [], updated_at: "t0" }, updatedAt: "t0" });
  const kv = new Map<string, { value: unknown; updatedAt: string }>();
  kv.set("casemate.mcp-connector.v1", { value: { enabled: true, timezone: "America/Los_Angeles", allowWrites: true }, updatedAt: "k0" });
  kv.set("casemate.contact-directory.v1", { value: CONTACTS, updatedAt: "k0" });
  kv.set("casemate.office-settings.v1", { value: { officeName: "Demo Spine", doctorName: "Dr. Wren", phone: "(555) 000-0000" }, updatedAt: "k0" });
  kv.set("casemate.case-statuses.v1", { value: { statuses: [{ name: "Submitted", isCaseClosed: true }] }, updatedAt: "k0" });
  kv.set("casemate.files.v1", { value: { folders: [{ id: "SYSTEM-PATIENT-p1", name: "112326MIAN Minasian, Andre", parentId: "SYSTEM-YEAR-2026", isSystemFolder: true, patientId: "p1", createdAt: "", updatedAt: "" }], files: [{ id: "FILE-old", folderId: "SYSTEM-PATIENT-p1", name: "Intake.pdf", storagePath: "x", mimeType: "application/pdf", sizeBytes: 1, createdAt: "", updatedAt: "", keepMe: true }], extra: "kept" }, updatedAt: "k0" });
  return { patients, cases, kv, uploads: [], log: [], html: [], audit: [], conflictsLeft: 0, tick: 0 };
}

function backend(w: World): McpBackend {
  const reader: McpReader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws, keys) { const m = new Map<string, unknown>(); for (const k of keys) if (w.kv.has(k)) m.set(k, w.kv.get(k)!.value); return { ok: true, data: m }; },
    async patients() { return { ok: true, data: w.patients }; },
    async appointments() { return { ok: true, data: [] }; },
    async encounters() { return { ok: true, data: [] }; },
    async files() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
  };
  const cases: McpCaseWriter = {
    async caseForUpdate(ws, id) { assert.equal(ws, WS); const c = w.cases.get(id); return { ok: true, data: c ? { row: structuredClone(c.row), updatedAt: c.updatedAt } : null }; },
    async updateCaseImaging(ws, id, expected, patch) {
      assert.equal(ws, WS);
      const c = w.cases.get(id)!;
      if (w.conflictsLeft > 0) { w.conflictsLeft -= 1; c.updatedAt = "t-other-" + w.conflictsLeft; c.row.matrix = { ...(c.row.matrix as object), otherEdit: "yes" }; return { ok: false, error: "changed", conflict: true }; }
      if (c.updatedAt !== expected) return { ok: false, error: "changed", conflict: true };
      w.log.push("update patients " + id);
      c.row = { ...c.row, ...patch };
      c.updatedAt = "t" + ++w.tick;
      return { ok: true };
    },
    async kvSnapshot(_ws, key) { const v = w.kv.get(key); return { ok: true, data: v ? { value: structuredClone(v.value), updatedAt: v.updatedAt } : { value: null, updatedAt: null } }; },
    async kvReplace(_ws, key, value, expected) {
      const v = w.kv.get(key);
      if ((v?.updatedAt ?? null) !== expected) return { ok: false, error: "changed", conflict: true };
      w.log.push("kv " + key);
      w.kv.set(key, { value, updatedAt: "k" + ++w.tick });
      return { ok: true };
    },
    async uploadPdf(path, bytes) { w.log.push("upload " + path); w.uploads.push({ path, bytes: bytes.byteLength }); return { ok: true }; },
    async signedUrl(path, seconds) { return "https://files.example/signed/" + encodeURIComponent(path) + "?expires=" + seconds; },
  };
  return {
    async getUser() { return { id: DEMO_USER, email: "demo@example.com", app_metadata: { demo_office: true }, email_confirmed_at: "2026-01-01" }; },
    readerFor: () => reader,
    writerFor: () => ({ async insertPatient() { throw new Error("no"); }, async insertAppointment() { throw new Error("no"); } }),
    auditFor: () => ({ async append(row) { w.audit.push(row); return true; } }),
    casesFor: () => cases,
    renderPdf: async (html) => { w.html.push(html); return new TextEncoder().encode("%PDF-1.7 fake " + html.length); },
  };
}

async function callerOf(w: World, opts: { referralWrites?: boolean; demoOnly?: boolean } = {}): Promise<McpCaller> {
  const r = await resolveSession("tok", backend(w), { demoOnly: opts.demoOnly ?? true, confirmSecret: SECRET, referralWrites: opts.referralWrites ?? true });
  assert.ok(r.ok, JSON.stringify(r));
  return (r as { ok: true; caller: McpCaller }).caller;
}

const run = (tool: unknown, c: McpCaller, args: unknown) => runTool(tool as ToolDef, c, args, NOW);
const data = (r: ToolResult) => { assert.ok(r.ok, !r.ok ? r.refusal : ""); return (r as { data: Record<string, any> }).data; };
const REQUEST = { patient: "Andre", regions: [{ region: "Cervical" }, { region: "Lumbar" }, { region: "Left Shoulder" }], facility: "insight imaging", sent_date: "12/21/2026" };

// ---- Shared pieces --------------------------------------------------------------

test("body parts: spoken words become the case page's region chips", () => {
  const r = pickRegions([{ region: "cervical" }, { region: "low back" }, { region: "Left Shoulder" }, { region: "knee", side: "both" }], "MRI");
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.regions, ["Cervical", "Lumbar", "Shoulder", "Knee"]);
  assert.deepEqual(r.lateralityByRegion, { Shoulder: "L", Knee: "BL" });
  assert.match(pickRegions([{ region: "Cervical", side: "Left" }], "MRI").problems[0], /doesn't take a side/);
  assert.match(pickRegions([{ region: "Humerus" }], "MRI").problems[0], /isn't one of the MRI body parts/);
  assert.match(pickRegions([{ region: "Shoulder", side: "Left" }, { region: "Shoulder", side: "Right" }], "MRI").problems[0], /use Both/);
  assert.deepEqual(pickRegions([{ region: "Shoulder" }], "MRI").noSide, ["Shoulder"]);
});

test("imaging center: exact Contacts match only, otherwise a question with candidates", () => {
  const contacts = normalizeContacts(CONTACTS);
  const hit = matchFacility(contacts, "INSIGHT imaging");
  assert.ok(hit.ok && hit.contact.name === "Insight Imaging" && hit.contact.email === "referrals@insight.example");
  const close = matchFacility(contacts, "Insight");
  assert.ok(!close.ok);
  assert.deepEqual(!close.ok && close.candidates.map((c) => c.name), ["Insight Imaging", "Insight Imaging Burbank"]);
  const elsewhere = matchFacility(contacts, "Oak Diagnostics");
  assert.ok(!elsewhere.ok && /filed under Specialist/.test(elsewhere.question));
  const none = matchFacility(contacts, "Nowhere Scans");
  assert.ok(!none.ok && /won't guess or add a contact/.test(none.question));
});

test("shared imaging helpers: one entry, regions text, Case Flow dates, template values", () => {
  const entry = { ...emptyImagingFormState("mri"), id: "mri-1", modalityLabel: "MRI" as const, center: "Insight Imaging", sentDate: "12/21/2026", regions: ["Cervical", "Lumbar", "Shoulder"], lateralityByRegion: { Shoulder: "L" as const } };
  assert.equal(formatImagingRegionsSummary(entry, "mri"), "Cervical, Lumbar, Shoulder (L)");
  assert.deepEqual(imagingMatrixFields("mri", { sent: "2026-12-21", scheduled: "", done: "", received: "", reviewed: "" }), { mriSent: "2026-12-21", mriScheduled: "", mriDone: "", mriReceived: "", mriReviewed: "" });
  const tokens = imagingRequestTokens(entry, "mri", { phone: "1", fax: "2", email: "e", address: "a" }, (v) => v);
  assert.equal(tokens.IMAGING_REGIONS, "Cervical, Lumbar, Shoulder (L)");
  assert.equal(tokens.REFERRAL_SENT_DATE, "12/21/2026");
  assert.equal(tokens.IMAGING_EMAIL, "e");
});

// ---- Switches ----------------------------------------------------------------------

test("off by default: env flag, office switch (owner, default Off), role, Demo-only", async () => {
  assert.equal(mcpReferralWritesEnabled({}), false);
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_REFERRAL_WRITES_ENABLED: "1" }), false, "needs the confirm secret");
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_REFERRAL_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: SECRET }), true);
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: SECRET }), false, "the Phase 2 flag doesn't turn it on");
  assert.equal(normalizeConnectorSwitch({ enabled: true }).allowWrites, false);
  assert.equal(normalizeConnectorSwitch({ enabled: false, allowWrites: true }).allowWrites, false);
  assert.equal(nextConnectorSwitch({ enabled: true }, { allowWrites: true }).allowWrites, true);
  assert.ok(!registeredTools({ writesEnabled: false }).some((t) => REFERRAL_TOOLS.includes(t)));
  assert.ok(!registeredTools({ writesEnabled: true }).some((t) => REFERRAL_TOOLS.includes(t)));
  assert.equal(registeredTools({ writesEnabled: false, referralWrites: true }).filter((t) => REFERRAL_TOOLS.includes(t)).length, 2);

  const w = world();
  const on = await callerOf(w);
  assert.equal(referralGate(on), null);
  assert.equal(referralGate(await callerOf(w, { referralWrites: false }))?.reason, "off");
  w.kv.set("casemate.mcp-connector.v1", { value: { enabled: true }, updatedAt: "k9" });
  const officeOff = await callerOf(w);
  assert.match(referralGate(officeOff)!.message, /G\.O\.A\.T\.\+ Can Save Changes/);
  const r = await run(prepareMriReferralTool, officeOff, REQUEST);
  assert.equal(r.ok, false);
  const viewOnly = { ...on, access: { ...on.access, access: () => "view" as const } };
  assert.equal(referralGate(viewOnly)?.reason, "role");
  const noFiles = { ...on, access: { ...on.access, access: (f: string) => (f === "myFiles" ? ("view" as const) : on.access.access(f as never)) } };
  assert.match(referralGate(noFiles as McpCaller)!.message, /can't add files/);
  const panelHidden = { ...on, access: { ...on.access, sectionHidden: (k: string) => k === "patientFiles" } };
  assert.equal(referralGate(panelHidden)?.reason, "role");
  assert.equal(referralGate({ ...on, demo: false, demoOnly: true })?.reason, "demo");
  assert.deepEqual(w.log, []);
});

test("instructions mention the two-step referral only when it's on", () => {
  assert.doesNotMatch(mcpInstructions(false), /goat_prepare_mri_referral/);
  const t = mcpInstructions(false, true);
  assert.match(t, /goat_prepare_mri_referral/);
  assert.match(t, /only after a clear yes call goat_confirm_mri_referral/);
  assert.doesNotMatch(t, /read-only right now/);
  assert.match(t, /never emails, faxes or texts/);
  assert.doesNotMatch(t, /GOAT(?!\.)/);
});

// ---- Preview -----------------------------------------------------------------------

test("preview saves nothing and shows exactly what will be saved", async () => {
  const w = world();
  const c = await callerOf(w);
  const d = data(await run(prepareMriReferralTool, c, REQUEST));
  assert.deepEqual(w.log, [], "nothing written");
  assert.equal(w.uploads.length, 0);
  assert.equal(d.nothing_saved_yet, true);
  assert.equal(d.preview.patient.name, "Andre Minasian");
  assert.equal(d.preview.body_parts, "Cervical, Lumbar, Shoulder (L)");
  assert.deepEqual(d.preview.body_parts_spoken, ["Cervical", "Lumbar", "Left Shoulder"]);
  assert.equal(d.preview.imaging_center.name, "Insight Imaging");
  assert.equal(d.preview.imaging_center.email, "referrals@insight.example");
  assert.equal(d.preview.sent_date, "12/21/2026");
  assert.deepEqual(d.preview.attorney, { name: "Lantern Law", email: "cases@lantern.example" });
  assert.match(d.preview.referral_pdf.file_name, /Minasian, Andre - .* - MRI\.pdf$/);
  assert.equal(d.preview.auto_note, null);
  assert.ok(typeof d.confirm_token === "string" && d.confirm_token.length > 20);
  assert.match(d.next_step, /Only after a clear yes/);
  assert.match(d.nothing_sent, /did not email, fax or text/);
  assert.equal(w.audit.at(-1)?.target, "G.O.A.T.+: Previewed MRI Referral");
});

test("preview asks instead of guessing: two patients, unknown center, template questions, duplicates", async () => {
  const w = world();
  const c = await callerOf(w);
  const viaQuery = data(await run(prepareMriReferralTool, c, { ...REQUEST, patient: undefined, query: "Andre" }));
  assert.equal(viaQuery.preview.patient.patient_id, "p1");
  const missing = await run(prepareMriReferralTool, c, { ...REQUEST, patient: undefined });
  assert.equal(missing.ok, false);
  const two = data(await run(prepareMriReferralTool, c, { ...REQUEST, patient: "Quill" }));
  assert.equal(two.needs_choice, true);
  // An open case wins over a closed one with the same name.
  const open = data(await run(prepareMriReferralTool, c, { ...REQUEST, patient: "Juno Harbor" }));
  assert.equal(open.preview.patient.patient_id, "p5");
  const center = data(await run(prepareMriReferralTool, c, { ...REQUEST, facility: "Insight" }));
  assert.equal(center.needs_confirmation, true);
  assert.equal(center.imaging_centers_in_contacts.length, 2);
  assert.equal(center.confirm_token, undefined);
  w.kv.set("casemate.document-templates.v1", { value: { header: { active: false, body: "", fontFamily: "", showOfficeLogo: false }, templates: [{ id: "t1", name: "MRI Request", scope: "imagingRequest", body: "<p>{{IMAGING_REGIONS}} [[auth_number]]</p>", fontFamily: "", showOfficeLogo: false, active: true }] }, updatedAt: "k1" });
  const ask = data(await run(prepareMriReferralTool, c, REQUEST));
  assert.equal(ask.needs_answers, true);
  assert.deepEqual(ask.questions.map((q: { id: string }) => q.id), ["auth_number"]);
  const answered = data(await run(prepareMriReferralTool, c, { ...REQUEST, template_answers: { auth_number: "A-12" } }));
  assert.ok(answered.confirm_token);
  assert.equal(answered.preview.referral_pdf.template, "MRI Request");
  w.cases.get("p1")!.row.mri_referrals = [{ id: "mri-old", modalityLabel: "MRI", center: "Insight Imaging", sentDate: "12/21/2026", regions: ["Lumbar", "Cervical", "Shoulder"], lateralityByRegion: { Shoulder: "L" } }];
  const dup = data(await run(prepareMriReferralTool, c, { ...REQUEST, template_answers: { auth_number: "A-12" } }));
  assert.equal(dup.possible_duplicate, true);
  assert.ok(data(await run(prepareMriReferralTool, c, { ...REQUEST, template_answers: { auth_number: "A-12" }, allow_duplicate: true })).confirm_token);
  assert.deepEqual(w.log, []);
});

// ---- Confirm -----------------------------------------------------------------------

test("confirm saves exactly the preview: MRI entry, Case Flow date, PDF in the patient's file, Auto-Note", async () => {
  const w = world();
  w.kv.set("casemate.auto-notes.v1", { value: { events: { mriSent: { on: true, text: "MRI sent to {{DETAILS}} on {{EVENT_DATE}}." } } }, updatedAt: "k0" });
  w.kv.set("casemate.case-note-entries.v1", { value: [{ id: "n-old", patientId: "p2", text: "other note", date: "2026-12-01", author: "Dr. Wren", authorUserId: "", createdAt: "", updatedAt: "", unknownField: 1 }], updatedAt: "k0" });
  const c = await callerOf(w);
  const prev = data(await run(prepareMriReferralTool, c, REQUEST));
  assert.equal(prev.preview.auto_note, "MRI sent to Insight Imaging on 12/21/2026.");
  const done = data(await run(confirmMriReferralTool, c, { confirm_token: prev.confirm_token }));
  assert.equal(done.saved, true);
  // The case: one entry with all three body parts, other matrix values kept.
  const row = w.cases.get("p1")!.row;
  const refs = row.mri_referrals as Record<string, any>[];
  assert.equal(refs.length, 1);
  assert.deepEqual(refs[0].regions, ["Cervical", "Lumbar", "Shoulder"]);
  assert.deepEqual(refs[0].lateralityByRegion, { Shoulder: "L" });
  assert.equal(refs[0].center, "Insight Imaging");
  assert.equal(refs[0].sentDate, "12/21/2026");
  assert.equal(refs[0].modalityLabel, "MRI");
  assert.equal(refs[0].isCt, false);
  assert.deepEqual(Object.keys(refs[0]).sort(), ["center", "doneDate", "findings", "flexExtRegions", "id", "isCt", "lateralityByRegion", "modalityLabel", "regions", "reportReceivedDate", "reportReviewedDate", "scheduledDate", "sentDate"].sort());
  const m = row.matrix as Record<string, string>;
  assert.equal(m.mriSent, "2026-12-21");
  assert.equal(m.notes, "keep me");
  assert.equal(m.xraySent, "2026-11-24");
  assert.equal(row.last_update, "2026-12-15");
  // The PDF: printed from the office template, uploaded as a new file in the patient's folder, listed in the files index.
  assert.equal(w.html.length, 1);
  assert.match(w.html[0], /Cervical, Lumbar, Shoulder \(L\)/);
  assert.match(w.html[0], /Insight Imaging/);
  assert.match(w.html[0], /@page/);
  assert.equal(w.uploads.length, 1);
  assert.match(w.uploads[0].path, /^demo-user-1\/SYSTEM-PATIENT-p1\/\d+-.*MRI\.pdf$/);
  const files = w.kv.get("casemate.files.v1")!.value as { files: Record<string, any>[]; extra: string };
  assert.equal(files.extra, "kept");
  assert.equal(files.files.length, 2);
  assert.equal(files.files[0].keepMe, true);
  assert.equal(files.files[1].folderId, "SYSTEM-PATIENT-p1");
  assert.equal(files.files[1].mimeType, "application/pdf");
  assert.equal(files.files[1].storagePath, w.uploads[0].path);
  // The Auto-Note, same text as the case page writes.
  const notes = w.kv.get("casemate.case-note-entries.v1")!.value as Record<string, any>[];
  assert.equal(notes.length, 2);
  assert.equal(notes[0].unknownField, 1);
  assert.equal(notes[1].text, "MRI sent to Insight Imaging on 12/21/2026.");
  assert.equal(notes[1].date, "2026-12-21");
  assert.equal(notes[1].author, "Auto-Note");
  assert.equal(done.auto_note_added, "MRI sent to Insight Imaging on 12/21/2026.");
  // What the email app needs. NoteGoat sends nothing.
  assert.match(done.referral_pdf.download_url, /^https:\/\/files\.example\/signed\/.*expires=900$/);
  assert.equal(done.referral_pdf.link_expires_in_minutes, 15);
  assert.deepEqual(done.emails, { attorney: { name: "Lantern Law", email: "cases@lantern.example" }, imaging_center: { name: "Insight Imaging", email: "referrals@insight.example", fax: "(555) 200-0002" } });
  assert.match(done.nothing_sent, /did not email/);
  // Activity Log.
  const last = w.audit.at(-1)!;
  assert.equal(last.target, "G.O.A.T.+: Added MRI Referral");
  assert.equal((last.details as Record<string, unknown>).source, "G.O.A.T.+");
  assert.equal((last.details as Record<string, unknown>).recordId, refs[0].id);
  // Confirming again writes nothing new.
  const before = w.log.length;
  const again = data(await run(confirmMriReferralTool, c, { confirm_token: prev.confirm_token }));
  assert.equal(again.already_saved, true);
  assert.equal(w.log.length, before);
  assert.equal(w.audit.at(-1)!.target, "G.O.A.T.+: Added MRI Referral (Already Saved)");
});

test("confirm never overwrites a change made meanwhile, and refuses bad tokens", async () => {
  const w = world();
  const c = await callerOf(w);
  const prev = data(await run(prepareMriReferralTool, c, REQUEST));
  w.conflictsLeft = 1;
  data(await run(confirmMriReferralTool, c, { confirm_token: prev.confirm_token }));
  const row = w.cases.get("p1")!.row;
  assert.equal((row.matrix as Record<string, string>).otherEdit, "yes", "the other edit survived");
  assert.equal((row.mri_referrals as unknown[]).length, 1);

  const w2 = world();
  const c2 = await callerOf(w2);
  const p2 = data(await run(prepareMriReferralTool, c2, REQUEST));
  w2.conflictsLeft = 99;
  const r = await run(confirmMriReferralTool, c2, { confirm_token: p2.confirm_token });
  assert.equal(r.ok, false);
  assert.match((r as { refusal: string }).refusal, /didn't add the MRI entry \(the case is unchanged\)/);
  assert.equal((w2.cases.get("p1")!.row.mri_referrals as unknown[]).length, 0);
  assert.equal(w2.audit.at(-1)!.target, "G.O.A.T.+: Added MRI Referral (Not Saved)");

  const bad = await run(confirmMriReferralTool, c2, { confirm_token: p2.confirm_token.slice(0, -3) + "abc" });
  assert.equal(bad.ok, false);
  const late = await runTool(confirmMriReferralTool as unknown as ToolDef, c2, { confirm_token: p2.confirm_token }, new Date(NOW.getTime() + 16 * 60_000));
  assert.match((late as { refusal: string }).refusal, /expired/);
});

test("a PDF failure saves nothing", async () => {
  const w = world();
  const c = await callerOf(w);
  const prev = data(await run(prepareMriReferralTool, c, REQUEST));
  const broken = { ...c, renderPdf: async () => { throw new Error("chromium down"); } };
  const r = await run(confirmMriReferralTool, broken, { confirm_token: prev.confirm_token });
  assert.equal(r.ok, false);
  assert.match((r as { refusal: string }).refusal, /Nothing was saved/);
  assert.deepEqual(w.log, []);
});

// ---- Settings switch ------------------------------------------------------------------

test("settings: G.O.A.T.+ Can Save Changes shows only where a save exists, owner-only, Off by default", () => {
  const base = { address: "https://demo.example/api/mcp", apps: { state: "ready" as const, apps: [] }, copied: false, onCopy: () => {}, onDisconnect: () => {}, onSave: () => {}, saveError: "", saving: false, owner: true };
  const office = { enabled: true, timezone: "America/Los_Angeles", soapText: false, allowWrites: false };
  assert.doesNotMatch(renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...base, office })), /Can Save Changes/);
  const shown = renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...base, office, saves: true }));
  assert.match(shown, /G\.O\.A\.T\.\+ Can Save Changes/);
  assert.doesNotMatch(shown, /GOAT(?!\.)/);
  const member = renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...base, office, saves: true, owner: false }));
  assert.equal(member.match(/disabled=""/g)?.length, 3);
  assert.doesNotMatch(renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...base, office: { ...office, enabled: false }, saves: true })), /Can Save Changes/);
});

void Promise.all(queue).then(() => {
  if (failures) {
    console.log(failures + " failed");
    process.exit(1);
  }
  console.log("all passed");
});
