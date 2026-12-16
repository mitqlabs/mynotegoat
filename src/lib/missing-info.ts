import { parseAddressString } from "@/lib/address-parts";

/**
 * Must-have patient and case fields (Mike, 12/14). ONE shared list, used by the
 * patient page warning, the amber field outlines and the Case List chip.
 * Address 2 is optional and never counts as missing.
 */
export const MISSING_INFO_FIELDS = [
  { key: "lastName", label: "Last Name", scope: "patient" },
  { key: "firstName", label: "First Name", scope: "patient" },
  { key: "dob", label: "DOB", scope: "patient" },
  { key: "phone", label: "Phone", scope: "patient" },
  { key: "sex", label: "Sex", scope: "patient" },
  { key: "maritalStatus", label: "Marital Status", scope: "patient" },
  { key: "address1", label: "Address 1", scope: "patient" },
  { key: "city", label: "City", scope: "patient" },
  { key: "state", label: "State", scope: "patient" },
  { key: "zip", label: "ZIP", scope: "patient" },
  { key: "attorney", label: "Attorney", scope: "case" },
  { key: "initialExam", label: "Initial Exam", scope: "case" },
  { key: "dateOfInjury", label: "Date of Injury", scope: "case" },
] as const;

export type MissingInfoKey = (typeof MISSING_INFO_FIELDS)[number]["key"];

export type MissingInfoInput = {
  lastName?: string | null;
  firstName?: string | null;
  dob?: string | null;
  phone?: string | null;
  sex?: string | null;
  maritalStatus?: string | null;
  /** The stored single-line address; split the same way the address boxes are. */
  address?: string | null;
  attorney?: string | null;
  /** Initial Exam as shown on the page (saved date, or the first New Patient visit). */
  initialExam?: string | null;
  dateOfInjury?: string | null;
  /** Cash cases have no Attorney / Date of Injury, so only patient fields count. */
  isCashPatient?: boolean;
};

const blank = (value: string | null | undefined) => !(value ?? "").trim() || (value ?? "").trim() === "—" || (value ?? "").trim() === "-";

/** Keys of the must-have fields that are still blank, in list order. */
export function missingInfoKeys(input: MissingInfoInput): MissingInfoKey[] {
  const address = parseAddressString(input.address ?? "");
  const missing: Record<MissingInfoKey, boolean> = {
    lastName: blank(input.lastName),
    firstName: blank(input.firstName),
    dob: blank(input.dob),
    phone: blank(input.phone),
    sex: blank(input.sex),
    maritalStatus: blank(input.maritalStatus),
    address1: blank(address.address1),
    city: blank(address.city),
    state: blank(address.state),
    zip: blank(address.zip),
    attorney: blank(input.attorney),
    initialExam: blank(input.initialExam),
    dateOfInjury: blank(input.dateOfInjury),
  };
  return MISSING_INFO_FIELDS.filter(
    (field) => missing[field.key] && !(input.isCashPatient && field.scope === "case"),
  ).map((field) => field.key);
}

/** Labels for the missing fields, e.g. ["Address 1", "City", "ZIP"]. */
export function missingInfoLabels(keys: readonly MissingInfoKey[]): string[] {
  return MISSING_INFO_FIELDS.filter((field) => keys.includes(field.key)).map((field) => field.label);
}

/** Must-have fields still blank on a saved list row (Case List chip). */
export function missingInfoForRecord(
  patient: {
    fullName: string;
    dob?: string;
    phone?: string;
    sex?: string;
    maritalStatus?: string;
    address?: string;
    attorney?: string;
    dateOfLoss?: string;
    isCashPatient?: boolean;
  },
  splitName: (fullName: string) => { firstName: string; lastName: string },
  initialExamShown: string,
): MissingInfoKey[] {
  const { firstName, lastName } = splitName(patient.fullName ?? "");
  return missingInfoKeys({
    lastName,
    firstName,
    dob: patient.dob,
    phone: patient.phone,
    sex: patient.sex,
    maritalStatus: patient.maritalStatus,
    address: patient.address,
    attorney: patient.attorney,
    initialExam: initialExamShown,
    dateOfInjury: patient.dateOfLoss,
    isCashPatient: Boolean(patient.isCashPatient),
  });
}
