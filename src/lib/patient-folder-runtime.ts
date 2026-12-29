"use client";

/**
 * In-memory person overlay. Runs only when the folder switch is on, and only
 * after the case rows have loaded. It copies person fields onto the case
 * objects the rest of the app already reads, and remembers the original
 * columns so a later case save writes those originals back to the patients
 * table. It does not call persist, upsert, or any SQL.
 */
import { registerFolderPersonOverlay, rememberOriginalPerson } from "@/lib/patient-folder-guard";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { dobKey, groupPatientCases, nameKey, type FolderPerson } from "@/lib/patient-folders";
import { PATIENTS_STORAGE_KEY, patients, type PatientRecord } from "@/lib/mock-data";
import {
  applyFolderPerson,
  enqueueFolderCloudMutation,
  loadFolderCloud,
  mergeFolderPersonPatch,
  saveFolderPersonRecord,
  setFolderCloudCacheListener,
  type FolderPersonPatch,
  type FolderPersonRecord,
  type FolderPersonWrite,
} from "@/lib/patient-folder-store";
import { notifyChange } from "@/lib/local-sync";
import { normalizeMaritalStatus } from "@/lib/marital-status";

function snapshotOf(patient: PatientRecord) {
  return {
    fullName: patient.fullName ?? "",
    dob: patient.dob ?? "",
    sex: patient.sex ?? null,
    maritalStatus: patient.maritalStatus ?? null,
    phone: patient.phone ?? "",
    email: patient.email ?? null,
    address: patient.address ?? null,
    alerts: patient.alerts ? [...patient.alerts] : null,
  };
}

function paint(patient: PatientRecord, person: FolderPerson | FolderPersonRecord | FolderPersonWrite) {
  patient.fullName = person.fullName;
  patient.dob = person.dob;
  patient.phone = person.phone;
  patient.email = person.email || undefined;
  patient.address = person.address || undefined;
  patient.sex = person.sex === "Male" || person.sex === "Female" || person.sex === "Other" ? person.sex : undefined;
  patient.maritalStatus = normalizeMaritalStatus(person.maritalStatus);
  patient.alerts = person.alerts.length ? [...person.alerts] : undefined;
}

function livePatients(): PatientRecord[] {
  return patients.filter((patient) => !patient.deleted);
}

function groupingInputs(live: PatientRecord[]) {
  return live.map((patient) => ({
    id: patient.id,
    fullName: patient.fullName,
    dob: patient.dob,
    phone: patient.phone,
    email: patient.email,
    address: patient.address,
    sex: patient.sex,
    maritalStatus: patient.maritalStatus,
    alerts: patient.alerts,
    caseStatus: patient.caseStatus,
    createdAt: patient.createdAt,
    lastUpdate: patient.lastUpdate,
    dateOfLoss: patient.dateOfLoss,
  }));
}

function personFromPatient(patient: PatientRecord): FolderPersonWrite {
  return {
    fullName: patient.fullName ?? "",
    dob: patient.dob ?? "",
    phone: patient.phone ?? "",
    email: patient.email ?? "",
    address: patient.address ?? "",
    sex: patient.sex ?? "",
    maritalStatus: patient.maritalStatus ?? "",
    alerts: patient.alerts ? [...patient.alerts] : [],
  };
}

/**
 * Case rows can come back from the patients table with blank person columns.
 * Paint any folder record stored under pf-<case id>, then attach a blank-DOB
 * case to the one saved person with the same name so grouping still finds
 * the shared folder.
 */
function paintStoredPeopleOntoBlankRows(live: PatientRecord[], cloud: ReturnType<typeof loadFolderCloud>) {
  const byId = new Map(live.map((patient) => [patient.id, patient]));
  for (const patient of live) {
    const own = cloud.people[`pf-${patient.id}`];
    if (own) paint(patient, own);
  }
  const savedPeople = Object.values(cloud.people);
  for (const patient of live) {
    if (dobKey(patient.dob)) continue;
    const key = nameKey(patient.fullName);
    if (!key) continue;
    const matches = savedPeople.filter((person) => nameKey(person.fullName) === key);
    if (matches.length !== 1) continue;
    paint(patient, matches[0]);
  }
  return byId;
}

function paintGroupedFolders(live: PatientRecord[], cloud: ReturnType<typeof loadFolderCloud>) {
  const grouping = groupPatientCases(groupingInputs(live));
  const byId = new Map(live.map((patient) => [patient.id, patient]));
  for (const folder of grouping.folders) {
    const override = cloud.people[folder.id];
    const person = override ?? folder.person;
    for (const caseId of folder.caseIds) {
      const patient = byId.get(caseId);
      if (patient) paint(patient, person);
    }
  }
  return grouping;
}

/** Remember originals, then show the folder's person fields on every member case. */
export function installFolderPersonOverlay(): void {
  if (!patientFoldersEnabled()) return;
  for (const patient of patients) {
    if (patient.deleted) continue;
    rememberOriginalPerson(patient.id, snapshotOf(patient));
  }
  const cloud = loadFolderCloud();
  const live = livePatients();
  paintStoredPeopleOntoBlankRows(live, cloud);
  paintGroupedFolders(live, cloud);
  notifyChange(PATIENTS_STORAGE_KEY);
}

function folderIdForCase(caseId: string, paintFirst: boolean): string | null {
  if (paintFirst) installFolderPersonOverlay();
  const live = livePatients();
  const grouping = groupPatientCases(groupingInputs(live));
  const folder = grouping.folders.find((item) => item.caseIds.includes(caseId));
  if (folder) return folder.id;
  const cloud = loadFolderCloud();
  if (cloud.people[`pf-${caseId}`]) return `pf-${caseId}`;
  return live.some((patient) => patient.id === caseId) ? `pf-${caseId}` : null;
}

/** Saved folder person for this case. Does not repaint memory, so render can call it. */
export function readSavedPersonForCase(caseId: string): FolderPersonWrite | null {
  if (!patientFoldersEnabled()) return null;
  const folderId = folderIdForCase(caseId, false);
  if (!folderId) return null;
  const saved = loadFolderCloud().people[folderId];
  if (saved) {
    return {
      fullName: saved.fullName,
      dob: saved.dob,
      phone: saved.phone,
      email: saved.email,
      address: saved.address,
      sex: saved.sex,
      maritalStatus: saved.maritalStatus,
      alerts: [...saved.alerts],
      photoDataUrl: saved.photoDataUrl,
      photoPath: saved.photoPath,
    };
  }
  const patient = patients.find((entry) => entry.id === caseId);
  return patient ? personFromPatient(patient) : null;
}

function fallbackPersonForCase(caseId: string, folderId: string): FolderPersonWrite {
  const saved = loadFolderCloud().people[folderId];
  if (saved) {
    return {
      fullName: saved.fullName,
      dob: saved.dob,
      phone: saved.phone,
      email: saved.email,
      address: saved.address,
      sex: saved.sex,
      maritalStatus: saved.maritalStatus,
      alerts: [...saved.alerts],
      photoDataUrl: saved.photoDataUrl,
      photoPath: saved.photoPath,
    };
  }
  const patient = patients.find((entry) => entry.id === caseId);
  return patient ? personFromPatient(patient) : {
    fullName: "",
    dob: "",
    phone: "",
    email: "",
    address: "",
    sex: "",
    maritalStatus: "",
    alerts: [],
  };
}

/**
 * Merge a partial person save onto the stored folder record. Untouched fields
 * stay as they were saved, even when the case row in memory is blank.
 */
export async function savePersonPatchForCase(
  caseId: string,
  patch: FolderPersonPatch,
): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  const folderId = folderIdForCase(caseId, true);
  if (!folderId) return { cloudOk: false };
  return saveFolderPersonPatch(folderId, patch, fallbackPersonForCase(caseId, folderId));
}

export async function saveFolderPersonPatch(
  folderId: string,
  patch: FolderPersonPatch,
  fallback?: FolderPersonWrite,
): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  const updatedAt = new Date().toISOString();
  return enqueueFolderCloudMutation((cloud) => {
    const previous = cloud.people[folderId] ?? fallback;
    if (!previous) return;
    const merged = mergeFolderPersonPatch(previous, patch);
    applyFolderPerson(cloud, folderId, merged, updatedAt);
  });
}

/** A case-page edit of phone, name, or address is stored on the folder, not the case row. */
export async function savePersonForCase(
  caseId: string,
  person: Omit<FolderPersonRecord, "folderId" | "updatedAt">,
): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  const folderId = folderIdForCase(caseId, true);
  if (!folderId) return { cloudOk: false };
  return saveFolderPerson(folderId, person);
}

export async function saveFolderPerson(folderId: string, person: Omit<FolderPersonRecord, "folderId" | "updatedAt">): Promise<{ cloudOk: boolean }> {
  if (!patientFoldersEnabled()) return { cloudOk: false };
  const result = await saveFolderPersonRecord(folderId, person);
  installFolderPersonOverlay();
  return result;
}

/** Save the cropped square on the person. Every case for this folder reads it. */
export async function savePatientPhoto(
  folderId: string,
  dataUrl: string,
  person: Omit<FolderPersonRecord, "folderId" | "updatedAt" | "photoDataUrl" | "photoPath">,
): Promise<void> {
  if (!patientFoldersEnabled()) return;
  const { isPatientPhotoDataUrl } = await import("@/lib/patient-photo");
  if (!isPatientPhotoDataUrl(dataUrl)) return;
  const { uploadPatientPhoto } = await import("@/lib/patient-photo-storage");
  const photoPath = await uploadPatientPhoto(folderId, dataUrl);
  await saveFolderPerson(folderId, { ...person, photoDataUrl: dataUrl, ...(photoPath ? { photoPath } : {}) });
}

registerFolderPersonOverlay(installFolderPersonOverlay);
setFolderCloudCacheListener(() => {
  if (patientFoldersEnabled()) installFolderPersonOverlay();
});
