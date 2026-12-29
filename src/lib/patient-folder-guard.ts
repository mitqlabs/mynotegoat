/**
 * Keeps person columns on existing case rows from being rewritten when the
 * folder preview is on. The folder record is the source of truth for those
 * fields; the case row keeps the values it had before any overlay.
 *
 * With the switch off, every function here is a no-op and patient saves are
 * unchanged.
 */
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";

export type FrozenPerson = {
  fullName: string;
  dob: string;
  sex: string | null;
  maritalStatus: string | null;
  phone: string;
  email: string | null;
  address: string | null;
  alerts: string[] | null;
};

const frozenByCaseId = new Map<string, FrozenPerson>();

let folderOverlayInstaller: (() => void) | null = null;

/** Runtime registers the overlay so patient-list reloads can repaint folder values. */
export function registerFolderPersonOverlay(install: () => void): void {
  folderOverlayInstaller = install;
}

/** Repaint folder person fields onto the in-memory case rows. False when runtime is not loaded yet. */
export function applyRegisteredFolderOverlay(): boolean {
  if (!patientFoldersEnabled() || !folderOverlayInstaller) return false;
  folderOverlayInstaller();
  return true;
}

export function rememberOriginalPerson(caseId: string, person: FrozenPerson): void {
  if (!patientFoldersEnabled()) return;
  if (!caseId || frozenByCaseId.has(caseId)) return;
  frozenByCaseId.set(caseId, {
    fullName: person.fullName,
    dob: person.dob,
    sex: person.sex,
    maritalStatus: person.maritalStatus,
    phone: person.phone,
    email: person.email,
    address: person.address,
    alerts: person.alerts ? [...person.alerts] : null,
  });
}

/** Person columns to write back onto an existing case row. Null when the switch is off. */
export function frozenPersonColumns(caseId: string): FrozenPerson | null {
  if (!patientFoldersEnabled()) return null;
  return frozenByCaseId.get(caseId) ?? null;
}

export const PERSON_PATCH_KEYS = [
  "fullName",
  "dob",
  "sex",
  "maritalStatus",
  "phone",
  "email",
  "address",
  "alerts",
] as const;

export type PersonPatchKey = (typeof PERSON_PATCH_KEYS)[number];

/** Pull person fields out of a case save so they are not written onto the case row. */
export function splitPersonPatch<T extends Record<string, unknown>>(patch: T): {
  hasPerson: boolean;
  person: Partial<Pick<T, PersonPatchKey>>;
  casePatch: Partial<T>;
} {
  if (!patientFoldersEnabled()) {
    return { hasPerson: false, person: {}, casePatch: patch };
  }
  const person: Partial<Pick<T, PersonPatchKey>> = {};
  const casePatch: Partial<T> = {};
  let hasPerson = false;
  for (const [key, value] of Object.entries(patch)) {
    if ((PERSON_PATCH_KEYS as readonly string[]).includes(key)) {
      hasPerson = true;
      (person as Record<string, unknown>)[key] = value;
    } else {
      (casePatch as Record<string, unknown>)[key] = value;
    }
  }
  return { hasPerson, person, casePatch };
}

const pendingPersonKeys = new Map<string, Map<string, number>>();

/** Mark person fields this page is still saving, so a sync cannot put the old value back. */
export function markPersonSavePending(caseId: string, keys: readonly string[]): void {
  if (!caseId || keys.length === 0) return;
  const current = pendingPersonKeys.get(caseId) ?? new Map<string, number>();
  for (const key of keys) current.set(key, (current.get(key) ?? 0) + 1);
  pendingPersonKeys.set(caseId, current);
}

export function clearPersonSavePending(caseId: string, keys: readonly string[]): void {
  const current = pendingPersonKeys.get(caseId);
  if (!current) return;
  for (const key of keys) {
    const next = (current.get(key) ?? 1) - 1;
    if (next <= 0) current.delete(key);
    else current.set(key, next);
  }
  if (current.size === 0) pendingPersonKeys.delete(caseId);
}

export function personSavePending(caseId: string, key: string): boolean {
  return (pendingPersonKeys.get(caseId)?.get(key) ?? 0) > 0;
}

/** Test-only reset. */
export function resetFrozenPeople(): void {
  frozenByCaseId.clear();
  pendingPersonKeys.clear();
}
