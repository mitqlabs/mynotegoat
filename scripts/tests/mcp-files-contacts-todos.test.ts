/**
 * G.O.A.T.+ T.I.T.S.: goat_read_file (read-only), goat_add_contact /
 * goat_confirm_add_contact, goat_add_todo / goat_confirm_add_todo and
 * goat_update_todo / goat_confirm_update_todo.
 * Fictional data only, in-memory stand-ins (no network, no database).
 * Run: npx tsx scripts/tests/mcp-files-contacts-todos.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AuditRowInput, FileRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpFileWriter } from "../../src/lib/mcp/file-writer";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { listFilesTool } from "../../src/lib/mcp/tools/office-tools";
import { readFileTool } from "../../src/lib/mcp/tools/read-file-tool";
import { addContactTool, confirmAddContactTool } from "../../src/lib/mcp/tools/contact-write-tools";
import { addTodoTool, confirmAddTodoTool, confirmUpdateTodoTool, updateTodoTool } from "../../src/lib/mcp/tools/todo-write-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF_VIEW = "33333333-3333-4333-8333-333333333333";
const NO_FILES = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-17T21:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

function pdf(lines: string[]): string {
  const content = lines.map((l, i) => "BT /F1 12 Tf 50 " + (740 - i * 20) + " Td (" + l + ") Tj ET").join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  const x = out.length;
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") + "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + x + "\n%%EOF\n";
  return out;
}
const TEXT_PDF = new TextEncoder().encode(pdf(["MRI CERVICAL SPINE", "C5-C6 disc herniation 3 mm", "Mild canal stenosis"]));
const SCAN_PDF = new TextEncoder().encode(pdf([]));

type Row = Record<string, unknown> & { id: string };
let patients: Row[];
let kvStore: Map<string, { value: unknown; v: number }>;
let storage: Map<string, Uint8Array>;
let sqlFiles: FileRowLite[];
let kvWrites: string[];
let forceKvConflictCount: number;
let allowWritesSwitch: boolean;

const P1 = OWNER + "/f-p1/";

function reset() {
  patients = [
    { id: "p1", full_name: "Boyadzhyan, Grigor", dob: "03/14/1984", sex: "Male", phone: "555-0199", attorney: "Lantern Law", case_status: "Active", date_of_loss: "09/09/2026", matrix: {}, location_id: null },
    { id: "p2", full_name: "Other, Person", dob: "01/01/1990", sex: "Female", phone: "", attorney: "", case_status: "Active", date_of_loss: "10/01/2026", matrix: {}, location_id: null },
  ];
  kvStore = new Map();
  kvStore.set("casemate.files.v1", {
    value: {
      folders: [
        { id: "f-p1", name: "Boyadzhyan, Grigor", patientId: "p1", isSystemFolder: true },
        { id: "f-p1-mri", name: "MRI", parentId: "f-p1" },
        { id: "f-p2", name: "Other, Person", patientId: "p2", isSystemFolder: true },
      ],
      files: [
        { id: "file-mri", folderId: "f-p1-mri", name: "090926BG - MRI REPORT.pdf", storagePath: P1 + "1-mri.pdf", mimeType: "application/pdf", sizeBytes: TEXT_PDF.byteLength, createdAt: "2026-12-01T10:00:00Z" },
        { id: "file-scan", folderId: "f-p1", name: "INTAKE SCAN.pdf", storagePath: P1 + "2-scan.pdf", mimeType: "application/pdf", sizeBytes: SCAN_PDF.byteLength, createdAt: "2026-11-01T10:00:00Z" },
        { id: "file-txt", folderId: "f-p1", name: "notes.txt", storagePath: P1 + "3-notes.txt", mimeType: "text/plain", sizeBytes: 30, createdAt: "2026-10-01T10:00:00Z" },
        { id: "file-img", folderId: "f-p1", name: "photo.jpg", storagePath: P1 + "4-photo.jpg", mimeType: "image/jpeg", sizeBytes: 30, createdAt: "2026-09-01T10:00:00Z" },
        { id: "file-p2", folderId: "f-p2", name: "MRI REPORT.pdf", storagePath: OWNER + "/f-p2/5-mri.pdf", mimeType: "application/pdf", sizeBytes: 30, createdAt: "2026-09-01T10:00:00Z" },
      ],
    },
    v: 1,
  });
  kvStore.set("casemate.contact-directory.v1", {
    value: [
      { id: "c1", name: "Lantern Law", category: "Attorney", phone: "818-555-0100", fax: "818-555-0101", email: "intake@lantern.example", address: "1 Main St", customField: "kept" },
      { id: "c2", name: "Dr. Armen Haroutunian", category: "Specialist", subCategory: "Pain Management", phone: "818-555-0200", fax: "", email: "", address: "" },
    ],
    v: 1,
  });
  kvStore.set("casemate.tasks.v1", {
    value: [
      { id: "TASK-1", title: "Call attorney about lien", priority: "High", done: false, dueDate: "2026-12-18", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z", patientId: "p1", patientName: "Boyadzhyan, Grigor" },
      { id: "TASK-2", title: "Order supplies", priority: "Medium", done: true, dueDate: "", createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z", extra: "kept" },
    ],
    v: 1,
  });
  storage = new Map();
  storage.set(P1 + "1-mri.pdf", TEXT_PDF);
  storage.set(P1 + "2-scan.pdf", SCAN_PDF);
  storage.set(P1 + "3-notes.txt", new TextEncoder().encode("Patient called about scheduling.\nWants Friday."));
  storage.set(P1 + "4-photo.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  storage.set(OWNER + "/f-p2/5-mri.pdf", TEXT_PDF);
  sqlFiles = [];
  kvWrites = [];
  forceKvConflictCount = 0;
  allowWritesSwitch = true;
}
reset();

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
    kvWrites.push(key);
    return { ok: true };
  },
  async uploadPdf() {
    return { ok: false, error: "not used" };
  },
  async signedUrl(path) {
    return "https://files.example.test/" + path + "?sig=short";
  },
};

function backend(): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "owner@example.test", email_confirmed_at: "2026-01-01" },
    "tok-staff-view": { id: STAFF_VIEW, email: "staff@example.test", email_confirmed_at: "2026-01-01" },
    "tok-no-files": { id: NO_FILES, email: "nofiles@example.test", email_confirmed_at: "2026-01-01" },
  };
  const reader = {
    async memberRow(uid: string) {
      if (uid === STAFF_VIEW) return { ok: true as const, data: { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", pages: { patients: "view", myFiles: "view", contacts: "view" } } } };
      if (uid === NO_FILES) return { ok: true as const, data: { workspace_owner_id: OWNER, label: "No Files", permissions: { roleTier: "staff", pages: { patients: "view", myFiles: "none" } } } };
      return { ok: true as const, data: null };
    },
    async profile() {
      return { ok: true as const, data: { approval_status: "approved", is_admin: false } };
    },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.role-settings.v1": { rolePages: { staff: { patients: "view", myFiles: "view", contacts: "view" } }, "__x": 0 },
        "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles", allowWrites: allowWritesSwitch },
      };
      for (const [k, e] of kvStore) all[k] = e.value;
      if (kvStore.get("__roles")) all["casemate.role-settings.v1"] = kvStore.get("__roles")!.value;
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: structuredClone(patients) as unknown as PatientRowLite[] };
    },
    async files() {
      return { ok: true as const, data: structuredClone(sqlFiles) };
    },
    async downloadFile(path: string) {
      const b = storage.get(path);
      return { ok: true as const, data: b ? new Uint8Array(b) : null };
    },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => ({ insertPatient: async () => ({ ok: false as const, error: "no" }), insertAppointment: async () => ({ ok: false as const, error: "no" }) }),
    referralsFor: () => ({}) as never,
    filesFor: () => filesWriter,
    auditFor: () => ({
      append: async (_e: AuditRowInput) => true,
    }),
  } as McpBackend;
}

async function caller(token = "tok-owner", opts: { demoOnly?: boolean; referralWrites?: boolean } = {}): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), { demoOnly: opts.demoOnly ?? false, confirmSecret: SECRET, referralWrites: opts.referralWrites ?? true });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test assertions inspect JSON payloads
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown, at = NOW): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, at)) as never;
}

const contactsNow = () => kvStore.get("casemate.contact-directory.v1")!.value as Loose[];
const tasksNow = () => kvStore.get("casemate.tasks.v1")!.value as Loose[];

// ============================================================================
// Registry
// ============================================================================

test("registry: goat_read_file always on; contact + to-do writes only with the main G.O.A.T.+ save switch", () => {
  const readOnly = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(readOnly.includes("goat_read_file"));
  for (const n of ["goat_add_contact", "goat_confirm_add_contact", "goat_add_todo", "goat_confirm_add_todo", "goat_update_todo", "goat_confirm_update_todo"]) assert.ok(!readOnly.includes(n), n);
  const tits = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  for (const n of ["goat_read_file", "goat_add_contact", "goat_confirm_add_contact", "goat_add_todo", "goat_confirm_add_todo", "goat_update_todo", "goat_confirm_update_todo", "goat_create_patient"]) assert.ok(tits.includes(n), n);
  const legacyOnly = registeredTools({ writesEnabled: true, referralWrites: false }).map((t) => t.name);
  assert.ok(!legacyOnly.includes("goat_add_contact"), "not behind the legacy writes switch");
});

// ============================================================================
// Read file
// ============================================================================

test("read file: PDF text layer extracted with metadata", async () => {
  reset();
  const r = await run(readFileTool, await caller(), { patient: "p1", file: "MRI REPORT" });
  assert.ok(r.ok, r.refusal);
  const d = r.data!;
  assert.equal(d.file_id, "file-mri");
  assert.equal(d.category, "MRI");
  assert.equal(d.mime_type, "application/pdf");
  assert.equal(d.page_count, 1);
  assert.equal(d.truncated, false);
  assert.equal(d.image_only, false);
  assert.match(d.text, /C5-C6 disc herniation 3 mm/);
  assert.equal(kvWrites.length, 0, "read-only");
});

test("read file: by file_id, plain text file, truncation", async () => {
  reset();
  const c = await caller();
  const byId = await run(readFileTool, c, { patient: "Boyadzhyan", file_id: "file-txt" });
  assert.ok(byId.ok, byId.refusal);
  assert.match(byId.data!.text, /Wants Friday/);
  assert.equal(byId.data!.page_count, 1);
  const cut = await run(readFileTool, c, { patient: "p1", file: "file-mri", max_chars: 500 });
  assert.equal(cut.data!.truncated, false);
  const cut2 = await run(readFileTool, c, { patient: "p1", file: "file-txt", max_chars: 500 });
  assert.ok(cut2.ok);
});

test("read file: scanned PDF and image return image_only with a short-lived link", async () => {
  reset();
  const c = await caller();
  const scan = await run(readFileTool, c, { patient: "p1", file: "INTAKE SCAN" });
  assert.ok(scan.ok, scan.refusal);
  assert.equal(scan.data!.image_only, true);
  assert.equal(scan.data!.text, "");
  assert.match(scan.data!.download_url, /^https:\/\/files\.example\.test\//);
  const img = await run(readFileTool, c, { patient: "p1", file: "photo" });
  assert.equal(img.data!.image_only, true);
});

test("read file: sidecar text (OCR) is used when present", async () => {
  reset();
  storage.set(OWNER + "/.goat-text/f-p1/2-scan.pdf.json", new TextEncoder().encode(JSON.stringify({ v: 1, path: P1 + "2-scan.pdf", method: "ocr", pages: ["Scanned intake: neck pain after accident"] })));
  const r = await run(readFileTool, await caller(), { patient: "p1", file: "file-scan" });
  assert.equal(r.data!.image_only, false);
  assert.match(r.data!.text, /neck pain/);
});

test("read file: not found lists the patient's files; other patients' files are not reachable", async () => {
  reset();
  const c = await caller();
  const nf = await run(readFileTool, c, { patient: "p1", file: "does not exist" });
  assert.ok(nf.ok);
  assert.equal(nf.data!.found, false);
  assert.equal(nf.data!.files.length, 4);
  const other = await run(readFileTool, c, { patient: "p1", file_id: "file-p2" });
  assert.equal(other.data!.found, false);
  const missingPatient = await run(readFileTool, c, { patient: "Nobody Here", file: "MRI" });
  assert.equal(missingPatient.ok, false);
});

test("read file: SQL patient_files rows are readable too", async () => {
  reset();
  sqlFiles = [{ id: "sql-1", folder_id: "f-p1", name: "SQL X-RAY.txt", mime_type: "text/plain", size_bytes: 10, deleted: false, created_at_record: "2026-12-05", storage_path: P1 + "3-notes.txt" }];
  const r = await run(readFileTool, await caller(), { patient: "p1", file: "SQL X-RAY" });
  assert.ok(r.ok, r.refusal);
  assert.equal(r.data!.file_id, "sql-1");
  assert.match(r.data!.text, /scheduling/);
});

test("read file: same authorization as goat_list_files", async () => {
  reset();
  kvStore.set("__roles", { value: { rolePages: { staff: { patients: "view", myFiles: "none", contacts: "view" } } }, v: 1 });
  const noFiles = await run(readFileTool, await caller("tok-no-files"), { patient: "p1", file: "MRI" });
  const listed = await run(listFilesTool, await caller("tok-no-files"), { patient: "p1" });
  assert.equal(listed.ok, false, "goat_list_files refuses the same person");
  assert.equal(noFiles.ok, false);
  assert.equal(noFiles.reason, "area");
});

// ============================================================================
// Contacts
// ============================================================================

test("add contact: preview saves nothing, formats phone like the Contacts page, maps specialty", async () => {
  reset();
  const r = await run(addContactTool, await caller(), { name: "Glendale Imaging", phone: "(818) 555-0300", category: "MRI", fax: "8185550301", email: "info@gi.example", address: "5 Oak Ave" });
  assert.ok(r.ok, r.refusal);
  const p = r.data!.preview;
  assert.equal(p.phone, "818-555-0300");
  assert.equal(p.fax, "818-555-0301");
  assert.equal(p.category, "Imaging Center");
  assert.ok(r.data!.confirm_token);
  assert.equal(contactsNow().length, 2);
});

test("add contact: Pain Management filed under Specialist; confirm saves UI-shaped record and is idempotent", async () => {
  reset();
  const c = await caller();
  const prev = await run(addContactTool, c, { name: "Dr. Sample Pain", phone: "8185550400", category: "Pain Management" });
  assert.ok(prev.ok, prev.refusal);
  assert.equal(prev.data!.preview.category, "Specialist");
  assert.equal(prev.data!.preview.specialty, "Pain Management");
  const token = prev.data!.confirm_token;
  const saved = await run(confirmAddContactTool, c, { confirm_token: token });
  assert.ok(saved.ok, saved.refusal);
  assert.equal(saved.data!.saved, true);
  const list = contactsNow();
  assert.equal(list.length, 3);
  const added = list[2];
  assert.match(added.id, /^CT-\d+-\d+$/);
  assert.equal(added.phone, "818-555-0400");
  assert.equal(added.subCategory, "Pain Management");
  assert.equal(added.fax, "");
  assert.equal(list[0].customField, "kept", "unknown fields on other contacts kept");
  const again = await run(confirmAddContactTool, c, { confirm_token: token });
  assert.ok(again.ok, again.refusal);
  assert.equal(again.data!.already_saved, true);
  assert.equal(contactsNow().length, 3);
});

test("add contact: same name in same category refused like the page; same phone flagged", async () => {
  reset();
  const c = await caller();
  const same = await run(addContactTool, c, { name: "lantern law", phone: "8185559999", category: "Attorney" });
  assert.equal(same.data!.already_exists, true);
  assert.equal(same.data!.confirm_token, undefined);
  const phone = await run(addContactTool, c, { name: "Lantern Law Group", phone: "818-555-0100", category: "Attorney" });
  assert.equal(phone.data!.possible_duplicate, true);
  const ok = await run(addContactTool, c, { name: "Lantern Law Group", phone: "818-555-0100", category: "Attorney", allow_duplicate: true });
  assert.ok(ok.data!.confirm_token);
  assert.equal(contactsNow().length, 2);
});

test("add contact: validation (phone required, bad email), tampered token, CAS retry", async () => {
  reset();
  const c = await caller();
  const noPhone = await run(addContactTool, c, { name: "No Phone", phone: "" });
  assert.equal(noPhone.ok, false);
  const badEmail = await run(addContactTool, c, { name: "Bad Email", phone: "8185550500", email: "not-an-email" });
  assert.equal(badEmail.ok, false);
  const tampered = await run(confirmAddContactTool, c, { confirm_token: "abc.def" });
  assert.equal(tampered.ok, false);
  const prev = await run(addContactTool, c, { name: "Retry Contact", phone: "8185550600" });
  forceKvConflictCount = 1;
  const saved = await run(confirmAddContactTool, c, { confirm_token: prev.data!.confirm_token });
  assert.ok(saved.ok, saved.refusal);
  assert.equal(contactsNow().length, 3);
  const wrongTool = await run(confirmAddTodoTool, c, { confirm_token: prev.data!.confirm_token });
  assert.equal(wrongTool.ok, false);
});

test("add contact: gates (main switch off, office write switch off)", async () => {
  reset();
  const off = await run(addContactTool, await caller("tok-owner", { referralWrites: false }), { name: "X Y", phone: "8185550700" });
  assert.equal(off.ok, false);
  allowWritesSwitch = false;
  const officeOff = await run(addContactTool, await caller(), { name: "X Y", phone: "8185550700" });
  assert.equal(officeOff.ok, false);
  assert.equal(contactsNow().length, 2);
});

// ============================================================================
// To-Dos
// ============================================================================

test("add to-do: preview saves nothing; confirm adds UI-shaped row, idempotent", async () => {
  reset();
  const c = await caller();
  const prev = await run(addTodoTool, c, { title: "Request MRI report", due_date: "12/21/2026", priority: "urgent", patient: "p1", assignee: "Front Desk" });
  assert.ok(prev.ok, prev.refusal);
  assert.equal(prev.data!.preview.due, "12/21/2026");
  assert.equal(prev.data!.preview.priority, "Urgent");
  assert.equal(tasksNow().length, 2);
  const token = prev.data!.confirm_token;
  const saved = await run(confirmAddTodoTool, c, { confirm_token: token });
  assert.ok(saved.ok, saved.refusal);
  const list = tasksNow();
  assert.equal(list.length, 3);
  const t = list.find((x) => x.title === "Request MRI report")!;
  assert.match(t.id, /^TASK-\d+-\d+$/);
  assert.equal(t.dueDate, "2026-12-21");
  assert.equal(t.done, false);
  assert.equal(t.patientId, "p1");
  assert.equal(t.assignee, "Front Desk");
  assert.equal(t.createdAt, NOW.toISOString());
  const again = await run(confirmAddTodoTool, c, { confirm_token: token });
  assert.equal(again.data!.already_saved, true);
  assert.equal(tasksNow().length, 3);
});

test("add to-do: duplicate open text flagged; bad priority / date refused", async () => {
  reset();
  const c = await caller();
  const dup = await run(addTodoTool, c, { title: "call attorney about lien", patient: "p1" });
  assert.equal(dup.data!.possible_duplicate, true);
  const badP = await run(addTodoTool, c, { title: "Something", priority: "ASAP" });
  assert.equal(badP.ok, false);
  const badD = await run(addTodoTool, c, { title: "Something", due_date: "02/30/2026" });
  assert.equal(badD.ok, false);
  const empty = await run(addTodoTool, c, { title: "  " });
  assert.equal(empty.ok, false);
});

test("update to-do: mark done by text, confirm, idempotent; reopen", async () => {
  reset();
  const c = await caller();
  const prev = await run(updateTodoTool, c, { todo: "call attorney", mark_done: true });
  assert.ok(prev.ok, prev.refusal);
  assert.deepEqual(prev.data!.changes, ["mark done"]);
  assert.equal(tasksNow()[0].done, false);
  const token = prev.data!.confirm_token;
  const saved = await run(confirmUpdateTodoTool, c, { confirm_token: token });
  assert.ok(saved.ok, saved.refusal);
  assert.equal(tasksNow().find((t) => t.id === "TASK-1")!.done, true);
  assert.equal(tasksNow().find((t) => t.id === "TASK-1")!.updatedAt, NOW.toISOString());
  const again = await run(confirmUpdateTodoTool, c, { confirm_token: token });
  assert.equal(again.data!.already_saved, true);
  const re = await run(updateTodoTool, c, { todo_id: "TASK-2", mark_done: false, due_date: "12/30/2026" }, new Date(NOW.getTime() + 60000));
  assert.ok(re.ok, re.refusal);
  const reSaved = await run(confirmUpdateTodoTool, c, { confirm_token: re.data!.confirm_token }, new Date(NOW.getTime() + 60000));
  assert.ok(reSaved.ok, reSaved.refusal);
  const t2 = tasksNow().find((t) => t.id === "TASK-2")!;
  assert.equal(t2.done, false);
  assert.equal(t2.dueDate, "2026-12-30");
  assert.equal(t2.extra, "kept");
});

test("update to-do: refuses if changed after preview; no-change and not found", async () => {
  reset();
  const c = await caller();
  const prev = await run(updateTodoTool, c, { todo_id: "TASK-1", new_title: "Call attorney today" });
  const list = tasksNow();
  list[0] = { ...list[0], title: "Someone else edited", updatedAt: "2026-12-17T22:00:00.000Z" };
  const saved = await run(confirmUpdateTodoTool, c, { confirm_token: prev.data!.confirm_token });
  assert.equal(saved.ok, false);
  assert.equal(tasksNow()[0].title, "Someone else edited");
  const nc = await run(updateTodoTool, c, { todo_id: "TASK-2", mark_done: true });
  assert.equal(nc.data!.no_change, true);
  const nf = await run(updateTodoTool, c, { todo: "zzz nothing", mark_done: true });
  assert.equal(nf.ok, false);
  const nothing = await run(updateTodoTool, c, { todo_id: "TASK-1" });
  assert.equal(nothing.ok, false);
});

test("to-do writes: CAS conflict retried; gates", async () => {
  reset();
  const c = await caller();
  const prev = await run(addTodoTool, c, { title: "Retry me" });
  forceKvConflictCount = 1;
  const saved = await run(confirmAddTodoTool, c, { confirm_token: prev.data!.confirm_token });
  assert.ok(saved.ok, saved.refusal);
  assert.equal(tasksNow().length, 3);
  allowWritesSwitch = false;
  const off = await run(updateTodoTool, await caller(), { todo_id: "TASK-1", mark_done: true });
  assert.equal(off.ok, false);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("ok   " + name);
    } catch (e) {
      console.log("FAIL " + name);
      console.log(e);
      process.exitCode = 1;
    }
  }
  console.log(pass + "/" + tests.length + " passed");
})();
