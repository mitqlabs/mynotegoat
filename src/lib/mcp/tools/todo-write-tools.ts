/**
 * G.O.A.T.+ T.I.T.S. To-Do writes: add, edit, complete or reopen office To-Dos
 * without opening the browser.
 *
 *   goat_add_todo             Step 1 of 2: preview a new To-Do. Saves NOTHING.
 *   goat_confirm_add_todo     Step 2 of 2: adds exactly the previewed To-Do.
 *   goat_update_todo          Step 1 of 2: preview editing / completing /
 *                             reopening one To-Do. Saves NOTHING.
 *   goat_confirm_update_todo  Step 2 of 2: saves exactly the previewed change.
 *
 * The saved record is the same shape the To-Do list makes (useTasks addTask /
 * updateTask in src/hooks/use-tasks.ts): { id "TASK-<ms>-<rand>", title,
 * priority Low|Medium|High|Urgent, done, dueDate YYYY-MM-DD, createdAt,
 * updatedAt, patientId?, patientName?, assignee? }, in the office's list in
 * workspace_kv (casemate.tasks.v1). Like the UI, an edit merges the changed
 * fields, keeps the old title if a blank one is given, and stamps updatedAt;
 * the list is sorted newest-updated first.
 *
 * The list is re-read right before saving and only the one To-Do is added or
 * changed in the raw stored list (other rows and unknown fields kept), with a
 * compare-and-swap on updated_at, retried if someone saved meanwhile.
 * Confirming the same preview twice changes nothing.
 *
 * Gates: the main G.O.A.T.+ save switch (MCP_CONNECTOR_REFERRAL_WRITES_ENABLED)
 * and MCP_CONFIRM_SECRET, the owner's "G.O.A.T.+ Write" switch, the Patient
 * List open to the person, the Case Flow & To-Do panel not hidden (same as
 * goat_list_todos), and Demo-only when enabled.
 */
import { z } from "zod";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { roleLabel } from "@/lib/mcp/access";
import { loadPatients } from "@/lib/mcp/data";
import { KEYS } from "@/lib/mcp/records";
import type { McpCaller } from "@/lib/mcp/session";
import { patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const ADD_KIND = "add_todo" as const;
const UPDATE_KIND = "update_todo" as const;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";
const PRIORITIES = ["Low", "Medium", "High", "Urgent"] as const;
type Priority = (typeof PRIORITIES)[number];

const str = (v: unknown) => (typeof v === "string" ? v : "");
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const squash = (v: string) => v.replace(/\s+/g, " ").trim().toLowerCase();

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

export function todoWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return { reason: "off", message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved." };
  }
  if (!caller.access.canView("patients")) {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't open the Patient List, so G.O.A.T.+ can't change To-Dos for you. Nothing was saved." };
  }
  if (caller.access.sectionHidden("reExam")) {
    return { reason: "role", message: "The Case Flow & To-Do panel is hidden for your NoteGoat role, so G.O.A.T.+ can't change To-Dos for you. Nothing was saved." };
  }
  return null;
}

// ---- Helpers ------------------------------------------------------------------

interface TaskRow {
  id: string;
  title: string;
  priority: string;
  done: boolean;
  dueDate: string;
  createdAt: string;
  updatedAt: string;
  patientId?: string;
  patientName?: string;
  assignee?: string;
  [k: string]: unknown;
}

interface TaskList {
  raw: unknown[];
  updatedAt: string | null;
}

async function loadTasks(caller: McpCaller): Promise<TaskList | null> {
  const snap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.tasks);
  if (!snap.ok) return null;
  const v = snap.data.value;
  if (v === null || v === undefined) return { raw: [], updatedAt: null };
  if (!Array.isArray(v)) return null;
  return { raw: v, updatedAt: snap.data.updatedAt };
}

/** Same order as useTasks: newest updatedAt first (stable for ties). */
function sortNewestFirst(rows: unknown[]): unknown[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => str(asObj(b.r).updatedAt).localeCompare(str(asObj(a.r).updatedAt)) || a.i - b.i)
    .map((x) => x.r);
}

function liveRow(raw: unknown): TaskRow | null {
  const t = asObj(raw);
  if (t.deleted === true) return null;
  const id = str(t.id);
  const title = str(t.title).trim();
  if (!id || !title) return null;
  return { ...(t as TaskRow), id, title };
}

function todoOut(t: TaskRow) {
  return {
    todo_id: t.id,
    title: t.title,
    due: t.dueDate ? usDate(t.dueDate.slice(0, 10)) : "",
    done: t.done === true,
    priority: t.priority || "Medium",
    assignee: t.assignee ?? "",
    patient: t.patientName ? displayName(t.patientName) : "",
    ...(t.patientId ? { patient_id: t.patientId } : {}),
  };
}

function realDateIso(raw: string, today: string): string | null {
  const iso = parseDateInput(raw, today);
  if (!iso) return null;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

function priorityOf(raw: string | undefined): Priority | null {
  if (raw === undefined || !raw.trim()) return "Medium";
  const hit = PRIORITIES.find((p) => p.toLowerCase() === raw.trim().toLowerCase());
  return hit ?? null;
}

const BAD_PRIORITY = "Priority must be Low, Medium, High or Urgent (the To-Do list's choices). Nothing was saved.";

// ---- Add: preview -------------------------------------------------------------

const addInput = z.object({
  title: z.string().max(500).optional().describe("The To-Do text, e.g. \"Call attorney about lien\". Required."),
  text: z.string().max(500).optional().describe("Same as title."),
  due_date: z.string().max(20).optional().describe('Due date: MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow". Leave out for no due date.'),
  priority: z.string().max(20).optional().describe("Low, Medium (default), High or Urgent."),
  assignee: z.string().max(120).optional().describe("Who the To-Do is assigned to (a person's name as the To-Do list shows it)."),
  ...patientLookupShape,
  allow_duplicate: z.boolean().optional().describe("Only after the person was told an open To-Do with the same text already exists and said to add it anyway."),
});

interface AddClaims {
  task: TaskRow;
}

async function prepareAdd(caller: McpCaller, a: z.infer<typeof addInput>, now: Date): Promise<ToolResult> {
  const title = (a.title ?? a.text ?? "").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, reason: "input", refusal: "Nothing was saved. The To-Do text is empty (Task name is required)." };
  const today = isoDateInZone(now, caller.timezone);
  let due = "";
  if ((a.due_date ?? "").trim()) {
    const iso = realDateIso(a.due_date!, today);
    if (!iso) return { ok: false, reason: "input", refusal: "Nothing was saved. The due date must be a real date like 12/28/2026." };
    due = iso;
  }
  const priority = priorityOf(a.priority);
  if (!priority) return { ok: false, reason: "input", refusal: BAD_PRIORITY };

  let patientId: string | undefined;
  let patientName: string | undefined;
  const who = patientArgOf(a);
  if (who) {
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, who);
    if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
    patientId = picked.patient.id;
    patientName = picked.patient.full_name;
  }

  const list = await loadTasks(caller);
  if (!list) return { ok: false, reason: "error", refusal: CANT_READ };
  const rows = list.raw.map(liveRow).filter((t): t is TaskRow => Boolean(t));
  const dup = rows.filter((t) => !t.done && squash(t.title) === squash(title) && (t.patientId ?? "") === (patientId ?? ""));
  if (dup.length && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        possible_duplicate: true,
        question: 'An open To-Do already says "' + dup[0].title + '"' + (dup[0].dueDate ? " (due " + usDate(dup[0].dueDate) + ")" : "") + ". Ask whether to add it again; only then preview again with allow_duplicate true. Nothing was saved.",
        existing_todos: dup.map(todoOut),
        nothing_saved: true,
      },
    };
  }

  const stamp = now.toISOString();
  const assignee = (a.assignee ?? "").trim();
  const task: TaskRow = {
    id: "TASK-" + now.getTime() + "-" + Math.floor(Math.random() * 1000),
    title,
    priority,
    dueDate: due,
    done: false,
    createdAt: stamp,
    updatedAt: stamp,
    ...(patientId ? { patientId } : {}),
    ...(patientName ? { patientName } : {}),
    ...(assignee ? { assignee } : {}),
  };
  const warnings: string[] = [];
  if (due && due < today) warnings.push("The due date " + usDate(due) + " is in the past.");
  if (dup.length) warnings.push("An open To-Do with the same text already exists; the person said to add it anyway.");

  const token = mintConfirmToken(caller.confirmSecret, { k: ADD_KIND, u: caller.userId, w: caller.workspaceId, p: { task } satisfies AddClaims }, now.getTime());
  return {
    ok: true,
    ...(patientId ? { about: { id: patientId, name: patientName ?? "" } } : {}),
    data: {
      preview: todoOut(task),
      will_save: ["One new To-Do, exactly as the To-Do list's Add makes it: " + title + (due ? ", due " + usDate(due) : "") + (priority !== "Medium" ? ", " + priority : "") + (assignee ? ", for " + assignee : "")],
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_add_todo with this confirm_token unchanged.",
    },
  };
}

// ---- Add: confirm -------------------------------------------------------------

const addConfirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_add_todo, unchanged."),
});

async function confirmAdd(caller: McpCaller, a: z.infer<typeof addConfirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<AddClaims>(caller.confirmSecret, a.confirm_token, { k: ADD_KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const task = check.claims.p?.task;
  if (!task || typeof task.id !== "string" || !task.id.startsWith("TASK-") || !str(task.title).trim()) {
    return { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad };
  }
  let repeat = false;
  let saved = false;
  let conflict = false;
  for (let i = 0; i < SAVE_TRIES && !saved; i += 1) {
    const list = await loadTasks(caller);
    if (!list) return { ok: false, reason: "error", refusal: CANT_READ };
    if (list.raw.some((e) => str(asObj(e).id) === task.id)) {
      repeat = true;
      saved = true;
      break;
    }
    const res = await caller.files.kvReplace(caller.workspaceId, KEYS.tasks, sortNewestFirst([task, ...list.raw]), list.updatedAt);
    if (res.ok) {
      saved = true;
      break;
    }
    if (!res.conflict) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the To-Do just now. Nothing was saved. Please try again." };
    conflict = true;
  }
  if (!saved) return { ok: false, reason: conflict ? "conflict" : "error", refusal: "Someone was changing the To-Do list at the same moment, so G.O.A.T.+ didn't save (the list is unchanged). Please ask for a new preview and try again." };
  return {
    ok: true,
    recordId: task.id,
    repeat,
    ...(task.patientId ? { about: { id: task.patientId, name: task.patientName ?? "" } } : {}),
    data: repeat
      ? { saved: true, already_saved: true, message: "This To-Do was already saved from this preview. Nothing new was added.", todo: todoOut(task), nothing_sent: NOTHING_SENT }
      : { saved: true, summary: 'Added To-Do "' + task.title + '"' + (task.dueDate ? ", due " + usDate(task.dueDate) : "") + ".", todo: todoOut(task), nothing_sent: NOTHING_SENT },
  };
}

// ---- Update: preview ----------------------------------------------------------

const updateInput = z.object({
  todo_id: z.string().max(120).optional().describe("The To-Do's id, if known (from an earlier goat_add_todo / goat_confirm_add_todo)."),
  todo: z.string().max(500).optional().describe("Otherwise: the To-Do text (or part of it) as goat_list_todos shows it."),
  mark_done: z.boolean().optional().describe("true = mark the To-Do done (completed); false = reopen a done To-Do."),
  done: z.boolean().optional().describe("Same as mark_done."),
  new_title: z.string().max(500).optional().describe("New To-Do text."),
  due_date: z.string().max(20).optional().describe('New due date: MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow". "none" clears the due date.'),
  priority: z.string().max(20).optional().describe("Low, Medium, High or Urgent."),
  assignee: z.string().max(120).optional().describe('Assign to this person. "" unassigns.'),
  ...patientLookupShape,
});

interface UpdateClaims {
  id: string;
  beforeUpdatedAt: string;
  patch: Record<string, unknown>;
  stamp: string;
}

function findTodo(rows: TaskRow[], a: z.infer<typeof updateInput>): { hit: TaskRow } | { result: ToolResult } {
  const id = (a.todo_id ?? "").trim();
  if (id) {
    const hit = rows.find((t) => t.id === id);
    if (hit) return { hit };
    return { result: { ok: false, reason: "other", refusal: "No To-Do has that id, so nothing was saved. Check goat_list_todos." } };
  }
  const q = squash(a.todo ?? "");
  if (!q) return { result: { ok: false, reason: "input", refusal: "Say which To-Do: give todo_id or the To-Do text. Nothing was saved." } };
  let hits = rows.filter((t) => squash(t.title) === q);
  if (!hits.length) hits = rows.filter((t) => squash(t.title).includes(q));
  if (!hits.length) return { result: { ok: false, reason: "other", refusal: 'No To-Do matches "' + (a.todo ?? "") + '", so nothing was saved. Check goat_list_todos.' } };
  if (hits.length > 1) {
    const open = hits.filter((t) => !t.done);
    if (open.length === 1) return { hit: open[0] };
    return {
      result: {
        ok: true,
        data: { needs_choice: true, question: "More than one To-Do matches. Ask which one, then preview again with its todo_id. Nothing was saved.", matches: hits.slice(0, 10).map(todoOut), nothing_saved: true },
      },
    };
  }
  return { hit: hits[0] };
}

async function prepareUpdate(caller: McpCaller, a: z.infer<typeof updateInput>, now: Date): Promise<ToolResult> {
  const today = isoDateInZone(now, caller.timezone);
  const patch: Record<string, unknown> = {};
  const changes: string[] = [];

  const doneWanted = a.mark_done ?? a.done;
  if (a.new_title !== undefined) {
    const t = a.new_title.replace(/\s+/g, " ").trim();
    if (t) patch.title = t;
  }
  if (a.due_date !== undefined) {
    const raw = a.due_date.trim();
    if (!raw || /^(none|clear|no due date)$/i.test(raw)) patch.dueDate = "";
    else {
      const iso = realDateIso(raw, today);
      if (!iso) return { ok: false, reason: "input", refusal: "Nothing was saved. The due date must be a real date like 12/28/2026 (or \"none\" to clear it)." };
      patch.dueDate = iso;
    }
  }
  if (a.priority !== undefined && a.priority.trim()) {
    const p = priorityOf(a.priority);
    if (!p || !PRIORITIES.some((x) => x.toLowerCase() === a.priority!.trim().toLowerCase())) return { ok: false, reason: "input", refusal: BAD_PRIORITY };
    patch.priority = p;
  }
  if (a.assignee !== undefined) {
    const who = a.assignee.trim();
    patch.assignee = who || undefined;
  }
  const who = patientArgOf(a);
  if (who) {
    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, who);
    if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
    patch.patientId = picked.patient.id;
    patch.patientName = picked.patient.full_name;
  }
  if (doneWanted !== undefined) patch.done = doneWanted;

  if (!Object.keys(patch).length) {
    return { ok: false, reason: "input", refusal: "Nothing to change was given (mark_done, new_title, due_date, priority, assignee or patient). Nothing was saved." };
  }

  const list = await loadTasks(caller);
  if (!list) return { ok: false, reason: "error", refusal: CANT_READ };
  const rows = list.raw.map(liveRow).filter((t): t is TaskRow => Boolean(t));
  const found = findTodo(rows, a);
  if ("result" in found) return found.result;
  const before = found.hit;

  // Same merge rule as useTasks updateTask.
  const merged: TaskRow = {
    ...before,
    ...patch,
    title: typeof patch.title === "string" ? patch.title.trim() || before.title : before.title,
    dueDate: typeof patch.dueDate === "string" ? patch.dueDate.trim() : before.dueDate,
  } as TaskRow;
  if ("assignee" in patch && patch.assignee === undefined) delete merged.assignee;

  const same = (k: string) => JSON.stringify(before[k] ?? null) === JSON.stringify(merged[k] ?? null) || (before[k] === undefined && merged[k] === "");
  const keys = ["title", "dueDate", "priority", "assignee", "patientId", "done"];
  if (keys.every(same)) {
    return { ok: true, data: { no_change: true, message: "That To-Do already looks like this, so nothing needs to change.", todo: todoOut(before), nothing_saved: true } };
  }
  if (before.title !== merged.title) changes.push('text: "' + before.title + '" → "' + merged.title + '"');
  if ((before.dueDate || "") !== (merged.dueDate || "")) changes.push("due: " + (before.dueDate ? usDate(before.dueDate) : "none") + " → " + (merged.dueDate ? usDate(merged.dueDate) : "none"));
  if ((before.priority || "Medium") !== (merged.priority || "Medium")) changes.push("priority: " + (before.priority || "Medium") + " → " + merged.priority);
  if ((before.assignee ?? "") !== (merged.assignee ?? "")) changes.push("assigned: " + (before.assignee || "nobody") + " → " + (merged.assignee || "nobody"));
  if ((before.patientId ?? "") !== (merged.patientId ?? "")) changes.push("patient: " + (before.patientName ? displayName(before.patientName) : "none") + " → " + (merged.patientName ? displayName(merged.patientName) : "none"));
  if (Boolean(before.done) !== Boolean(merged.done)) changes.push(merged.done ? "mark done" : "reopen");

  const stamp = now.toISOString();
  const claims: UpdateClaims = { id: before.id, beforeUpdatedAt: str(before.updatedAt), patch, stamp };
  const token = mintConfirmToken(caller.confirmSecret, { k: UPDATE_KIND, u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  return {
    ok: true,
    ...(before.patientId ? { about: { id: before.patientId, name: before.patientName ?? "" } } : {}),
    data: {
      before: todoOut(before),
      preview: todoOut({ ...merged, updatedAt: stamp }),
      changes,
      will_save: ['Change the To-Do "' + before.title + '": ' + changes.join("; ") + ". Nothing else changes."],
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings: [],
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_update_todo with this confirm_token unchanged.",
    },
  };
}

// ---- Update: confirm ----------------------------------------------------------

const updateConfirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_update_todo, unchanged."),
});

function applyPatch(row: Record<string, unknown>, patch: Record<string, unknown>, stamp: string): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...row,
    ...patch,
    title: typeof patch.title === "string" ? patch.title.trim() || str(row.title) : row.title,
    dueDate: typeof patch.dueDate === "string" ? patch.dueDate.trim() : row.dueDate,
    updatedAt: stamp,
  };
  if ("assignee" in patch && patch.assignee === undefined) delete next.assignee;
  if ("assignee" in patch && patch.assignee === undefined) next.assignee = undefined;
  if (next.assignee === undefined) delete next.assignee;
  return next;
}

async function confirmUpdate(caller: McpCaller, a: z.infer<typeof updateConfirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<UpdateClaims>(caller.confirmSecret, a.confirm_token, { k: UPDATE_KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { id, beforeUpdatedAt, patch, stamp } = check.claims.p ?? ({} as UpdateClaims);
  if (!id || !patch || typeof patch !== "object" || !stamp) return { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad };

  let repeat = false;
  let saved = false;
  let conflict = false;
  let changedSince = false;
  let gone = false;
  let result: TaskRow | null = null;
  for (let i = 0; i < SAVE_TRIES && !saved && !changedSince && !gone; i += 1) {
    const list = await loadTasks(caller);
    if (!list) return { ok: false, reason: "error", refusal: CANT_READ };
    const idx = list.raw.findIndex((e) => str(asObj(e).id) === id && asObj(e).deleted !== true);
    if (idx < 0) {
      gone = true;
      break;
    }
    const row = asObj(list.raw[idx]);
    if (str(row.updatedAt) === stamp) {
      repeat = true;
      saved = true;
      result = liveRow(row);
      break;
    }
    if (str(row.updatedAt) !== (beforeUpdatedAt ?? "")) {
      changedSince = true;
      break;
    }
    const nextRow = applyPatch(row, patch, stamp);
    const next = sortNewestFirst(list.raw.map((e, j) => (j === idx ? nextRow : e)));
    const res = await caller.files.kvReplace(caller.workspaceId, KEYS.tasks, next, list.updatedAt);
    if (res.ok) {
      saved = true;
      result = liveRow(nextRow);
      break;
    }
    if (!res.conflict) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the To-Do just now. Nothing was saved. Please try again." };
    conflict = true;
  }
  if (gone) return { ok: false, reason: "other", refusal: "That To-Do isn't in the list anymore, so nothing was saved." };
  if (changedSince) return { ok: false, reason: "conflict", refusal: "That To-Do was changed after the preview, so G.O.A.T.+ didn't save. Ask for a new preview and try again." };
  if (!saved) return { ok: false, reason: conflict ? "conflict" : "error", refusal: "Someone was changing the To-Do list at the same moment, so G.O.A.T.+ didn't save (the list is unchanged). Please ask for a new preview and try again." };
  const todo = result ? todoOut(result) : { todo_id: id };
  return {
    ok: true,
    recordId: id,
    repeat,
    ...(result?.patientId ? { about: { id: result.patientId, name: result.patientName ?? "" } } : {}),
    data: repeat
      ? { saved: true, already_saved: true, message: "This change was already saved from this preview. Nothing new was changed.", todo, nothing_sent: NOTHING_SENT }
      : { saved: true, summary: result ? 'Updated To-Do "' + result.title + '"' + (result.done ? " (done)" : "") + "." : "Updated the To-Do.", todo, nothing_sent: NOTHING_SENT },
  };
}

// ---- Tools --------------------------------------------------------------------

export const addTodoTool: ToolDef<typeof addInput> = {
  name: "goat_add_todo",
  title: "Preview New To-Do",
  description:
    "Step 1 of 2 to add ONE To-Do to the office To-Do list. Saves NOTHING. Give the text (title), and optionally due_date (MM/DD/YYYY), priority (Low, Medium, High, Urgent), assignee, and a linked patient (id or name). " +
    "Flags an open To-Do with the same text as a possible duplicate. Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_add_todo with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: addInput,
  logTitle: "Previewed New To-Do",
  gate: todoWriteGate,
  run: prepareAdd,
};

export const confirmAddTodoTool: ToolDef<typeof addConfirmInput> = {
  name: "goat_confirm_add_todo",
  title: "Save New To-Do",
  description: "Step 2 of 2: saves exactly the To-Do shown by goat_add_todo. Call it ONLY after you read that preview back and the person clearly said yes. Confirming twice adds nothing. Returns the saved To-Do with its todo_id.",
  kind: "confirm",
  area: "patients",
  input: addConfirmInput,
  logTitle: "Added To-Do",
  gate: todoWriteGate,
  run: confirmAdd,
};

export const updateTodoTool: ToolDef<typeof updateInput> = {
  name: "goat_update_todo",
  title: "Preview To-Do Change",
  description:
    "Step 1 of 2 to change ONE existing To-Do: mark it done (mark_done true), reopen it (mark_done false), or change its text (new_title), due_date, priority, assignee or linked patient. Saves NOTHING. " +
    "Find it by todo_id or by its text (todo). Shows before and after. Only after a clear yes, call goat_confirm_update_todo with the confirm_token unchanged. Never deletes a To-Do.",
  kind: "prepare",
  area: "patients",
  input: updateInput,
  logTitle: "Previewed To-Do Change",
  gate: todoWriteGate,
  run: prepareUpdate,
};

export const confirmUpdateTodoTool: ToolDef<typeof updateConfirmInput> = {
  name: "goat_confirm_update_todo",
  title: "Save To-Do Change",
  description: "Step 2 of 2: saves exactly the To-Do change shown by goat_update_todo. Call it ONLY after a clear yes. Refuses if the To-Do changed after the preview. Confirming twice changes nothing.",
  kind: "confirm",
  area: "patients",
  input: updateConfirmInput,
  logTitle: "Updated To-Do",
  gate: todoWriteGate,
  run: confirmUpdate,
};

export const TODO_WRITE_TOOLS: ToolDef[] = [addTodoTool, confirmAddTodoTool, updateTodoTool, confirmUpdateTodoTool] as unknown as ToolDef[];
