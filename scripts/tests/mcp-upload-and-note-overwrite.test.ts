/**
 * GOA-181 regressions (fictional data only; in-memory stand-ins, no network, no database):
 *  1. Patient created with goat_create_patient, file uploaded with goat_upload_patient_file
 *     -> shows in goat_list_files and in the patient page's own Patient Files lookup.
 *  2. goat_add_referral's Auto-Note never drops existing General Notes (array,
 *     JSON-string copy, { entries } wrapper); unknown shapes are never overwritten.
 *  3. goat_add_referral without sent_date / with already_seen: no Sent Date, no Auto-Note.
 * Run: npx tsx scripts/tests/mcp-upload-and-note-overwrite.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import type { McpFileWriter } from "../../src/lib/mcp/file-writer";
import type { PatientRow } from "../../src/lib/cloud-rows";
import type { AuditRowInput, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { confirmCreatePatientTool, createPatientTool } from "../../src/lib/mcp/tools/write-tools";
import { confirmUploadPatientFileTool, uploadPatientFileTool } from "../../src/lib/mcp/tools/files-and-findings-tools";
import { listFilesTool } from "../../src/lib/mcp/tools/office-tools";
import { addReferralTool, confirmAddReferralTool, notesListOf } from "../../src/lib/mcp/tools/referral-write-tools";
import { addGeneralNoteTool, confirmAddGeneralNoteTool } from "../../src/lib/mcp/tools/general-note-tools";
import { caseReadTool } from "../../src/lib/mcp/tools/case-tools";
import type { FileManagerState } from "../../src/lib/file-manager";
import { patientFileRecords as uiPatientFileRecords } from "../../src/lib/goat-files";

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-17T21:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let patients: Array<Record<string, unknown> & { id: string }> = [];
const versions = new Map<string, number>();
let kv: Map<string, { value: unknown; v: number }>;
let uploads: string[] = [];
const auditRows: AuditRowInput[] = [];

function reset() {
  patients = [
    {
      id: "p-albert", full_name: "Zargaryan, Albert", dob: "01/02/1990", sex: null, phone: "", email: null, address: null, attorney: "Lantern Law",
      case_status: "Active", date_of_loss: "05/23/2026", matrix: { initialExam: "2026-05-26" }, alerts: null, is_cash_patient: false, location_id: null,
      related_cases: null, specialist_referrals: [], mri_referrals: [], xray_referrals: [],
    },
  ];
  versions.clear();
  versions.set("p-albert", 1);
  kv = new Map();
  kv.set("casemate.files.v1", { value: { folders: [{ id: "SYSTEM-PATIENT-FOLDERS-ROOT", name: "Patient Folders", parentId: null, isSystemFolder: true }], files: [] }, v: 1 });
  uploads = [];
}
reset();

const contacts = [
  { id: "c1", name: "Lantern Law", category: "Attorney", phone: "1", email: "" },
  { id: "c2", name: "Prevail Pain Management", category: "Specialist", subCategory: "Pain Management", phone: "1", email: "" },
];

const writer = {
  async insertPatient(row: PatientRow) {
    if (patients.some((p) => p.id === row.id)) return { ok: false as const, error: "dup", alreadyThere: true };
    patients.push({ ...(structuredClone(row) as unknown as Record<string, unknown>), id: row.id });
    versions.set(row.id, 1);
    return { ok: true as const };
  },
  async insertAppointment() {
    return { ok: true as const };
  },
} as unknown as McpWriter;

const referrals = {
  async caseForUpdate(_ws: string, pid: string) {
    const p = patients.find((x) => x.id === pid);
    return { ok: true as const, data: p ? { row: structuredClone(p), updatedAt: "v" + versions.get(pid) } : null };
  },
  async updateCaseReferrals(_ws: string, pid: string, expected: string, patch: { column: string; referrals: unknown[]; matrix: Record<string, unknown>; last_update: string }) {
    const i = patients.findIndex((x) => x.id === pid);
    if (i < 0) return { ok: false as const, error: "missing" };
    if ("v" + versions.get(pid) !== expected) return { ok: false as const, error: "changed", conflict: true };
    patients[i] = { ...patients[i], [patch.column]: structuredClone(patch.referrals), matrix: structuredClone(patch.matrix), last_update: patch.last_update };
    versions.set(pid, (versions.get(pid) ?? 1) + 1);
    return { ok: true as const };
  },
  async notesSnapshot() {
    const e = kv.get("casemate.case-note-entries.v1");
    return { ok: true as const, data: e ? { value: structuredClone(e.value), updatedAt: "n" + e.v } : { value: null, updatedAt: null } };
  },
  async notesReplace(_ws: string, value: unknown, expected: string | null) {
    const e = kv.get("casemate.case-note-entries.v1");
    if (expected === null ? Boolean(e) : !e || "n" + e.v !== expected) return { ok: false as const, error: "changed", conflict: true };
    kv.set("casemate.case-note-entries.v1", { value: structuredClone(value), v: (e?.v ?? 0) + 1 });
    return { ok: true as const };
  },
} as unknown as McpReferralWriter;

const files = {
  async kvSnapshot(_ws: string, key: string) {
    const e = kv.get(key);
    return { ok: true as const, data: { value: e ? structuredClone(e.value) : null, updatedAt: e ? "v" + e.v : null } };
  },
  async kvReplace(_ws: string, key: string, value: unknown, expected: string | null) {
    const e = kv.get(key);
    if (expected === null ? Boolean(e) : !e || "v" + e.v !== expected) return { ok: false as const, error: "changed", conflict: true };
    kv.set(key, { value: structuredClone(value), v: (e?.v ?? 0) + 1 });
    return { ok: true as const };
  },
  async uploadPdf(path: string) {
    if (uploads.includes(path)) return { ok: false as const, error: "The resource already exists" };
    uploads.push(path);
    return { ok: true as const };
  },
  async signedUrl(path: string) {
    return "https://files.example.test/" + path;
  },
} as unknown as McpFileWriter;

function backend(): McpBackend {
  const users: Record<string, McpUser> = { "tok-owner": { id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" } };
  const reader = {
    async memberRow() { return { ok: true as const, data: null }; },
    async profile() { return { ok: true as const, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles", allowWrites: true },
        "casemate.contact-directory.v1": contacts,
        "casemate.office-settings.v1": { officeName: "Test Office", doctorName: "Dr. Test" },
        "casemate.auto-notes.v1": { events: { pmSent: { on: true }, mriSent: { on: true } } },
      };
      for (const [k, e] of kv) all[k] = e.value;
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() { return { ok: true as const, data: structuredClone(patients) as unknown as PatientRowLite[] }; },
    async appointments() { return { ok: true as const, data: [] }; },
    async encounters() { return { ok: true as const, data: [] }; },
    async files() { return { ok: true as const, data: [] }; },
    async encounterNotesForPatient() { return { ok: true as const, data: [] }; },
    async encountersForPatient() { return { ok: true as const, data: [] }; },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => writer,
    referralsFor: () => referrals,
    filesFor: () => files,
    auditFor: () => ({ append: async (e: AuditRowInput) => { auditRows.push(e); return true; } }),
  } as unknown as McpBackend;
}

async function caller(): Promise<McpCaller> {
  const r = await resolveSession("tok-owner", backend(), { demoOnly: false, confirmSecret: SECRET, referralWrites: true });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<{ ok: boolean; data?: Loose; refusal?: string }> {
  return (await runTool(tool as ToolDef, c, args, NOW)) as never;
}
function ok(r: { ok: boolean; data?: Loose; refusal?: string }): Loose {
  assert.ok(r.ok, "expected ok, got: " + (r.refusal ?? ""));
  return r.data ?? {};
}
const filesIndex = () => kv.get("casemate.files.v1")!.value as { folders: Loose[]; files: Loose[] };
const notesValue = () => kv.get("casemate.case-note-entries.v1")?.value;

const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n");
const PDF_B64 = Buffer.from(PDF).toString("base64");

async function createPatient(first: string, last: string, doi: string): Promise<string> {
  const c = await caller();
  const p = ok(await run(createPatientTool, c, { first_name: first, last_name: last, date_of_injury: doi }));
  return ok(await run(confirmCreatePatientTool, c, { confirm_token: p.confirm_token })).patient_id as string;
}

// ---- Bug 1 ----------------------------------------------------------------------

test("create patient + upload: file shows in goat_list_files and the patient page's Patient Files lookup", async () => {
  reset();
  const c = await caller();
  const pid = await createPatient("Madlen", "Yakhszyan", "06/05/2026");
  assert.match(pid, /^PT-/);

  const up = ok(await run(uploadPatientFileTool, c, { patient: pid, file_base64: PDF_B64, label: "MRI REPORT" }));
  const conf = ok(await run(confirmUploadPatientFileTool, c, { confirm_token: up.confirm_token, file_base64: PDF_B64 }));
  assert.equal(conf.saved, true);
  assert.equal(uploads.length, 1);

  const listed = ok(await run(listFilesTool, c, { patient: pid }));
  assert.equal(listed.count, 1, "goat_list_files shows the uploaded file");
  assert.match(listed.files[0].name, /MRI REPORT/);

  const idx = filesIndex();
  const folder = idx.folders.find((f) => f.patientId === pid && f.isSystemFolder);
  assert.ok(folder, "patient folder record created");
  assert.equal(folder!.id, "SYSTEM-PATIENT-" + pid);
  assert.equal(folder!.parentId, "SYSTEM-PATIENT-FOLDERS-ROOT");
  assert.equal(folder!.name, "060526YAMA Yakhszyan, Madlen");
  assert.equal(idx.files[0].folderId, folder!.id);

  const ui = uiPatientFileRecords(idx as unknown as FileManagerState, pid);
  assert.equal(ui.length, 1, "patient page lists the file");
  assert.equal(ui[0].file.name, listed.files[0].name);
});

test("already-uploaded file with no folder record (before this fix) lists in goat_list_files", async () => {
  reset();
  const pid = await createPatient("Emmanoel", "Dermkrdichyan", "06/26/2026");
  const idx = filesIndex();
  kv.set("casemate.files.v1", {
    value: { folders: idx.folders, files: [{ id: "FILE-old", folderId: "SYSTEM-PATIENT-" + pid, name: "062626DEEM Dermkrdichyan, Emmanoel - MRI REPORT.pdf", storagePath: "x/y", mimeType: "application/pdf", sizeBytes: 10, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }] },
    v: 2,
  });
  const listed = ok(await run(listFilesTool, await caller(), { patient: pid }));
  assert.equal(listed.count, 1, "file whose folder record is missing is listed");
});

test("canonical folder id owned by another patient is not borrowed", async () => {
  reset();
  const idx = filesIndex();
  kv.set("casemate.files.v1", {
    value: {
      folders: [...idx.folders, { id: "SYSTEM-PATIENT-p-albert", name: "Other", patientId: "someone-else", isSystemFolder: true }],
      files: [{ id: "FILE-x", folderId: "SYSTEM-PATIENT-p-albert", name: "other.pdf", mimeType: "application/pdf", sizeBytes: 1, createdAt: "", updatedAt: "" }],
    },
    v: 2,
  });
  const listed = ok(await run(listFilesTool, await caller(), { patient: "p-albert" }));
  assert.equal(listed.count, 0);
});

// ---- Bug 2 ----------------------------------------------------------------------

const ALBERT = "Anya - ext 150 / June10-13 OOT";
const entry = (id: string, text: string, patientId = "p-albert") => ({ id, patientId, text, date: "2026-06-01", author: "Dr. Mike", authorUserId: "", createdAt: "2026-06-01T10:00:00Z", updatedAt: "2026-06-01T10:00:00Z" });

async function addPrevail(extra: Record<string, unknown> = {}) {
  const c = await caller();
  const p = ok(await run(addReferralTool, c, { patient: "p-albert", type: "specialist", contact: "Prevail Pain Management", sent_date: "12/04/2026", ...extra }));
  return { p, r: ok(await run(confirmAddReferralTool, c, { confirm_token: p.confirm_token })) };
}

test("add referral Auto-Note keeps existing structured General Notes (array)", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: [entry("n1", ALBERT), entry("n2", "Other patient note", "p-other")], v: 1 });
  const { r } = await addPrevail();
  assert.match(String(r.auto_note_added), /PM referral sent to Prevail Pain Management on 12\/04\/2026/);
  const list = notesValue() as Loose[];
  assert.equal(list.length, 3);
  assert.equal(list[0].text, ALBERT);
  assert.equal(list[1].text, "Other patient note");
});

test("add referral Auto-Note keeps notes stored as a JSON-string copy of the list", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: JSON.stringify([entry("n1", ALBERT)]), v: 1 });
  await addPrevail();
  const list = notesValue() as Loose[];
  assert.ok(Array.isArray(list));
  assert.equal(list.length, 2);
  assert.equal(list[0].text, ALBERT);
});

test("add referral Auto-Note keeps notes stored in an { entries } wrapper", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: { version: 2, entries: [entry("n1", ALBERT)] }, v: 1 });
  await addPrevail();
  const v = notesValue() as Loose;
  assert.equal(v.version, 2);
  assert.equal(v.entries.length, 2);
  assert.equal(v.entries[0].text, ALBERT);
});

test("add referral never overwrites a Notes list shape it can't read", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: { "p-albert": ALBERT }, v: 1 });
  const { r } = await addPrevail();
  assert.deepEqual(notesValue(), { "p-albert": ALBERT }, "unrecognised Notes value untouched");
  assert.equal(r.saved, true, "referral itself still saved");
});

test("goat_add_general_note appends to a wrapper shape and keeps existing notes", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: { entries: [entry("n1", ALBERT)] }, v: 1 });
  const c = await caller();
  const p = ok(await run(addGeneralNoteTool, c, { patient: "p-albert", text: "Called attorney" }));
  ok(await run(confirmAddGeneralNoteTool, c, { confirm_token: p.confirm_token }));
  const v = notesValue() as Loose;
  assert.equal(v.entries.length, 2);
  assert.equal(v.entries[0].text, ALBERT);
  assert.equal(v.entries[1].text, "Called attorney");
});

test("legacy free-form Earlier Notes (matrix.notes) are untouched by add referral", async () => {
  reset();
  patients[0].matrix = { ...(patients[0].matrix as object), notes: ALBERT };
  await addPrevail();
  assert.equal((patients[0].matrix as Loose).notes, ALBERT);
});


test("Earlier Notes (legacy free-form text) still read back after a referral Auto-Note is added", async () => {
  reset();
  patients[0].matrix = { ...(patients[0].matrix as object), notes: ALBERT };
  const c = await caller();
  const before = ok(await run(caseReadTool, c, { patient: "p-albert" }));
  assert.ok(before.general_notes.newest_first.some((n: Loose) => n.text === ALBERT), "visible before");
  await addPrevail();
  const after = ok(await run(caseReadTool, c, { patient: "p-albert" }));
  const texts = after.general_notes.newest_first.map((n: Loose) => n.text);
  assert.ok(texts.some((t: string) => t === ALBERT), "Earlier Notes still listed after the Auto-Note: " + JSON.stringify(texts));
  assert.ok(texts.some((t: string) => /PM referral sent to Prevail Pain Management/.test(t)));
});

test("Earlier Notes saved in casemate.case-notes.v1 still read back after a referral Auto-Note", async () => {
  reset();
  kv.set("casemate.case-notes.v1", { value: { "p-albert": ALBERT }, v: 1 });
  const c = await caller();
  await addPrevail();
  const after = ok(await run(caseReadTool, c, { patient: "p-albert" }));
  assert.ok(after.general_notes.newest_first.some((n: Loose) => n.text === ALBERT));
});

test("Earlier Notes copies of dated entries are hidden; genuine Earlier Notes stay", async () => {
  reset();
  const dated = {
    id: "cn-riley-1",
    patientId: "p-albert",
    text: "Spoke with the law office.",
    date: "2026-12-29",
    author: "Dr. Avery Chen",
    authorUserId: OWNER,
    createdAt: "2026-12-29T18:00:00.000Z",
    updatedAt: "2026-12-29T18:00:00.000Z",
  };
  const copy = "12/29/26 - Spoke with the law office. -Dr. Avery Chen";
  const genuine = "Prefers morning visits.";
  patients[0].matrix = { ...(patients[0].matrix as object), notes: `${copy}\n${copy}\n${genuine}` };
  kv.set("casemate.case-note-entries.v1", { value: [dated], v: 1 });
  const c = await caller();
  const after = ok(await run(caseReadTool, c, { patient: "p-albert" }));
  const earlier = after.general_notes.newest_first.find((n: Loose) => n.earlier_notes);
  assert.equal(earlier?.text, genuine);
  assert.ok(after.general_notes.newest_first.some((n: Loose) => n.text === dated.text));
  assert.equal(after.general_notes.newest_first.filter((n: Loose) => String(n.text).includes(copy)).length, 0);
});

test("Earlier Notes copies stay hidden after a dated note is edited", async () => {
  reset();
  const stale = "12/29/26 - Spoke with the law office. -Dr. Avery Chen";
  const genuine = "Prefers morning visits.";
  patients[0].matrix = { ...(patients[0].matrix as object), notes: `${stale}\n${genuine}` };
  kv.set("casemate.case-note-entries.v1", {
    value: [{
      id: "cn-riley-1",
      patientId: "p-albert",
      text: "Spoke with the law office and the lien holder.",
      date: "2026-12-29",
      author: "Dr. Avery Chen",
      authorUserId: OWNER,
      createdAt: "2026-12-29T18:00:00.000Z",
      updatedAt: "2026-12-29T19:00:00.000Z",
      priorCopies: [stale],
    }],
    v: 1,
  });
  const c = await caller();
  const after = ok(await run(caseReadTool, c, { patient: "p-albert" }));
  const earlier = after.general_notes.newest_first.find((n: Loose) => n.earlier_notes);
  assert.equal(earlier?.text, genuine);
});

// ---- Optional Sent Date ---------------------------------------------------------

test("add referral without sent_date: saved with blank Sent Date, no Auto-Note, notes kept", async () => {
  reset();
  kv.set("casemate.case-note-entries.v1", { value: [entry("n1", ALBERT)], v: 1 });
  const c = await caller();
  const p = ok(await run(addReferralTool, c, { patient: "p-albert", type: "specialist", contact: "Prevail Pain Management" }));
  assert.equal(p.preview.sent_date, "");
  assert.equal(p.auto_note, null);
  const r = ok(await run(confirmAddReferralTool, c, { confirm_token: p.confirm_token }));
  assert.equal(r.auto_note_added, null);
  const refs = patients[0].specialist_referrals as Loose[];
  assert.equal(refs.length, 1);
  assert.equal(refs[0].sentDate, "");
  assert.equal((notesValue() as Loose[]).length, 1);
  assert.equal((notesValue() as Loose[])[0].text, ALBERT);
});

test("add referral with already_seen: no Sent Date, no Auto-Note; refuses already_seen + sent_date", async () => {
  reset();
  const c = await caller();
  const p = ok(await run(addReferralTool, c, { patient: "p-albert", type: "specialist", contact: "Prevail Pain Management", already_seen: true }));
  ok(await run(confirmAddReferralTool, c, { confirm_token: p.confirm_token }));
  assert.equal((patients[0].specialist_referrals as Loose[])[0].sentDate, "");
  assert.equal(notesValue(), undefined);
  const bad = await run(addReferralTool, c, { patient: "p-albert", type: "specialist", contact: "Prevail Pain Management", already_seen: true, sent_date: "12/04/2026" });
  assert.equal(bad.ok, false);
});

test("notesListOf recognises the stored shapes", () => {
  assert.deepEqual(notesListOf(null)!.list, []);
  assert.deepEqual(notesListOf([1])!.list, [1]);
  assert.deepEqual(notesListOf("[1]")!.list, [1]);
  assert.deepEqual(notesListOf({ entries: [2] })!.wrap([3]), { entries: [3] });
  assert.equal(notesListOf({ a: "b" }), null);
  assert.equal(notesListOf("plain text"), null);
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("ok   " + name);
    } catch (e) {
      fail += 1;
      console.log("FAIL " + name + "\n     " + (e instanceof Error ? e.stack : String(e)));
    }
  }
  console.log("\n" + pass + "/" + tests.length + " passed");
  if (fail) process.exit(1);
})();
