"use client";

/**
 * Folder-only cloud record: person edits, General Notes, and general to-dos.
 * Stored in workspace_kv under its own key. Case notes stay in
 * casemate.case-note-entries.v1 and are never written here.
 *
 * Nothing in this module runs unless the folder switch is on. With the
 * switch off, load returns an empty record and save does nothing.
 */
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { notifyChange, onLocalChange } from "@/lib/local-sync";
import { registerWorkspaceCacheClearListener } from "@/lib/workspace-storage";
import { unionMerge } from "@/lib/kv-merge";
import { isPatientPhotoDataUrl, isPatientPhotoPath } from "@/lib/patient-photo";

export const PATIENT_FOLDERS_KEY = "casemate.patient-folders.v1";

export type FolderPersonRecord = {
  folderId: string;
  fullName: string;
  dob: string;
  phone: string;
  email: string;
  address: string;
  sex: string;
  maritalStatus: string;
  alerts: string[];
  /** Cropped square JPEG. Shared by every case. Empty when no photo is set. */
  photoDataUrl?: string;
  /** Optional storage object path. Empty until the patient-photos bucket exists. */
  photoPath?: string;
  updatedAt: string;
};

/** Same shape as a case note entry, but folderId is a patient folder, never a case id. */
export type FolderGeneralNote = {
  id: string;
  folderId: string;
  text: string;
  date: string;
  author: string;
  authorUserId: string;
  createdAt: string;
  updatedAt: string;
  editedBy?: string;
  deleted?: boolean;
};

export type FolderGeneralTodo = {
  id: string;
  folderId: string;
  title: string;
  dueDate: string;
  done: boolean;
  updatedAt: string;
  deleted?: boolean;
};

export type PatientFolderCloud = {
  people: Record<string, FolderPersonRecord>;
  notes: FolderGeneralNote[];
  todos: FolderGeneralTodo[];
};

export function emptyFolderCloud(): PatientFolderCloud {
  return { people: {}, notes: [], todos: [] };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function normalizeFolderCloud(value: unknown): PatientFolderCloud {
  const row = asRecord(value);
  if (!row) return emptyFolderCloud();
  const people: Record<string, FolderPersonRecord> = {};
  const rawPeople = asRecord(row.people);
  if (rawPeople) {
    for (const [key, entry] of Object.entries(rawPeople)) {
      const person = asRecord(entry);
      if (!person) continue;
      const fullName = typeof person.fullName === "string" ? person.fullName : "";
      if (!fullName.trim()) continue;
      people[key] = {
        folderId: typeof person.folderId === "string" ? person.folderId : key,
        fullName,
        dob: typeof person.dob === "string" ? person.dob : "",
        phone: typeof person.phone === "string" ? person.phone : "",
        email: typeof person.email === "string" ? person.email : "",
        address: typeof person.address === "string" ? person.address : "",
        sex: typeof person.sex === "string" ? person.sex : "",
        maritalStatus: typeof person.maritalStatus === "string" ? person.maritalStatus : "",
        alerts: Array.isArray(person.alerts) ? person.alerts.filter((item): item is string => typeof item === "string") : [],
        photoDataUrl: typeof person.photoDataUrl === "string" && isPatientPhotoDataUrl(person.photoDataUrl) ? person.photoDataUrl : "",
        photoPath: typeof person.photoPath === "string" && isPatientPhotoPath(person.photoPath) ? person.photoPath : "",
        updatedAt: typeof person.updatedAt === "string" ? person.updatedAt : "",
      };
    }
  }
  const notes: FolderGeneralNote[] = [];
  if (Array.isArray(row.notes)) {
    for (const entry of row.notes) {
      const note = asRecord(entry);
      if (!note) continue;
      const id = typeof note.id === "string" ? note.id.trim() : "";
      const folderId = typeof note.folderId === "string" ? note.folderId.trim() : "";
      const text = typeof note.text === "string" ? note.text : "";
      if (!id || !folderId || !text.trim()) continue;
      notes.push({
        id,
        folderId,
        text,
        date: typeof note.date === "string" ? note.date : "",
        author: typeof note.author === "string" ? note.author : "",
        authorUserId: typeof note.authorUserId === "string" ? note.authorUserId : "",
        createdAt: typeof note.createdAt === "string" ? note.createdAt : "",
        updatedAt: typeof note.updatedAt === "string" ? note.updatedAt : "",
        editedBy: typeof note.editedBy === "string" ? note.editedBy : undefined,
        deleted: note.deleted === true ? true : undefined,
      });
    }
  }
  const todos: FolderGeneralTodo[] = [];
  if (Array.isArray(row.todos)) {
    for (const entry of row.todos) {
      const todo = asRecord(entry);
      if (!todo) continue;
      const id = typeof todo.id === "string" ? todo.id.trim() : "";
      const folderId = typeof todo.folderId === "string" ? todo.folderId.trim() : "";
      const title = typeof todo.title === "string" ? todo.title : "";
      if (!id || !folderId || !title.trim()) continue;
      todos.push({
        id,
        folderId,
        title,
        dueDate: typeof todo.dueDate === "string" ? todo.dueDate : "",
        done: todo.done === true,
        updatedAt: typeof todo.updatedAt === "string" ? todo.updatedAt : "",
        deleted: todo.deleted === true ? true : undefined,
      });
    }
  }
  return { people, notes, todos };
}

/** In-memory copy. Used only after a failed localStorage write, and only for that workspace. */
let memoryCloud: PatientFolderCloud | null = null;
/** True when the latest folder copy could not be written to localStorage. */
let memoryCloudDirty = false;
let memoryWorkspaceId = "";

function activeWorkspaceId(): string {
  try {
    return window.localStorage.getItem("casemate.active-workspace-id.v1") ?? "";
  } catch {
    return "";
  }
}

function cloneFolderCloud(value: PatientFolderCloud): PatientFolderCloud {
  return normalizeFolderCloud(JSON.parse(JSON.stringify(value)));
}

/** Drop the in-memory folder copy. Sign-out and workspace switches call this. */
export function dropFolderCloudMemory(): void {
  memoryCloud = null;
  memoryCloudDirty = false;
  memoryWorkspaceId = "";
}

function memoryFallbackForActiveWorkspace(): PatientFolderCloud | null {
  if (!memoryCloudDirty || !memoryCloud) return null;
  if (memoryWorkspaceId !== activeWorkspaceId()) {
    dropFolderCloudMemory();
    return null;
  }
  return cloneFolderCloud(memoryCloud);
}

export function loadFolderCloud(): PatientFolderCloud {
  if (!patientFoldersEnabled() || typeof window === "undefined") return emptyFolderCloud();
  const fallback = memoryFallbackForActiveWorkspace();
  if (fallback) return fallback;
  try {
    const raw = window.localStorage.getItem(PATIENT_FOLDERS_KEY);
    // A missing key means empty, the same as before the memory fallback.
    if (!raw) return emptyFolderCloud();
    return normalizeFolderCloud(JSON.parse(raw));
  } catch {
    return emptyFolderCloud();
  }
}

function cache(value: PatientFolderCloud) {
  memoryCloud = cloneFolderCloud(value);
  memoryWorkspaceId = activeWorkspaceId();
  try {
    window.localStorage.setItem(PATIENT_FOLDERS_KEY, JSON.stringify(value));
    memoryCloudDirty = false;
  } catch {
    // Keep the mutation in memory. The cloud write reads this copy, not localStorage.
    memoryCloudDirty = true;
  }
  notifyChange(PATIENT_FOLDERS_KEY);
}

registerWorkspaceCacheClearListener(dropFolderCloudMemory);

/** Test-only: drop the in-memory folder copy. */
export function resetFolderCloudMemoryForTest(): void {
  dropFolderCloudMemory();
}

export type FolderPersonWrite = Omit<FolderPersonRecord, "folderId" | "updatedAt">;

/** Only the person fields this save is changing. Missing keys keep the stored value. */
export type FolderPersonPatch = {
  fullName?: string;
  dob?: string;
  phone?: string;
  email?: string;
  address?: string;
  sex?: string;
  maritalStatus?: string;
  alerts?: string[];
  photoDataUrl?: string;
  photoPath?: string;
};

function personWriteFromRecord(person: FolderPersonRecord | FolderPersonWrite): FolderPersonWrite {
  return {
    fullName: person.fullName ?? "",
    dob: person.dob ?? "",
    phone: person.phone ?? "",
    email: person.email ?? "",
    address: person.address ?? "",
    sex: person.sex ?? "",
    maritalStatus: person.maritalStatus ?? "",
    alerts: Array.isArray(person.alerts) ? [...person.alerts] : [],
    photoDataUrl: person.photoDataUrl,
    photoPath: person.photoPath,
  };
}

/**
 * Apply one save onto the stored person. A key that is not in the patch is
 * left alone, so saving an alert or one edited box cannot blank the others.
 * A key that is present with a string, including "", is an intentional write
 * or clear. A key whose value is undefined keeps the saved value, the same
 * rule the case page used before folder saves.
 */
export function mergeFolderPersonPatch(
  base: FolderPersonRecord | FolderPersonWrite,
  patch: FolderPersonPatch,
): FolderPersonWrite {
  const next = personWriteFromRecord(base);
  if ("fullName" in patch && typeof patch.fullName === "string" && patch.fullName.trim()) {
    next.fullName = patch.fullName;
  }
  if (typeof patch.dob === "string") next.dob = patch.dob;
  if (typeof patch.phone === "string") next.phone = patch.phone;
  if (typeof patch.email === "string") next.email = patch.email;
  if (typeof patch.address === "string") next.address = patch.address;
  if (typeof patch.sex === "string") next.sex = patch.sex;
  if (typeof patch.maritalStatus === "string") next.maritalStatus = patch.maritalStatus;
  if (Array.isArray(patch.alerts)) {
    next.alerts = patch.alerts.filter((item): item is string => typeof item === "string");
  }
  if ("photoDataUrl" in patch) next.photoDataUrl = patch.photoDataUrl;
  if ("photoPath" in patch) next.photoPath = patch.photoPath;
  return next;
}

/**
 * Write one person onto a folder cloud snapshot. Rapid saves each call this
 * on the latest snapshot so one click cannot drop another person's sex or DOB.
 */
export function applyFolderPerson(
  cloud: PatientFolderCloud,
  folderId: string,
  person: FolderPersonWrite,
  updatedAt: string,
): PatientFolderCloud {
  const previous = cloud.people[folderId];
  cloud.people[folderId] = {
    ...person,
    folderId,
    alerts: [...person.alerts],
    photoDataUrl: person.photoDataUrl !== undefined ? person.photoDataUrl : (previous?.photoDataUrl ?? ""),
    photoPath: person.photoPath !== undefined ? person.photoPath : (previous?.photoPath ?? ""),
    updatedAt,
  };
  return cloud;
}

type FolderMutator = (cloud: PatientFolderCloud) => void;

let folderWriteChain: Promise<{ cloudOk: boolean }> = Promise.resolve({ cloudOk: true });
let afterFolderCloudCache: (() => void) | null = null;
let folderCloudGate: Promise<void> = Promise.resolve();

/** Test-only: hold the cloud half of a folder write so a second save stays queued. */
export function holdFolderCloudWritesForTest(): () => void {
  let release = () => {};
  folderCloudGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => {
    release();
    folderCloudGate = Promise.resolve();
  };
}

/** Runtime paints in-memory cases as soon as the local folder copy is updated. */
export function setFolderCloudCacheListener(listener: (() => void) | null): void {
  afterFolderCloudCache = listener;
}

/** Test-only: start the write queue clean. */
export function resetFolderWriteQueue(): void {
  folderWriteChain = Promise.resolve({ cloudOk: true });
  folderCloudGate = Promise.resolve();
}

/**
 * Run folder-cloud writes one at a time. Each mutator sees the latest local
 * copy, including earlier clicks that have not finished their cloud write yet.
 */
export function enqueueFolderCloudMutation(mutate: FolderMutator): Promise<{ cloudOk: boolean }> {
  const run = folderWriteChain.catch(() => ({ cloudOk: false })).then(() => commitFolderCloud(mutate));
  folderWriteChain = run.then(
    (result) => result,
    () => ({ cloudOk: false }),
  );
  return run;
}

async function commitFolderCloud(mutate: FolderMutator): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  if (typeof window === "undefined") return { cloudOk: true };
  const next = loadFolderCloud();
  mutate(next);
  cache(next);
  afterFolderCloudCache?.();
  await folderCloudGate;
  try {
    const kv = await import("@/lib/kv-cloud");
    const remote = await kv.fetchKvValue<unknown>(PATIENT_FOLDERS_KEY).catch(() => null);
    // A later save may have updated the in-memory copy while this cloud write waited.
    // loadFolderCloud returns that memory copy when localStorage could not store it.
    const latest = loadFolderCloud();
    const merged = normalizeFolderCloud(unionMerge(latest, remote));
    cache(merged);
    afterFolderCloudCache?.();
    await kv.dualWriteKvOrThrow(PATIENT_FOLDERS_KEY, "tasks", merged);
    return { cloudOk: true };
  } catch (err) {
    console.error("[patient-folders] cloud save failed; kept on this device and queued:", err);
    return { cloudOk: false };
  }
}

/** Apply a person patch to the local folder copy now, before the cloud queue runs. */
export function applyFolderPersonPatchLocally(
  folderId: string,
  patch: FolderPersonPatch,
  fallback?: FolderPersonWrite,
): void {
  if (!patientFoldersEnabled() || typeof window === "undefined") return;
  const cloud = loadFolderCloud();
  const previous = cloud.people[folderId] ?? fallback;
  if (!previous) return;
  const merged = mergeFolderPersonPatch(previous, patch);
  applyFolderPerson(cloud, folderId, merged, new Date().toISOString());
  cache(cloud);
}

/** Apply a full person record to the local folder copy now. */
export function applyFolderPersonLocally(folderId: string, person: FolderPersonWrite): void {
  if (!patientFoldersEnabled() || typeof window === "undefined") return;
  const cloud = loadFolderCloud();
  applyFolderPerson(cloud, folderId, person, new Date().toISOString());
  cache(cloud);
}

/** One person write. Goes through the queue so rapid clicks all persist. */
export async function saveFolderPersonRecord(
  folderId: string,
  person: FolderPersonWrite,
): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  applyFolderPersonLocally(folderId, person);
  // The local copy already has this person. The queue only pushes that copy.
  return enqueueFolderCloudMutation(() => {});
}

/**
 * Merge with the latest local copy and the cloud copy, then write.
 * Refuses to run when the switch is off, and never touches case notes
 * or the patients table. Serialized with other folder writes so a stale
 * full snapshot cannot drop a person saved a moment earlier.
 */
export async function saveFolderCloud(next: PatientFolderCloud): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  if (typeof window === "undefined") return { cloudOk: true };
  const incoming = normalizeFolderCloud(next);
  return enqueueFolderCloudMutation((cloud) => {
    const merged = normalizeFolderCloud(unionMerge(incoming, cloud));
    cloud.people = merged.people;
    cloud.notes = merged.notes;
    cloud.todos = merged.todos;
  });
}

export function subscribeFolderCloud(listener: () => void): () => void {
  return onLocalChange(PATIENT_FOLDERS_KEY, listener);
}

export function newFolderNoteId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `gn-${crypto.randomUUID()}`;
    }
  } catch {
    /* fall through */
  }
  return `gn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
