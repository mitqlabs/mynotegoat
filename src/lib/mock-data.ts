import { normalizeMaritalStatus, type MaritalStatus } from "@/lib/marital-status";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { splitPersonPatch } from "@/lib/patient-folder-guard";
import { caseNumberStampFor } from "@/lib/case-number";
import { loadOfficeSettings } from "@/lib/office-settings";
import { complianceLabel, loadComplianceOptions, normalizeCompliance, type ComplianceField } from "@/lib/compliance";
export { maritalStatusOptions, type MaritalStatus } from "@/lib/marital-status";

export type CaseStatus =
  | "Active"
  | "Discharged"
  | "Ready To Submit"
  | "Submitted"
  | "Dropped"
  | "Paid";

export type PatientPriority = "Normal" | "MRI Due" | "No Recent Update";

export type PatientMatrixField =
  | "contact"
  | "initialExam"
  | "lien"
  | "priorCare"
  | "xraySent"
  | "xrayDone"
  | "xrayReceived"
  | "xrayReviewed"
  | "xrayFindings"
  | "reExam1"
  | "mriSent"
  | "mriScheduled"
  | "mriDone"
  | "mriReceived"
  | "mriReviewed"
  | "mriCtFindings"
  | "specialistSent"
  | "specialistScheduled"
  | "specialistReport"
  | "specialistRecommendations"
  | "reExam2"
  | "reExam3"
  | "discharge"
  | "rbSent"
  | "redReqSigned"
  | "billed"
  | "initialToDischarge"
  | "dischargeToRb"
  | "paidDate"
  | "rbToPaid"
  | "redReqSignedToPaid"
  | "paidAmount"
  | "billPercent"
  | "notes"
  | "review"
  /** Source G.O.A.T. Mail message id, so the same email cannot add a second chart. */
  | "goatMailMessageId"
  // Stamped on a NEW patient only when the office uses a custom case number format.
  | "caseNumberFormat"
  | "caseSeq"
  // Extra dates of injury (a second accident during care): ISO dates, comma-separated (lib/additional-dois).
  | "additionalDois";

export interface PatientRecord {
  id: string;
  fullName: string;
  dob: string;
  sex?: "Male" | "Female" | "Other";
  /** Blank (undefined) for patients saved before this field; "Other" is legacy. */
  maritalStatus?: MaritalStatus;
  phone: string;
  email?: string;
  address?: string;
  attorney: string;
  caseStatus: CaseStatus;
  dateOfLoss: string;
  lastUpdate: string;
  /**
   * When this case row was added (patients.created_at). Read-only display
   * field used to pick the latest-case phone on a folder. Never written back.
   */
  createdAt?: string;
  priority: PatientPriority;
  matrix?: Partial<Record<PatientMatrixField, string>>;
  relatedCases?: { patientId: string; fullName: string; dateOfLoss: string }[];
  xrayReferrals?: unknown[];
  mriReferrals?: unknown[];
  specialistReferrals?: unknown[];
  alerts?: string[];
  /** Soft-delete flag — patient is hidden but recoverable */
  deleted?: boolean;
  /** ISO timestamp of when the patient was soft-deleted */
  deletedAt?: string;
  /** Cash patient (no attorney / injury / case-number workflow). PI patient when false/undefined. */
  isCashPatient?: boolean;
  /** Which office location this patient treats at (OfficeLocation.id). Multi-location only. */
  locationId?: string;
  /**
   * This patient has asked not to get appointment text reminders — set from
   * their file, or by them replying STOP once texting is automated. Absent
   * means they still get them.
   */
  textRemindersOff?: boolean;
  /**
   * Older rows may still have this set from when a chart could be forced
   * onto the Patient List. The lists no longer read it. New Patient Intake
   * is decided at display time (attorney, plus an Initial Exam date or a
   * booked New Patient visit). Persisted on patients.on_patient_list.
   */
  onPatientList?: boolean;
  /**
   * Optional Compliance (New Patient / Yes / No / DNS ATM / Non-Compliant),
   * shown only when the office turns the Compliance column on. Absent = never
   * set; "" = cleared. Stored in patients.compliance.
   */
  compliance?: ComplianceField;
}

export interface CashPaymentEntry {
  id: string;
  date: string; // US format MM/DD/YYYY
  amount: number;
  /** Optional discount as a percent of that visit's owed (10 means 10% off).
   *  The Payments table can also be typed as the dollar amount the patient
   *  should pay; that is converted to this same percent before save.
   *  Defaults to 0 / undefined when there is no discount. */
  discount?: number;
  /** Optional link back to the encounter this payment was applied to.
   *  When set, the cash-payments table auto-renders the row beside
   *  the encounter's owed total (sum of unitPrice × units) so the
   *  user can see what was billed vs. paid for that visit at a glance.
   *  Manually-added payments (e.g. a credit on account) leave this
   *  empty and render as their own row. */
  encounterId?: string;
  paymentType: "Cash" | "Venmo" | "Zelle" | "Cash App" | "Credit Card" | "Check" | "Other";
  note?: string;
  createdAt: string;
  /** When this row was last edited. The boot sync merges cash payments by id
   *  and keeps the newer copy; without this stamp an edit tied with the older
   *  cloud copy (same createdAt) and the cloud copy won, undoing the edit. */
  updatedAt?: string;
}

export interface AppointmentRecord {
  id: string;
  patientId: string;
  patientName: string;
  provider: string;
  appointmentType: string;
  start: string;
  durationMin: number;
  status: "Scheduled" | "Checked In" | "Seen";
  color: "blue" | "pink" | "orange";
}

export interface EncounterRecord {
  id: string;
  patientId: string;
  patientName: string;
  encounterDate: string;
  provider: string;
  appointmentType: string;
  signed: boolean;
  diagnosesCount: number;
  chargesCount: number;
}

/** Fixed top-level contact categories. These are non-negotiable — every
 *  contact must be exactly one of these. Users can attach an optional
 *  subCategory (e.g. "Pain Management" under "Specialist") which they
 *  manage in Settings → Contact Categories. */
export type ContactCategory =
  | "Attorney"
  | "Imaging Center"
  | "Specialist"
  | "Acute Care"
  | "Insurance Agent";

export const CONTACT_CATEGORIES: ContactCategory[] = [
  "Attorney",
  "Imaging Center",
  "Specialist",
  "Acute Care",
  // Marketed to like attorneys are. The sub-category holds the carrier —
  // State Farm, Allstate — so one agent is filed under their company.
  "Insurance Agent",
];

export interface ContactEmail {
  /** Optional person's name for this address, e.g. "Jason". */
  name: string;
  /** Optional role/label for this address, e.g. "Paralegal". */
  label: string;
  email: string;
  /** The contact's main email (exactly one; stored first). */
  main?: boolean;
}

export interface ContactRecord {
  id: string;
  name: string;
  category: ContactCategory;
  /** Optional user-defined sub-category (e.g. "Orthopedic" under Specialist). */
  subCategory?: string;
  phone: string;
  /** Primary email — kept in sync with emails[0] for backward compatibility. */
  email: string;
  /** Zero or more labeled emails (e.g. Paralegal, Jason). */
  emails?: ContactEmail[];
  fax?: string;
  address?: string;
}

export interface ChargeRecord {
  id: string;
  encounterDate: string;
  patientName: string;
  procedureCode: string;
  description: string;
  units: number;
  billed: number;
  paid: number;
}

export interface ImagingEventRecord {
  id: string;
  patientId: string;
  facility: string;
  type: "X-Ray" | "MRI";
  quantity?: number;
}

export interface CaseTimelineMetricRecord {
  patientId: string;
  initialToDischargeDays?: number;
  dischargeToRbDays?: number;
  rbToPaidDays?: number;
}

export const dashboardStats = [
  { label: "Total Active Cases", value: "0" },
  { label: "Ready To Submit", value: "0" },
  { label: "Today Appointments", value: "0" },
  { label: "Avg Days Initial To Discharge", value: "0.0" },
];

const seedPatients: PatientRecord[] = [];

export const PATIENTS_STORAGE_KEY = "casemate.patients.v2";

const matrixFieldList: PatientMatrixField[] = [
  "contact",
  "initialExam",
  "lien",
  "priorCare",
  "xraySent",
  "xrayDone",
  "xrayReceived",
  "xrayReviewed",
  "xrayFindings",
  "reExam1",
  "mriSent",
  "mriScheduled",
  "mriDone",
  "mriReceived",
  "mriReviewed",
  "mriCtFindings",
  "specialistSent",
  "specialistScheduled",
  "specialistReport",
  "specialistRecommendations",
  "reExam2",
  "reExam3",
  "discharge",
  "rbSent",
  "redReqSigned",
  "billed",
  "initialToDischarge",
  "dischargeToRb",
  "paidDate",
  "rbToPaid",
  "redReqSignedToPaid",
  "paidAmount",
  "billPercent",
  "notes",
  "review",
  "goatMailMessageId",
  "caseNumberFormat",
  "additionalDois",
  "caseSeq",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value: unknown) {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value.toString();
  }
  return "";
}

function toIsoDate(value: unknown) {
  const raw = cleanString(value);
  if (!raw) {
    return "";
  }
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const usMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (usMatch) {
    const year = usMatch[3].length === 2 ? `20${usMatch[3]}` : usMatch[3];
    return `${year}-${usMatch[1].padStart(2, "0")}-${usMatch[2].padStart(2, "0")}`;
  }
  return "";
}

function normalizeCaseStatus(value: unknown): CaseStatus {
  const normalized = cleanString(value).toLowerCase();
  if (normalized === "discharged") {
    return "Discharged";
  }
  if (normalized === "ready to submit" || normalized === "readytosubmit") {
    return "Ready To Submit";
  }
  if (normalized === "submitted") {
    return "Submitted";
  }
  if (normalized === "dropped") {
    return "Dropped";
  }
  if (normalized === "paid") {
    return "Paid";
  }
  return "Active";
}

function normalizePriority(value: unknown): PatientPriority {
  const normalized = cleanString(value).toLowerCase();
  if (normalized === "mri due") {
    return "MRI Due";
  }
  if (normalized === "no recent update") {
    return "No Recent Update";
  }
  return "Normal";
}

function normalizeSex(value: unknown): PatientRecord["sex"] | undefined {
  const normalized = cleanString(value).toLowerCase();
  if (normalized === "male") {
    return "Male";
  }
  if (normalized === "female") {
    return "Female";
  }
  if (normalized === "other") {
    return "Other";
  }
  return undefined;
}


function normalizeMatrix(rawValue: unknown): Partial<Record<PatientMatrixField, string>> | undefined {
  if (!isRecord(rawValue)) {
    return undefined;
  }

  const matrix: Partial<Record<PatientMatrixField, string>> = {};
  matrixFieldList.forEach((field) => {
    const value = cleanString(rawValue[field]);
    if (!value) {
      return;
    }
    matrix[field] = value;
  });

  return Object.keys(matrix).length > 0 ? matrix : undefined;
}

function normalizePatientRecord(value: unknown, index: number): PatientRecord | null {
  if (!isRecord(value)) {
    return null;
  }

  const firstName = cleanString(value.firstName);
  const lastName = cleanString(value.lastName);
  const composedName = [lastName, firstName].filter(Boolean).join(", ");
  const fullName = cleanString(value.fullName) || cleanString(value.patientName) || cleanString(value.name) || composedName;
  if (!fullName) {
    return null;
  }

  const fallbackDate = new Date().toISOString().slice(0, 10);
  // A patient added before their case details (quick add from a text) saves
  // dateOfLoss: "" on purpose; keep it blank rather than inventing today.
  const blankDoiOnPurpose = value.dateOfLoss === "" && !cleanString(value.dateOfInjury);
  const dateOfLoss = blankDoiOnPurpose ? "" : toIsoDate(value.dateOfLoss) || toIsoDate(value.dateOfInjury) || fallbackDate;
  const lastUpdate = toIsoDate(value.lastUpdate) || toIsoDate(value.updatedAt) || dateOfLoss || fallbackDate;
  const id = cleanString(value.id) || cleanString(value.patientId) || `PT-IMP-${String(index + 1).padStart(4, "0")}`;

  return {
    id,
    fullName,
    dob: toIsoDate(value.dob) || toIsoDate(value.dateOfBirth),
    sex: normalizeSex(value.sex),
    maritalStatus: normalizeMaritalStatus(value.maritalStatus),
    phone: cleanString(value.phone) || cleanString(value.phoneNumber) || "-",
    email: cleanString(value.email),
    address: cleanString(value.address),
    attorney: cleanString(value.attorney) || cleanString(value.attorneyName) || "Self",
    caseStatus: normalizeCaseStatus(value.caseStatus ?? value.status),
    dateOfLoss,
    lastUpdate,
    createdAt: cleanString(value.createdAt) || cleanString(value.created_at) || undefined,
    priority: normalizePriority(value.priority),
    matrix: normalizeMatrix(value.matrix),
    relatedCases: Array.isArray(value.relatedCases) ? value.relatedCases : undefined,
    xrayReferrals: Array.isArray(value.xrayReferrals) ? value.xrayReferrals : undefined,
    mriReferrals: Array.isArray(value.mriReferrals) ? value.mriReferrals : undefined,
    specialistReferrals: Array.isArray(value.specialistReferrals) ? value.specialistReferrals : undefined,
    locationId: cleanString(value.locationId) || undefined,
    textRemindersOff: value.textRemindersOff === true ? true : undefined,
    onPatientList: value.onPatientList === true ? true : undefined,
    compliance: normalizeCompliance(value.compliance) ?? (value.compliance === "" ? "" : undefined),
  };
}

function loadPatientsFromStorage(): PatientRecord[] | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(PATIENTS_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as unknown;
    const candidateRows = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.patients)
        ? parsed.patients
        : null;

    if (!candidateRows) {
      return null;
    }

    return candidateRows
      .map((entry, index) => normalizePatientRecord(entry, index))
      .filter((entry): entry is PatientRecord => Boolean(entry));
  } catch {
    return null;
  }
}

/**
 * Another browser tab wrote the patients cache. Re-read it into this tab's
 * in-memory list (no cloud write) so open pages show the other tab's save.
 */
export function reloadPatientsFromOtherTab(): void {
  const stored = loadPatientsFromStorage();
  if (stored === null) return;
  patients.splice(0, patients.length, ...stored);
}

function loadPatients(): PatientRecord[] {
  const stored = loadPatientsFromStorage();
  if (stored !== null) {
    return stored;
  }
  return [];
}

export const patients: PatientRecord[] = loadPatients();

export const contacts: ContactRecord[] = [];

export const appointments: AppointmentRecord[] = [];

export const encounters: EncounterRecord[] = [];

export const charges: ChargeRecord[] = [];

export const imagingEvents: ImagingEventRecord[] = [];

export const caseTimelineMetrics: CaseTimelineMetricRecord[] = [];

export const soapMacroButtons = {
  subjective: ["Headaches", "Cervical", "Thoracic", "Lumbar", "Pain Scale"],
  objective: ["MVC HX", "Vitals", "Cervical", "Lumbar/Hip", "Gap In Care"],
  assessment: ["Improving", "Plateau", "Needs MRI", "Needs Specialist"],
  plan: ["CMT 1-2", "EMS", "Re-Exam 2 Weeks", "Referral to Specialist"],
};

export const statusOptions: CaseStatus[] = [
  "Active",
  "Discharged",
  "Ready To Submit",
  "Submitted",
  "Dropped",
  "Paid",
];

export function getPatientById(patientId: string) {
  return patients.find((patient) => patient.id === patientId);
}

export function getEncountersByPatientId(patientId: string) {
  return encounters.filter((encounter) => encounter.patientId === patientId);
}

let lastPatientsPersist: Promise<void> = Promise.resolve();
let lastPersonSave: Promise<{ cloudOk: boolean }> = Promise.resolve({ cloudOk: true });

function persistPatients(nextPatients: PatientRecord[]): Promise<void> {
  const previousById = new Map(patients.map((entry) => [entry.id, entry]));
  patients.splice(0, patients.length, ...nextPatients);
  if (typeof window === "undefined") {
    lastPatientsPersist = Promise.resolve();
    return lastPatientsPersist;
  }
  // The cloud is the record; localStorage is a cache. A full browser store
  // (QuotaExceededError) used to throw here, before the dual-write below, so
  // the patient change never reached the cloud. Same fix as encounter notes.
  try {
    window.localStorage.setItem(PATIENTS_STORAGE_KEY, JSON.stringify(nextPatients));
  } catch (err) {
    console.error("[patients] localStorage write failed (cloud save continues):", err);
  }

  // Phase-1 cloud-as-truth dual-write. Only fires when the `patients` feature
  // flag is on. Diff-based: only changed rows get upserted, vanished rows get
  // deleted. The dual-write reports its own per-op failures via
  // reportCloudWriteError. The `.catch` here routes any error that ESCAPED
  // the dual-write's internal reporting (e.g. a module import failing before
  // the helper even runs) into the same reporter so the user still sees the
  // red pill — no silent swallowing.
  const pending = dualWritePatientsToCloud(nextPatients, previousById);
  lastPatientsPersist = pending.then(
    () => undefined,
    (err) => {
      void import("@/lib/storage-sync-interceptor").then(({ reportCloudWriteError }) => {
        reportCloudWriteError("patients dual-write (pre-run)", err);
      });
      throw err;
    },
  );
  void lastPatientsPersist.catch(() => undefined);
  return lastPatientsPersist;
}

async function dualWritePatientsToCloud(
  nextPatients: PatientRecord[],
  previousById: Map<string, PatientRecord>,
): Promise<void> {
  // Lazy-imported to avoid pulling Supabase into modules that don't need it
  // and to avoid a circular dependency between mock-data and patients-cloud.
  const [
    { isCloudEntityEnabled },
    { upsertPatientToTable, deletePatientFromTable },
    { reportCloudWriteError, reportCloudWriteStart, reportCloudWriteSuccess },
    { runBatched },
  ] = await Promise.all([
    import("@/lib/feature-flags"),
    import("@/lib/patients-cloud"),
    import("@/lib/storage-sync-interceptor"),
    import("@/lib/cloud-auth"),
  ]);
  if (!isCloudEntityEnabled("patients")) {
    return;
  }

  const nextById = new Map(nextPatients.map((entry) => [entry.id, entry]));
  // Collect task factories (thunks) so the batched runner can pace them
  // instead of firing everything simultaneously.
  const ops: Array<() => Promise<unknown>> = [];

  // Patient delta plan:
  //   - Brand-new non-deleted patient → upsert
  //   - Existing non-deleted patient that changed → upsert
  //   - Patient whose `deleted` flag just flipped to true → DELETE from cloud
  //     (the patients table has no `deleted` column, so the cloud row
  //      going away IS the soft-delete. Local still has the row marked
  //      deleted so it appears in Trash; cross-device pulls see it gone.
  //      Restore below re-upserts it.)
  //   - Patient whose `deleted` flag just flipped to false (restore) → upsert
  //   - Patient that vanished from the array entirely → delete (permanent)
  for (const patient of nextPatients) {
    const previous = previousById.get(patient.id);
    const isDeletedNow = patient.deleted === true;
    const wasDeletedBefore = previous?.deleted === true;

    if (!previous) {
      // Brand new — only sync if not already in the trash bucket.
      if (!isDeletedNow) ops.push(() => upsertPatientToTable(patient));
      continue;
    }

    if (isDeletedNow && !wasDeletedBefore) {
      // Just soft-deleted — wipe the cloud row so it doesn't resurrect on
      // next boot / next device.
      ops.push(() => deletePatientFromTable(patient.id));
      continue;
    }

    if (isDeletedNow && wasDeletedBefore) {
      // Still in trash — cloud already doesn't have a row, nothing to do.
      continue;
    }

    // Non-deleted in both states OR restore (was deleted, now not).
    if (JSON.stringify(previous) !== JSON.stringify(patient)) {
      ops.push(() => upsertPatientToTable(patient));
    }
  }

  // Patients that vanished from the array entirely (permanent delete). Also
  // handles patients that were never in the array to begin with — no-op.
  for (const [previousId, previous] of previousById) {
    if (!nextById.has(previousId)) {
      // If the patient was already soft-deleted, its cloud row is already
      // gone. Still issue the delete to make permanent delete idempotent.
      void previous;
      ops.push(() => deletePatientFromTable(previousId));
    }
  }

  if (ops.length === 0) return;

  const results = await runBatched(ops, 4);
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failures.length === 0) return;

  // Every op already reported itself — aggregate for any caller that wants
  // a single pass/fail signal, and re-throw so the caller knows.
  const aggregate = new Error(
    `[mock-data] ${failures.length} of ${ops.length} patient cloud op(s) failed — ` +
      `first reason: ${failures[0].reason instanceof Error ? failures[0].reason.message : String(failures[0].reason)}`,
  );
  reportCloudWriteError("patients dual-write", aggregate);
  throw aggregate;
}

/**
 * Replace the in-memory + legacy-blob patient cache with a fresh list from
 * the cloud table. Called by the bootstrap when the `patients` feature flag
 * is on. Does NOT trigger a dual-write — this is a one-way pull from the
 * authoritative source. Pauses the storage-sync interceptor for the duration
 * so the localStorage write does not get pushed to the legacy blob row.
 */
export function replacePatientsFromCloud(nextPatients: PatientRecord[]) {
  // Preserve locally-soft-deleted patients that aren't in the cloud
  // snapshot. The cloud table has no `deleted` column — a soft-delete is
  // represented as "row gone from cloud + still present in local with
  // deleted:true". Without this preservation, every page refresh would
  // wipe the Trash tab because the cloud pull wouldn't include those
  // rows. Cross-device behavior stays right too: if the user
  // permanent-deletes on another device, the row never comes back to
  // cloud, and our local trash copy is still restorable from THIS
  // device until the user empties trash here.
  const cloudIds = new Set(nextPatients.map((p) => p.id));
  const localTrash = patients.filter((p) => p.deleted === true && !cloudIds.has(p.id));
  const merged = [...nextPatients, ...localTrash];
  patients.splice(0, patients.length, ...merged);
  if (typeof window === "undefined") {
    return;
  }
  // Let screens that read the module-level list (Schedule) re-derive from it.
  void import("@/lib/local-sync").then((m) => m.notifyChange(PATIENTS_STORAGE_KEY));
  try {
    window.localStorage.setItem(PATIENTS_STORAGE_KEY, JSON.stringify(merged));
  } catch (err) {
    // In-memory `patients` (above) already holds the cloud copy.
    console.error("[patients] localStorage write failed during cloud reload:", err);
  }
}

function createPatientId() {
  return `PT-${Date.now()}-${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, "0")}`;
}

function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type CreatePatientDraft = {
  firstName: string;
  lastName: string;
  attorney?: string;
  dob?: string;
  sex?: PatientRecord["sex"];
  maritalStatus?: PatientRecord["maritalStatus"];
  dateOfLoss: string;
  initialExam?: string;
  phone?: string;
  email?: string;
  address?: string;
  caseStatus?: CaseStatus;
  lienStatus?: string;
  priorCare?: string;
  notes?: string;
  isCashPatient?: boolean;
  locationId?: string;
};

/**
 * Activity Log hook for patient changes. Lazy-imported so this data module
 * doesn't pull the Supabase/auth chain in at load (and can't form an import
 * cycle through office settings).
 */
function logPatientActivity(entry: {
  action: string;
  summary: string;
  patient: PatientRecord;
  details?: Record<string, unknown>;
}) {
  if (typeof window === "undefined") return;
  void import("@/lib/activity-log").then(({ logActivity }) =>
    logActivity({
      category: "patients",
      action: entry.action,
      summary: entry.summary,
      patientId: entry.patient.id,
      patientName: entry.patient.fullName,
      details: entry.details,
    }),
  );
}

export function createPatientRecord(draft: CreatePatientDraft): PatientRecord | null {
  const firstName = cleanString(draft.firstName);
  const lastName = cleanString(draft.lastName);
  if (!firstName || !lastName) {
    return null;
  }

  const fullName = `${lastName}, ${firstName}`;
  const isCashPatient = draft.isCashPatient === true;
  // A new cash case does not get an invented date of injury. Existing cash
  // rows keep whatever date they already have. A PI patient can be added
  // before the case details are known: the Date Of Injury stays blank.
  const dateOfLoss = toIsoDate(draft.dateOfLoss) || "";
  const dob = toIsoDate(draft.dob);
  const matrix: Partial<Record<PatientMatrixField, string>> = {};
  const phone = cleanString(draft.phone) || "-";
  const initialExam = cleanString(draft.initialExam);
  const lienStatus = cleanString(draft.lienStatus);
  const priorCare = cleanString(draft.priorCare);
  const notes = cleanString(draft.notes);

  if (phone && phone !== "-") {
    matrix.contact = phone;
  }
  if (initialExam) {
    matrix.initialExam = initialExam;
  }
  if (lienStatus) {
    matrix.lien = lienStatus;
  }
  if (priorCare) {
    matrix.priorCare = priorCare;
  }
  if (notes) {
    matrix.notes = notes;
  }

  // A custom case number format applies to this new patient only; stamp it (and the
  // counter) so a later format change never renames an existing case.
  const stamp = caseNumberStampFor(
    loadOfficeSettings().caseNumberFormat,
    patients.map((existing) => existing.matrix?.caseSeq),
  );
  if (stamp.caseNumberFormat) matrix.caseNumberFormat = stamp.caseNumberFormat;
  if (stamp.caseSeq) matrix.caseSeq = stamp.caseSeq;

  const nextPatient: PatientRecord = {
    id: createPatientId(),
    fullName,
    dob,
    sex: draft.sex || undefined,
    maritalStatus: draft.maritalStatus || undefined,
    phone,
    email: cleanString(draft.email),
    address: cleanString(draft.address),
    attorney: isCashPatient ? cleanString(draft.attorney) : cleanString(draft.attorney) || "Self",
    caseStatus: draft.caseStatus ?? "Active",
    dateOfLoss,
    lastUpdate: getTodayIsoDate(),
    createdAt: new Date().toISOString(),
    priority: "Normal",
    matrix: Object.keys(matrix).length > 0 ? matrix : undefined,
    isCashPatient: isCashPatient || undefined,
    locationId: cleanString(draft.locationId) || undefined,
  };

  persistPatients([nextPatient, ...patients]);
  logPatientActivity({ action: "patient.created", summary: "Created patient", patient: nextPatient });
  return nextPatient;
}

export type UpdatePatientRecordPatch = Partial<
  Pick<
    PatientRecord,
    "fullName" | "dob" | "sex" | "maritalStatus" | "phone" | "email" | "address" | "attorney" | "caseStatus" | "dateOfLoss" | "lastUpdate" | "priority" | "relatedCases" | "xrayReferrals" | "mriReferrals" | "specialistReferrals" | "alerts" | "isCashPatient" | "locationId" | "textRemindersOff" | "compliance" | "onPatientList"
  > & {
    matrix: Partial<Record<PatientMatrixField, string>>;
  }
>;

export function updatePatientRecordById(patientId: string, patch: UpdatePatientRecordPatch) {
  const normalizedPatientId = cleanString(patientId);
  if (!normalizedPatientId) {
    return null;
  }

  const existingPatient = patients.find((entry) => entry.id === normalizedPatientId);
  if (!existingPatient) {
    return null;
  }

  // Folder preview: person fields are saved on the patient folder, not copied
  // onto this case row. With the switch off, splitPersonPatch returns the
  // patch unchanged.
  if (patientFoldersEnabled()) {
    const split = splitPersonPatch(patch);
    if (split.hasPerson) {
      const person = split.person;
      lastPersonSave = import("@/lib/patient-folder-runtime").then((mod) =>
        mod.savePersonForCase(normalizedPatientId, {
          fullName: typeof person.fullName === "string" ? person.fullName : existingPatient.fullName,
          dob: typeof person.dob === "string" ? person.dob : existingPatient.dob,
          phone: typeof person.phone === "string" ? person.phone : existingPatient.phone,
          email: typeof person.email === "string" ? person.email : (existingPatient.email ?? ""),
          address: typeof person.address === "string" ? person.address : (existingPatient.address ?? ""),
          sex: typeof person.sex === "string" ? person.sex : (existingPatient.sex ?? ""),
          maritalStatus: typeof person.maritalStatus === "string" ? person.maritalStatus : (existingPatient.maritalStatus ?? ""),
          alerts: Array.isArray(person.alerts) ? person.alerts.filter((item): item is string => typeof item === "string") : (existingPatient.alerts ?? []),
        }),
      );
      if (Object.keys(split.casePatch).length === 0) return existingPatient;
      patch = split.casePatch as UpdatePatientRecordPatch;
    }
  }

  const nextPatient: PatientRecord = {
    ...existingPatient,
    ...patch,
    matrix: patch.matrix
      ? {
          ...(existingPatient.matrix ?? {}),
          ...patch.matrix,
        }
      : existingPatient.matrix,
  };

  const nextPatients = patients.map((entry) => (entry.id === normalizedPatientId ? nextPatient : entry));
  persistPatients(nextPatients);
  // Open patient pages (and other views) pick up the change — e.g. G.O.A.T. marking a case paid.
  if (typeof window !== "undefined") void import("@/lib/local-sync").then((m) => m.notifyChange(PATIENTS_STORAGE_KEY));
  if (patch.caseStatus !== undefined && patch.caseStatus !== existingPatient.caseStatus) {
    logPatientActivity({
      action: "patient.case_status",
      summary: `Case status: ${existingPatient.caseStatus} → ${patch.caseStatus}`,
      patient: nextPatient,
      details: { from: existingPatient.caseStatus, to: patch.caseStatus },
    });
  }
  if (patch.compliance !== undefined && (patch.compliance || "") !== (existingPatient.compliance || "")) {
    logPatientActivity({
      action: "patient.compliance",
      summary: `Compliance: ${complianceLabel(existingPatient.compliance, loadComplianceOptions()) || "not set"} → ${complianceLabel(patch.compliance, loadComplianceOptions()) || "not set"}`,
      patient: nextPatient,
      details: { from: existingPatient.compliance || "", to: patch.compliance || "" },
    });
  }
  if (patch.matrix && "review" in patch.matrix) {
    // Compare normalised so a legacy "REQUESTED" re-saved as "Requested" (or
    // blank saved as "Request") isn't reported as a change.
    const norm = (v: string | undefined) => {
      const x = (v ?? "").trim().toLowerCase();
      return x === "" || x === "not requested" ? "request" : x;
    };
    const before = existingPatient.matrix?.review ?? "";
    const after = patch.matrix.review ?? "";
    if (norm(before) !== norm(after)) {
      logPatientActivity({
        action: "patient.review",
        summary: `Review: ${before || "Request"} → ${after}`,
        patient: nextPatient,
        details: { from: before, to: after },
      });
    }
  }
  return nextPatient;
}

/**
 * Bulk rename of a lien option across every patient record. Used by
 * Settings → Lien Options when the user renames an option (e.g.
 * "Not Sent" → "Pending"); without this the option list updates but
 * existing patient rows still show the old label until the user
 * manually re-picks it from the dropdown for each patient.
 *
 * Match is case-insensitive on the trimmed lien field. Returns the
 * count of patients touched so the caller can surface a toast like
 * "Renamed 47 patient lien values".
 */
/**
 * Statistics Male/Female and No DOB saves. Same fields as the patient file
 * (the folder person when folders are on, otherwise the case row). Waits
 * until the cloud write finishes so the caller can show a check only after
 * the save is confirmed.
 */
export async function savePatientDemographicsById(
  patientId: string,
  patch: { sex?: PatientRecord["sex"]; dob?: string },
): Promise<boolean> {
  const personSave = lastPersonSave;
  const updated = updatePatientRecordById(patientId, {
    ...patch,
    lastUpdate: getTodayIsoDate(),
  });
  if (!updated) return false;
  try {
    if (patientFoldersEnabled()) {
      const started = lastPersonSave !== personSave ? lastPersonSave : personSave;
      const result = await started;
      return result.cloudOk;
    }
    await lastPatientsPersist;
    return true;
  } catch {
    return false;
  }
}

export function renameLienOnAllPatients(oldName: string, newName: string): number {
  const oldNorm = oldName.trim().toLowerCase();
  const newClean = newName.trim();
  if (!oldNorm || !newClean || oldNorm === newClean.toLowerCase()) {
    return 0;
  }
  let touched = 0;
  const nextPatients = patients.map((entry) => {
    const currentLien = (entry.matrix?.lien ?? "").trim();
    if (!currentLien || currentLien.toLowerCase() !== oldNorm) {
      return entry;
    }
    touched += 1;
    return {
      ...entry,
      matrix: { ...(entry.matrix ?? {}), lien: newClean },
    };
  });
  if (touched > 0) {
    persistPatients(nextPatients);
  }
  return touched;
}

/**
 * Same shape as renameLienOnAllPatients but for the "Review?" field.
 * Touches matrix.review when a Review option is renamed in Settings,
 * so historical patients carry the new label instead of going stale.
 */
export function renameReviewOnAllPatients(oldName: string, newName: string): number {
  const oldNorm = oldName.trim().toLowerCase();
  const newClean = newName.trim();
  if (!oldNorm || !newClean || oldNorm === newClean.toLowerCase()) {
    return 0;
  }
  let touched = 0;
  const nextPatients = patients.map((entry) => {
    const currentReview = (entry.matrix?.review ?? "").trim();
    if (!currentReview || currentReview.toLowerCase() !== oldNorm) {
      return entry;
    }
    touched += 1;
    return {
      ...entry,
      matrix: { ...(entry.matrix ?? {}), review: newClean },
    };
  });
  if (touched > 0) {
    persistPatients(nextPatients);
  }
  return touched;
}

export function deletePatientRecord(patientId: string): boolean {
  const normalizedPatientId = cleanString(patientId);
  if (!normalizedPatientId) {
    return false;
  }
  const index = patients.findIndex((entry) => entry.id === normalizedPatientId);
  if (index === -1) {
    return false;
  }
  // Soft-delete: mark as deleted instead of removing
  const nextPatients = patients.map((entry) =>
    entry.id === normalizedPatientId
      ? { ...entry, deleted: true, deletedAt: new Date().toISOString() }
      : entry,
  );
  persistPatients(nextPatients);
  logPatientActivity({ action: "patient.deleted", summary: "Deleted patient (moved to deleted patients)", patient: patients[index] });
  return true;
}

export function restorePatientRecord(patientId: string): boolean {
  const normalizedPatientId = cleanString(patientId);
  if (!normalizedPatientId) return false;
  const patient = patients.find((entry) => entry.id === normalizedPatientId);
  if (!patient || !patient.deleted) return false;
  const nextPatients = patients.map((entry) =>
    entry.id === normalizedPatientId
      ? { ...entry, deleted: undefined, deletedAt: undefined }
      : entry,
  );
  persistPatients(nextPatients);
  logPatientActivity({ action: "patient.restored", summary: "Restored deleted patient", patient });
  return true;
}

export function permanentlyDeletePatientRecord(patientId: string): boolean {
  const normalizedPatientId = cleanString(patientId);
  if (!normalizedPatientId) return false;
  const index = patients.findIndex((entry) => entry.id === normalizedPatientId);
  if (index === -1) return false;
  const removed = patients[index];
  const nextPatients = patients.filter((entry) => entry.id !== normalizedPatientId);
  persistPatients(nextPatients);
  logPatientActivity({ action: "patient.permanently_deleted", summary: "Permanently deleted patient", patient: removed });
  return true;
}

export function getDeletedPatients(): PatientRecord[] {
  return patients.filter((p) => p.deleted === true);
}

/**
 * Sync related cases bidirectionally across all members of a group.
 * When patient A links to B and C, this ensures B also links to A+C, and C links to A+B.
 */
export function syncRelatedCasesGroup(sourcePatientId: string, relatedIds: string[]) {
  // Source's list becomes exactly `relatedIds` (handles add + reorder
  // from the source's perspective). Every patient on that list gets
  // the source added to THEIR list if they don't already have it.
  //
  // Crucially: we never overwrite another patient's existing related
  // list — we only ever ADD the source link. The old "rebuild
  // everyone's list from groupIds" approach nuked any prior
  // relationship the linked patients had to someone outside the group
  // (Jane had Mike, John adds Jane, Mike got dropped from Jane).
  // Simple bidirectional ↔ link, transitive grouping is out.
  const source = patients.find((p) => p.id === sourcePatientId);
  if (!source) return;

  const patientMap = new Map(patients.map((p) => [p.id, p]));

  const nextPatients = patients.map((p) => {
    if (p.id === sourcePatientId) {
      // Source: replace list with the new full set.
      const related = relatedIds
        .map((id) => {
          const other = patientMap.get(id);
          return other
            ? { patientId: other.id, fullName: other.fullName, dateOfLoss: other.dateOfLoss }
            : null;
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      return { ...p, relatedCases: related.length > 0 ? related : undefined };
    }

    // Anyone the source links to: make sure source is on their list.
    if (relatedIds.includes(p.id)) {
      const existing = p.relatedCases ?? [];
      if (existing.some((e) => e.patientId === sourcePatientId)) {
        return p;
      }
      return {
        ...p,
        relatedCases: [
          ...existing,
          {
            patientId: source.id,
            fullName: source.fullName,
            dateOfLoss: source.dateOfLoss,
          },
        ],
      };
    }

    return p;
  });

  persistPatients(nextPatients);
}

/**
 * Remove a patient from a related cases group.
 * Removes the link in both directions and updates the remaining group.
 */
export function removeFromRelatedCasesGroup(sourcePatientId: string, removePatientId: string) {
  // Just remove the source ↔ target link in both directions. We
  // intentionally don't touch other patients' lists anymore — the
  // old "rebuild every remaining group member" path could clobber
  // unrelated relationships if the group had been built up over time.
  const nextPatients = patients.map((p) => {
    if (p.id === sourcePatientId) {
      const updated = (p.relatedCases ?? []).filter(
        (entry) => entry.patientId !== removePatientId,
      );
      return { ...p, relatedCases: updated.length > 0 ? updated : undefined };
    }
    if (p.id === removePatientId) {
      const updated = (p.relatedCases ?? []).filter(
        (entry) => entry.patientId !== sourcePatientId,
      );
      return { ...p, relatedCases: updated.length > 0 ? updated : undefined };
    }
    return p;
  });

  persistPatients(nextPatients);
}

/**
 * One-time data heal: walk every patient and, for every related-case
 * link they have to a patient B, ensure B also has a reverse link
 * back to A. Idempotent — running it twice in a row is a no-op the
 * second time. Returns the number of patients whose list was modified
 * so a caller can decide whether to surface a "fixed N records" toast.
 *
 * Used to fix legacy data where related-case links were stored
 * one-way (Jane → John but not John → Jane). Triggered on patient
 * page mount so the heal happens silently in the background.
 */
export function healRelatedCaseLinks(): number {
  if (patients.length === 0) return 0;
  const patientMap = new Map(patients.map((p) => [p.id, p]));
  // For each patient, build the set of who CURRENTLY claims them as
  // related. Then make sure each of those reverse links is present
  // on the patient's own list.
  const expectedReverseLinks = new Map<string, Set<string>>();
  for (const a of patients) {
    for (const link of a.relatedCases ?? []) {
      if (!patientMap.has(link.patientId)) continue; // dangling, skip
      const reverseSet = expectedReverseLinks.get(link.patientId) ?? new Set<string>();
      reverseSet.add(a.id);
      expectedReverseLinks.set(link.patientId, reverseSet);
    }
  }

  const updates = new Map<string, NonNullable<PatientRecord["relatedCases"]>>();
  for (const [targetId, expectedSet] of expectedReverseLinks) {
    const target = patientMap.get(targetId);
    if (!target) continue;
    const existingList = target.relatedCases ?? [];
    const existingIds = new Set(existingList.map((e) => e.patientId));
    const missing: typeof existingList = [];
    for (const sourceId of expectedSet) {
      if (existingIds.has(sourceId)) continue;
      const source = patientMap.get(sourceId);
      if (!source) continue;
      missing.push({
        patientId: source.id,
        fullName: source.fullName,
        dateOfLoss: source.dateOfLoss,
      });
    }
    if (missing.length > 0) {
      updates.set(targetId, [...existingList, ...missing]);
    }
  }

  if (updates.size === 0) return 0;

  const nextPatients = patients.map((p) => {
    const next = updates.get(p.id);
    return next ? { ...p, relatedCases: next } : p;
  });
  persistPatients(nextPatients);
  return updates.size;
}
