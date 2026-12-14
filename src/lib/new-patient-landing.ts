import type { FolderCaseInput } from "@/lib/patient-folders";
import { folderForCase } from "@/lib/patient-folders";

type LandingPatient = {
  id: string;
  fullName: string;
  dob?: string;
  phone?: string;
  email?: string;
  address?: string;
  sex?: string;
  maritalStatus?: string;
  alerts?: string[];
  caseStatus?: string;
  createdAt?: string;
  lastUpdate?: string;
  dateOfLoss?: string;
  deleted?: boolean;
};

/**
 * Where Create Patient goes after saving a new patient. With patient folders
 * on, that is the patient's profile (/patients/pf-...), the same page the case
 * breadcrumb's patient name opens; a patient who matches an existing person
 * (same name + DOB) lands on that person's folder. With folders off, the old
 * destination, the case page. Always carries ?addContact=1 so the
 * "Add to Contacts?" prompt is still offered once.
 */
export function newPatientLandingHref(
  createdId: string,
  allPatients: readonly LandingPatient[],
  foldersOn: boolean,
): string {
  if (!foldersOn || !createdId) return `/patients/${createdId}?addContact=1`;
  const inputs: FolderCaseInput[] = allPatients
    .filter((patient) => !patient.deleted)
    .map((patient) => ({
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
      billed: 0,
      paid: 0,
    }));
  const folderId = folderForCase(createdId, inputs)?.id ?? `pf-${createdId}`;
  return `/patients/${folderId}?addContact=1`;
}
