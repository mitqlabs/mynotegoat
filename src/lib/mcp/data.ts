/**
 * G.O.A.T. Connector: shared reads used by several tools (patients with the
 * patient-folder name edits applied, workspace_kv rows, folder notes/to-dos).
 * Read-only.
 */
import { groupPatientCases, type FolderCaseInput } from "@/lib/patient-folders";
import type { McpCaller } from "@/lib/mcp/session";
import type { PatientRowLite } from "@/lib/mcp/reader";

export const PATIENT_FOLDERS_KEY = "casemate.patient-folders.v1";

export interface FolderPersonLite {
  fullName: string;
  dob: string;
  phone: string;
  email: string;
  address: string;
  sex: string;
  alerts: string[];
}
export interface FolderNoteLite { id: string; folderId: string; text: string; date: string; author: string; deleted?: boolean }
export interface FolderTodoLite { id: string; folderId: string; title: string; dueDate: string; done: boolean; deleted?: boolean }
export interface FolderCloudLite {
  people: Record<string, FolderPersonLite>;
  notes: FolderNoteLite[];
  todos: FolderTodoLite[];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Same reading as patient-folder-store normalizeFolderCloud, minus photos. */
export function normalizeFolderCloudLite(value: unknown): FolderCloudLite {
  const out: FolderCloudLite = { people: {}, notes: [], todos: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const row = value as Record<string, unknown>;
  if (row.people && typeof row.people === "object") {
    for (const [key, raw] of Object.entries(row.people as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const p = raw as Record<string, unknown>;
      if (!str(p.fullName).trim()) continue;
      out.people[key] = {
        fullName: str(p.fullName),
        dob: str(p.dob),
        phone: str(p.phone),
        email: str(p.email),
        address: str(p.address),
        sex: str(p.sex),
        alerts: Array.isArray(p.alerts) ? p.alerts.filter((a): a is string => typeof a === "string") : [],
      };
    }
  }
  for (const raw of Array.isArray(row.notes) ? row.notes : []) {
    const n = (raw ?? {}) as Record<string, unknown>;
    if (!str(n.id) || !str(n.folderId) || !str(n.text).trim()) continue;
    out.notes.push({ id: str(n.id), folderId: str(n.folderId), text: str(n.text), date: str(n.date), author: str(n.author), deleted: n.deleted === true || undefined });
  }
  for (const raw of Array.isArray(row.todos) ? row.todos : []) {
    const t = (raw ?? {}) as Record<string, unknown>;
    if (!str(t.id) || !str(t.folderId) || !str(t.title).trim()) continue;
    out.todos.push({ id: str(t.id), folderId: str(t.folderId), title: str(t.title), dueDate: str(t.dueDate), done: t.done === true, deleted: t.deleted === true || undefined });
  }
  return out;
}

/** Patient folders are on for the Demo Office (and for a build with NEXT_PUBLIC_PATIENT_FOLDERS=on). */
export function foldersOn(caller: McpCaller): boolean {
  return caller.demo || process.env.NEXT_PUBLIC_PATIENT_FOLDERS === "on";
}

export interface PatientData {
  patients: PatientRowLite[];
  /** case id → folder id ("pf-…"), when folders are on. */
  folderOf: Map<string, string>;
  folders: FolderCloudLite;
}

function caseInput(p: PatientRowLite): FolderCaseInput {
  return {
    id: p.id,
    fullName: p.full_name,
    dob: p.dob,
    phone: p.phone,
    email: p.email ?? undefined,
    address: p.address ?? undefined,
    sex: p.sex ?? undefined,
    alerts: p.alerts ?? undefined,
    caseStatus: p.case_status,
    createdAt: p.created_at ?? undefined,
    lastUpdate: p.last_update ?? undefined,
    dateOfLoss: p.date_of_loss,
  };
}

/**
 * Every case row, with the folder's person fields painted on (the same thing
 * the app does on load), so a name fixed on the folder is the name G.O.A.T. says.
 * null = couldn't read.
 */
export async function loadPatientData(caller: McpCaller): Promise<PatientData | null> {
  const res = await caller.reader.patients(caller.workspaceId);
  if (!res.ok) return null;
  const folderOf = new Map<string, string>();
  let folders: FolderCloudLite = { people: {}, notes: [], todos: [] };
  if (!foldersOn(caller)) return { patients: res.data, folderOf, folders };
  const kv = await caller.reader.kv(caller.workspaceId, [PATIENT_FOLDERS_KEY]);
  if (kv.ok) folders = normalizeFolderCloudLite(kv.data.get(PATIENT_FOLDERS_KEY));
  const grouping = groupPatientCases(res.data.map(caseInput));
  const painted = new Map<string, PatientRowLite>();
  for (const folder of grouping.folders) {
    const override = folders.people[folder.id];
    for (const caseId of folder.caseIds) {
      folderOf.set(caseId, folder.id);
      const row = res.data.find((p) => p.id === caseId);
      if (!row || !override) continue;
      painted.set(caseId, {
        ...row,
        full_name: override.fullName,
        dob: override.dob || row.dob,
        phone: override.phone || row.phone,
        email: override.email || row.email,
        address: override.address || row.address,
        sex: override.sex || row.sex,
        alerts: override.alerts.length ? override.alerts : row.alerts,
      });
    }
  }
  return { patients: res.data.map((p) => painted.get(p.id) ?? p), folderOf, folders };
}

export async function loadPatients(caller: McpCaller): Promise<PatientRowLite[] | null> {
  return (await loadPatientData(caller))?.patients ?? null;
}

/**
 * Fast single-patient read by exact id when folders are off and reader.patientById
 * is available; falls back to loadPatients otherwise. Returns undefined on read error,
 * null when not found.
 */
export async function loadPatientById(
  caller: McpCaller,
  patientId: string,
): Promise<PatientRowLite | null | undefined> {
  const id = patientId.trim();
  if (!id) return null;
  if (!foldersOn(caller) && caller.reader.patientById) {
    const res = await caller.reader.patientById(caller.workspaceId, id);
    if (!res.ok) return undefined;
    return res.data;
  }
  const all = await loadPatients(caller);
  if (!all) return undefined;
  return all.find((p) => p.id === id) ?? null;
}

/**
 * Fast-path patient list for tools that accept either an exact patient_id or a
 * name/case query: when given an exact patient_id (or PT-... id) and folders are off,
 * fetches ONLY that 1 row instead of paging the entire workspace.
 */
export async function loadPatientsForLookup(
  caller: McpCaller,
  query: string,
  opts?: { isExplicitId?: boolean },
): Promise<PatientRowLite[] | null> {
  const q = query.trim();
  if (q && !foldersOn(caller) && caller.reader.patientById && (opts?.isExplicitId || /^PT-/i.test(q))) {
    const res = await caller.reader.patientById(caller.workspaceId, q);
    if (!res.ok) return null;
    if (res.data) return [res.data];
    if (opts?.isExplicitId) return [];
  }
  return loadPatients(caller);
}

/** Run async work over items with bounded concurrency, preserving input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const out = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: cap }, () => worker()));
  return out;
}

/** Several workspace_kv rows. null = couldn't read. */
export async function loadKv(caller: McpCaller, keys: string[]): Promise<Map<string, unknown> | null> {
  const res = await caller.reader.kv(caller.workspaceId, keys);
  return res.ok ? res.data : null;
}
