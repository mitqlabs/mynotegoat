/**
 * Builds the GoatContext snapshot (see goat.ts) from stored records, for
 * places outside the patient page (the Encounters side-rail). The patient page
 * builds its own from live, unsaved form state, but shares these helpers so the
 * two read the data the same way.
 *
 * Privacy: `isHidden(key)` uses the same patient-page section keys and rules as
 * the patient page (office "hide" setting or hidden for this team member);
 * anything hidden is passed as null and never read. SOAP text also needs
 * Encounters access.
 */

import { usableLegacyMriFindings } from "@/lib/legacy-mri";
import { migrateLegacyCategory } from "@/lib/contact-categories";
import type { GoatContext, GoatEncounter, GoatImaging, GoatPlan } from "@/lib/goat";
import type { GoatPerson } from "@/lib/goat-docs";
import type { PatientRecord } from "@/lib/mock-data";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";
import { extraDoisFor, isoToLongUs } from "@/lib/additional-dois";
import type { EncounterNoteRecord } from "@/lib/encounter-notes";
import type { TreatmentPlan } from "@/lib/treatment-plans";
import type { PatientDiagnosisEntry } from "@/lib/patient-diagnoses";
import { normalizeReviewStatus } from "@/lib/review-status";
import { buildDischargeIndex, patientDischargeInfo, type DischargeIndex } from "@/lib/discharge-date";
import { resolveInitialExamDate } from "@/lib/initial-exam-date";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function goatToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** MM/DD/YYYY for ISO input; anything else passes through. */
function usDate(value: string | undefined): string {
  const s = (value ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : s;
}

type ImagingLike = {
  modalityLabel?: string;
  center?: string;
  regions?: string[];
  sentDate?: string;
  scheduledDate?: string;
  doneDate?: string;
  reportReceivedDate?: string;
  reportReviewedDate?: string;
  findings?: string;
  patientRefused?: boolean;
  lateralityByRegion?: Record<string, string>;
};

export function imagingToGoat(r: ImagingLike, fallbackModality: string): GoatImaging {
  return {
    modality: r.modalityLabel || fallbackModality,
    center: r.center ?? "",
    regions: Array.isArray(r.regions) ? r.regions : [],
    sentDate: r.sentDate ?? "",
    scheduledDate: r.scheduledDate ?? "",
    doneDate: r.doneDate ?? "",
    reportReceivedDate: r.reportReceivedDate ?? "",
    reportReviewedDate: r.reportReviewedDate ?? "",
    findings: r.findings ?? "",
    refused: r.patientRefused === true,
    laterality: r.lateralityByRegion && typeof r.lateralityByRegion === "object" ? { ...r.lateralityByRegion } : undefined,
  };
}

export function planToGoat(plan: TreatmentPlan, macroName: (id: string) => string): GoatPlan {
  return {
    startDate: plan.startDate,
    endDate: plan.endDate,
    active: plan.active,
    weekdays: Object.entries(plan.days)
      .filter(([, regions]) => regions.length > 0)
      .map(([day]) => WEEKDAYS[Number(day)] ?? "")
      .filter(Boolean),
    regions: [
      ...new Set(
        [
          ...Object.values(plan.days).flat().map((r) => macroName(r.macroId)),
          plan.decompression?.region ? macroName(plan.decompression.region.macroId) : "",
        ].filter(Boolean),
      ),
    ],
  };
}

export function encounterToGoat(e: EncounterNoteRecord): GoatEncounter {
  const answerText = (value: unknown): string[] =>
    (Array.isArray(value) ? value : [value])
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
  return {
    id: e.id,
    // Which macros were run (e.g. Spinal Decompression) and what was picked in
    // them (e.g. "L5-S1"), so G.O.A.T. can count treatments by region.
    treatments: (e.macroRuns ?? []).map((run) => ({
      name: run.macroName ?? "",
      answers: Object.values(run.answers ?? {}).flatMap(answerText),
    })),
    // Names and codes only; amounts stay out.
    charges: (e.charges ?? []).map((c) => ({ name: c.name ?? "", code: c.procedureCode ?? "" })),
    date: e.encounterDate,
    type: e.appointmentType,
    signed: e.signed,
    soap: {
      subjective: e.soap.subjective ?? "",
      objective: e.soap.objective ?? "",
      assessment: e.soap.assessment ?? "",
      plan: e.soap.plan ?? "",
    },
  };
}

type SpecialistLike = {
  specialist?: string;
  sentDate?: string;
  scheduledDate?: string;
  completedDate?: string;
  reportReceivedDate?: string;
  reportReviewedDate?: string;
  recommendations?: string;
  patientRefused?: boolean;
};

export function specialistToGoat(r: SpecialistLike) {
  return {
    name: r.specialist ?? "",
    sentDate: r.sentDate ?? "",
    scheduledDate: r.scheduledDate ?? "",
    completedDate: r.completedDate ?? "",
    reportReceivedDate: r.reportReceivedDate ?? "",
    reportReviewedDate: r.reportReviewedDate ?? "",
    recommendations: r.recommendations ?? "",
    refused: r.patientRefused === true,
  };
}

export function goatContextFromRecords(input: {
  patient: PatientRecord;
  appointments: ScheduleAppointmentRecord[];
  encounters: EncounterNoteRecord[];
  notes: string;
  diagnoses: PatientDiagnosisEntry[];
  plans: TreatmentPlan[];
  macroName: (id: string) => string;
  /** Same rule as the patient page: billed = encounter charges when any, else the stored figure. */
  billing: { billed: string; paid: string; paidDate: string };
  isHidden: (sectionKey: string) => boolean;
  canViewEncounters: boolean;
  /** The whole schedule's Discharge visits, so the Discharge box date matches every other page. */
  dischargeIndex?: DischargeIndex;
}): GoatContext {
  const { patient: p, isHidden } = input;
  const m = (p.matrix ?? {}) as Record<string, string | undefined>;
  const asList = (v: unknown) => (Array.isArray(v) ? (v as ImagingLike[]) : []);
  return {
    today: goatToday(),
    patientName: p.fullName,
    dob: usDate(p.dob),
    phone: p.phone ?? "",
    email: p.email ?? "",
    address: p.address ?? "",
    alerts: p.alerts ?? [],
    attorney: p.attorney ?? "",
    caseStatus: p.caseStatus ?? "",
    lien: m.lien ?? "",
    review: normalizeReviewStatus(m.review),
    isCashPatient: Boolean(p.isCashPatient),
    doi: usDate(p.dateOfLoss),
    additionalDois: extraDoisFor(p.dateOfLoss, m.additionalDois).map(isoToLongUs),
    // The date in the Initial Exam box: saved, else the earliest attended New Patient visit.
    initialExam: usDate(resolveInitialExamDate(m.initialExam ?? "", input.appointments, input.encounters).date),
    priorCare: m.priorCare ?? "",
    xrayFindings: m.xrayFindings ?? "",
    // Old imports stored the facility NAME here; that's not findings.
    mriFindings: usableLegacyMriFindings(m.mriCtFindings ?? "", asList(p.mriReferrals).map((r) => (r as { center?: string }).center ?? "")),
    specialistRecommendations: m.specialistRecommendations ?? "",
    imaging: [
      ...asList(p.xrayReferrals).map((r) => imagingToGoat(r, "X-Ray")),
      ...asList(p.mriReferrals).map((r) => imagingToGoat(r, "MRI")),
    ],
    specialists: (Array.isArray(p.specialistReferrals) ? (p.specialistReferrals as SpecialistLike[]) : []).map(
      specialistToGoat,
    ),
    notes: isHidden("notes") ? null : input.notes,
    appointments: isHidden("appointments")
      ? null
      : input.appointments.map((a) => ({ date: a.date, startTime: a.startTime, type: a.appointmentType, status: a.status, note: a.note ?? "" })),
    encounters: isHidden("appointments") || !input.canViewEncounters ? null : input.encounters.map(encounterToGoat),
    plans: isHidden("treatmentPlan") ? null : input.plans.map((plan) => planToGoat(plan, input.macroName)),
    diagnoses: isHidden("diagnosis") ? null : input.diagnoses.map((d) => ({ code: d.code, description: d.description })),
    details: isHidden("additionalDetails")
      ? null
      : (() => {
          // The date in the Discharge box: saved, else the attended Discharge visit.
          const dischargeInfo = patientDischargeInfo(p, input.dischargeIndex ?? buildDischargeIndex(input.appointments));
          return { discharge: dischargeInfo.date, dischargeInfo };
        })(),
    billing:
      isHidden("additionalDetails") || isHidden("billingFigures")
        ? null
        : { ...input.billing, rbSent: usDate(m.rbSent), redReqSigned: usDate(m.redReqSigned) },
  };
}

/**
 * Who's who for G.O.A.T.: this patient's referred specialists plus the
 * office's Specialist contacts, each with a specialty when one is known
 * (contact sub-category, e.g. "Pain Management", or "(Pain Management)"
 * typed after the name on the referral). Lets "PM" find the PM doctor.
 */
export function goatPeople(
  referrals: Array<{ name: string; sentDate?: string }>,
  contacts: Array<{ name: string; category: string; subCategory?: string }>,
): GoatPerson[] {
  // Case-insensitive, with or without "Dr." / "MD": "DR. ARMEN HAROUTUNIAN" = "Armen Haroutunian, MD".
  const key = (n: string) => n.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").replace(/\b(dr|md|do|dc|np|pa|phd)\b/g, " ").replace(/\s+/g, " ").trim();
  // Contacts saved before the Specialist sub-category refactor keep "Pain Management" as the category.
  const specialtyOf = (c: { category: string; subCategory?: string }) => {
    if (c.category === "Specialist") return { specialist: true, specialty: c.subCategory?.trim() ?? "" };
    // A sub-category ("Pain Management") is the specialty, whatever top-level category holds it.
    if (c.subCategory?.trim() && !/attorney|insurance/i.test(c.category)) return { specialist: true, specialty: c.subCategory.trim() };
    const m = migrateLegacyCategory(c.category);
    return { specialist: m.category === "Specialist", specialty: c.subCategory?.trim() || m.subCategory?.trim() || "" };
  };
  const byName = new Map(contacts.map((c) => [key(c.name), c]));
  const out = new Map<string, GoatPerson>();
  for (const r of referrals) {
    const raw = (r.name ?? "").trim();
    if (!raw) continue;
    const contact = byName.get(key(raw));
    const paren = /\(([^)]+)\)/.exec(raw)?.[1]?.trim() ?? "";
    const name = contact?.name ?? raw.replace(/\s*\(.*?\)\s*/g, " ").trim();
    out.set(key(name), {
      name,
      specialty: (contact ? specialtyOf(contact).specialty : "") || paren,
      referred: true,
      referralSent: usDate(r.sentDate) || undefined,
    });
  }
  for (const c of contacts) {
    const sp = specialtyOf(c);
    if (!sp.specialist || !c.name.trim() || out.has(key(c.name))) continue;
    out.set(key(c.name), { name: c.name.trim(), specialty: sp.specialty, referred: false });
  }
  return [...out.values()];
}
