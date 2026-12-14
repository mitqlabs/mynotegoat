/**
 * Pure row shapes for the patients and schedule_appointments tables, and the
 * record → row conversions. No browser or Supabase code here, so the browser
 * save paths (patients-cloud.ts, appointments-cloud.ts) and the server-side
 * G.O.A.T.+ connector build rows the exact same way.
 */
import type { PatientRecord } from "@/lib/mock-data";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";

/** The person columns a patient folder holds (patient-folder-guard). Null = write the case row's own values. */
export interface FrozenPerson {
  fullName: string;
  dob: string;
  sex: string | null;
  maritalStatus: string | null;
  phone: string;
  email: string | null;
  address: string | null;
  alerts: string[] | null;
}

export interface PatientRow {
  id: string;
  workspace_id: string;
  full_name: string;
  dob: string;
  sex: string | null;
  marital_status: string | null;
  phone: string;
  email: string | null;
  address: string | null;
  attorney: string;
  case_status: string;
  date_of_loss: string;
  last_update: string;
  priority: string;
  matrix: Record<string, string> | null;
  related_cases: PatientRecord["relatedCases"] | null;
  xray_referrals: unknown[] | null;
  mri_referrals: unknown[] | null;
  specialist_referrals: unknown[] | null;
  alerts: string[] | null;
  is_cash_patient: boolean | null;
  location_id: string | null;
  text_reminders_off?: boolean | null;
  compliance?: string | null;
  on_patient_list?: boolean | null;
  created_at?: string;
  updated_at?: string;
}

export function patientRowFrom(patient: PatientRecord, workspaceId: string, frozen: FrozenPerson | null): PatientRow {
  // With the folder switch on, person columns stay as they were on the case
  // row. The folder record holds any edit. With the switch off, frozen is null.
  return {
    id: patient.id,
    workspace_id: workspaceId,
    full_name: frozen ? frozen.fullName : (patient.fullName ?? ""),
    dob: frozen ? frozen.dob : (patient.dob ?? ""),
    sex: frozen ? frozen.sex : (patient.sex ?? null),
    marital_status: frozen ? frozen.maritalStatus : (patient.maritalStatus ?? null),
    phone: frozen ? frozen.phone : (patient.phone ?? ""),
    email: frozen ? frozen.email : (patient.email ?? null),
    address: frozen ? frozen.address : (patient.address ?? null),
    attorney: patient.attorney ?? "",
    case_status: patient.caseStatus ?? "Active",
    date_of_loss: patient.dateOfLoss ?? "",
    last_update: patient.lastUpdate ?? "",
    priority: patient.priority ?? "Normal",
    matrix: patient.matrix ? (patient.matrix as Record<string, string>) : null,
    related_cases: patient.relatedCases ?? null,
    xray_referrals: (patient.xrayReferrals as unknown[] | undefined) ?? null,
    mri_referrals: (patient.mriReferrals as unknown[] | undefined) ?? null,
    specialist_referrals: (patient.specialistReferrals as unknown[] | undefined) ?? null,
    alerts: frozen ? frozen.alerts : (patient.alerts ?? null),
    is_cash_patient: patient.isCashPatient ?? false,
    location_id: patient.locationId ?? null,
    text_reminders_off: patient.textRemindersOff === true,
    // Only sent once a patient has (or had) a Compliance value, so every
    // other patient save is identical to before and never touches the column.
    ...(patient.compliance !== undefined ? { compliance: patient.compliance === "" ? null : patient.compliance } : {}),
    ...(patient.onPatientList === true ? { on_patient_list: true } : {}),
  };
}

export interface AppointmentRow {
  id: string;
  workspace_id: string;
  patient_id: string;
  patient_name: string;
  provider: string;
  location: string;
  appointment_type: string;
  case_label: string;
  room: string;
  date: string;
  start_time: string;
  duration_min: number;
  status: string;
  note: string;
  override_office_hours: boolean;
  recurring_series_id: string | null;
  created_at?: string;
  updated_at?: string;
}

export function appointmentRowFrom(appt: ScheduleAppointmentRecord, workspaceId: string): AppointmentRow {
  return {
    id: appt.id,
    workspace_id: workspaceId,
    patient_id: appt.patientId ?? "",
    patient_name: appt.patientName ?? "",
    provider: appt.provider ?? "",
    location: appt.location ?? "",
    appointment_type: appt.appointmentType ?? "",
    case_label: appt.caseLabel ?? "",
    room: appt.room ?? "",
    date: appt.date ?? "",
    start_time: appt.startTime ?? "08:00",
    duration_min: appt.durationMin ?? 30,
    status: appt.status ?? "Scheduled",
    note: appt.note ?? "",
    override_office_hours: appt.overrideOfficeHours ?? false,
    recurring_series_id: appt.recurringSeriesId ?? null,
  };
}
