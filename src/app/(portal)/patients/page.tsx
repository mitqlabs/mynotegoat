"use client";

import { maritalStatusOptions, type MaritalStatus } from "@/lib/marital-status";
import { MissingInfoChip } from "@/components/missing-info";
import { missingInfoForRecord } from "@/lib/missing-info";
import { matchesPatientListQuery, matchesSearchQuery } from "@/lib/patient-name-match";
import { useScheduleAppointments } from "@/hooks/use-schedule-appointments";
import { useScheduleAppointmentTypes } from "@/hooks/use-schedule-appointment-types";
import { useScheduleSettings } from "@/hooks/use-schedule-settings";
import { mdyToIso, reviewCasePopup, scheduleCaseLabel, takeNewPatientPrefill, type CasePopupConflict, type CasePopupDraft } from "@/lib/new-patient-intake";
import { CaseKindChoice } from "@/components/case-kind-choice";
import { NON_PI_LABEL, isNonPiPatient, nonPiExamOrFirstVisit, nonPiPackageBalance } from "@/lib/case-kind";
import { usePatientPackages } from "@/hooks/use-patient-packages";
import { formatCashAmount } from "@/lib/cash-payments";
import { NewPatientCasePopup, type CaseAttorneyOption } from "@/components/new-patient-case-popup";
import { ContactGapPrompt, attorneyContactGap, type ContactGap } from "@/components/contact-gap-prompt";
import { isSelfRepresentedAttorney, SELF_ATTORNEY_VALUE } from "@/lib/attorney-picker";
import { readSelfRepresentedContact, selfRepresentedContactPatch } from "@/lib/self-represented-contact";
import { isoToUsDate } from "@/components/us-date-input";
import { buildNewPatientIntakeIndex, isInNewPatientIntake } from "@/lib/patient-list-intake";
import { findDuplicateCases } from "@/lib/patient-duplicate";
import { DuplicateCaseWarning } from "@/components/duplicate-case-warning";
import { ReturningPatientBanner } from "@/components/returning-patient-banner";
import { demographicsFromPatient, fillEmptyDemographics, findReturningPatients, returningNameKey } from "@/lib/returning-patient";
import { QuickFillBox } from "@/components/quick-fill-box";
import type { QuickFillResult } from "@/lib/quick-fill";
import { NewPatientIntakeSection } from "@/components/new-patient-intake-section";
import { onLocalChange } from "@/lib/local-sync";
import { createAppointmentId, type ScheduleAppointmentRecord } from "@/lib/schedule-appointments";
import { caseIdForPatientRef, findPatientAppointmentOnDate, profileLinkedRowIds } from "@/lib/patient-id-alias";
import { ensureDeleteAllowed } from "@/lib/delete-guard";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  REVIEW_REQUEST,
  REVIEW_STATUSES,
  isReadyToRequestReview,
  normalizeReviewStatus,
  reviewSelectOptionsFor,
  reviewStatusTone,
} from "@/lib/review-status";
import { useCaseStatuses } from "@/hooks/use-case-statuses";
import { yearForSelectedStatus } from "@/lib/case-list-subpoena-year";
import { useComplianceOptions } from "@/hooks/use-compliance-options";
import { ColorPillMenu } from "@/components/color-pill-menu";
import { useContactDirectory } from "@/hooks/use-contact-directory";
import { useDashboardWorkspaceSettings } from "@/hooks/use-dashboard-workspace-settings";
import { usePatientFollowUpOverrides } from "@/hooks/use-patient-follow-up-overrides";
import { useTasks } from "@/hooks/use-tasks";
import { loadDashboardWorkspaceSettings } from "@/lib/dashboard-workspace-settings";
import { getCaseNote } from "@/lib/case-notes";
import { loadCaseNoteEntries } from "@/lib/case-note-entries";
import { stripDatedNoteCopies } from "@/lib/legacy-case-notes";
import { formatUsDateFromIso, type TaskPriority, type TaskRecord } from "@/lib/tasks";
import { softPillStyle } from "@/lib/color-utils";
import {
  caseNumberOf,
  buildFollowUpItems,
  formatLeadingDateDisplay,
  formatUsDateDisplay,
  type FollowUpCategory,
} from "@/lib/follow-up-queue";
import {
  COMPLIANCE_NOT_SET,
  COMPLIANCE_NOT_SET_LABEL,
  complianceAccess,
  complianceLabel,
  complianceDisplay,
  complianceRank,
  resolveComplianceOption,
  matchesComplianceFilter,
  normalizeCompliance,
} from "@/lib/compliance";
import { createPatientRecord, patients, PATIENTS_STORAGE_KEY, updatePatientRecordById, type PatientMatrixField, type PatientRecord } from "@/lib/mock-data";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { newPatientLandingHref } from "@/lib/new-patient-landing";
import { caseAddContactHref, patientContactOfferPending, rememberPendingPatientContact } from "@/lib/pending-patient-contact";
import { PatientFolderListPage } from "@/components/patient-folder-live";
import { useLocationView } from "@/hooks/use-location-view";
import { locationLabel } from "@/lib/office-settings";
import { formatUsPhoneInput, hasPatientPhone, optionalPatientPhoneProblem } from "@/lib/phone-format";
import { SmsSendMenu } from "@/components/sms-send-menu";
import { OfficeCellMenu } from "@/components/office-cell-menu";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { useWorkspacePeople } from "@/hooks/use-workspace-people";
import { loadOfficeSettings } from "@/lib/office-settings";
import { caseNumberStampFor, renderCaseNumber } from "@/lib/case-number";
import { UsDateInput } from "@/components/us-date-input";
import { TimeInput12h } from "@/components/time-input-12h";

/** "MM/DD/YYYY" → "YYYY-MM-DD" (for office-hours AM/PM snapping). */
const mdyIso = (s: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.trim()); return m ? `${m[3]}-${m[1]}-${m[2]}` : undefined; };
import { ScrollLock } from "@/components/scroll-lock";
import { buildDischargeIndex, formatMonthDaySpan, monthDaySpan, patientDischargeIso } from "@/lib/discharge-date";
import { buildInitialExamIndex, patientInitialExamIso, type InitialExamIndex } from "@/lib/initial-exam-date";
import { buildPrintTableHtml, formatPrintedAt, printHtmlDocument, type PrintCell } from "@/lib/print-table";
import { usePatientBilling } from "@/hooks/use-patient-billing";
import { PatientAvatar } from "@/components/patient-avatar";
import { useCasePhotoMap } from "@/hooks/use-case-photo-map";
import { matchesOfficeFilter, NO_OFFICE_FILTER, NO_OFFICE_LABEL } from "@/lib/location-filter";
import { loadPatientListSort, nextSort, savePatientListSort } from "@/lib/patient-list-sort";
import { useClearedTasks } from "@/hooks/use-cleared-tasks";
import { caseFlowOptions } from "@/lib/case-flow-options";
import { followUpClearId, taskClearId, type ClearedRecord } from "@/lib/cleared-tasks";
import { appConfirm } from "@/components/app-dialog";

/** The Initial Exam box as the patient page shows it: the saved value (as
 *  stored, so existing rows display exactly as before), else the earliest
 *  attended New Patient visit on the schedule (lib/initial-exam-date). */
function initialExamOf(patient: PatientRecord, index: InitialExamIndex): string {
  const saved = patient.matrix?.initialExam ?? "";
  return saved.trim() ? saved : patientInitialExamIso(patient, index);
}

function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim();
  if (!trimmed) return { firstName: "", lastName: "" };
  if (trimmed.includes(",")) {
    const [last, rest] = trimmed.split(",", 2);
    return { firstName: (rest ?? "").trim(), lastName: last.trim() };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

const COLUMN_ORDER_KEY = "casemate.patient-column-order.v1";
type ListColumnId = "patient" | "initialExam" | "dateOfLoss" | "attorney" | "status" | "compliance" | "review";
const defaultColumnOrder: ListColumnId[] = ["patient", "initialExam", "dateOfLoss", "attorney", "status", "compliance", "review"];

// Case Flow columns
const CF_COLUMN_ORDER_KEY = "casemate.cf-column-order.v1";
// Legacy single-level sort keys, preserved only for migration to v2.
const CF_SORT_COLUMN_KEY = "casemate.cf-sort-column.v1";
const CF_SORT_ASC_KEY = "casemate.cf-sort-asc.v1";
const CF_SECONDARY_SORT_COLUMN_KEY = "casemate.cf-secondary-sort-column.v1";
const CF_SECONDARY_SORT_ASC_KEY = "casemate.cf-secondary-sort-asc.v1";
// New multi-level sort: array of {column, asc} stored as JSON, max 3 levels.
const CF_SORT_LEVELS_KEY = "casemate.cf-sort-levels.v1";
const CF_MAX_SORT_LEVELS = 3;
type CfSortLevel = { column: CfColumnId; asc: boolean };
const defaultCfSortLevels: CfSortLevel[] = [{ column: "age", asc: false }];
// Per-user "hide this category from Case Flow today" toggle. Persisted
// as a JSON array of category labels — empty array (default) means show
// everything. Used by chip toggles above the table so the user can
// focus on e.g. "everything except Lien" without going into Settings.
const CF_HIDDEN_CATEGORIES_KEY = "casemate.cf-hidden-categories.v1";
type CfFollowUpCategory = "Initial Visit" | "Lien / LOP" | "X-Ray" | "MRI / CT" | "Specialist";
// Workflow order — same ranking as the Category column sort comparator
// so chips read left-to-right in the order Lien → X-Ray → MRI → Specialist.
const cfFollowUpCategoryOrder: CfFollowUpCategory[] = [
  "Initial Visit",
  "Lien / LOP",
  "X-Ray",
  "MRI / CT",
  "Specialist",
];

function loadCfHiddenCategories(): Set<CfFollowUpCategory> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(CF_HIDDEN_CATEGORIES_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const valid = parsed.filter((entry): entry is CfFollowUpCategory =>
      typeof entry === "string" && cfFollowUpCategoryOrder.includes(entry as CfFollowUpCategory),
    );
    return new Set(valid);
  } catch {
    return new Set();
  }
}

function saveCfHiddenCategories(hidden: Set<CfFollowUpCategory>) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CF_HIDDEN_CATEGORIES_KEY, JSON.stringify(Array.from(hidden)));
}
type CfColumnId = "patient" | "caseNumber" | "attorney" | "category" | "sentTo" | "followUp" | "anchorDate" | "age" | "caseStatus";
const defaultCfColumnOrder: CfColumnId[] = ["patient", "caseNumber", "attorney", "category", "sentTo", "followUp", "anchorDate", "age", "caseStatus"];
/** Column order saved before the Specialist / Location column existed (8 columns). */
const legacyCfColumnOrder: CfColumnId[] = ["patient", "caseNumber", "attorney", "category", "followUp", "anchorDate", "age", "caseStatus"];
const cfColumnLabels: Record<CfColumnId, string> = {
  patient: "Patient",
  caseNumber: "Case #",
  attorney: "Attorney",
  category: "Category",
  sentTo: "Specialist / Location",
  followUp: "Follow Up",
  anchorDate: "Anchor Date",
  age: "Age",
  caseStatus: "Case Status",
};

/**
 * Extract a 4-digit year from a date string in either ISO (YYYY-MM-DD) or US
 * (MM/DD/YYYY, MM/DD/YY) format. Returns "" for empty/invalid values so the
 * UI can skip them instead of rendering "NaN". Both formats exist in the
 * patients list: SQL-imported patients are stored as MM/DD/YYYY, while
 * UI-created patients are stored as YYYY-MM-DD.
 */
function extractYearFromDateString(value: string | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") return "";
  const iso = trimmed.match(/^(\d{4})-\d{1,2}-\d{1,2}/);
  if (iso) return iso[1];
  const us = trimmed.match(/^\d{1,2}\/\d{1,2}\/(\d{2,4})$/);
  if (us) return us[1].length === 2 ? `20${us[1]}` : us[1];
  return "";
}

/**
 * Extract a YYYYMM number (e.g. 202605 for May 2026) from a date string in ISO
 * or US format, tolerating trailing notes. -1 for empty/invalid. Used by the
 * month-range filter.
 */
function extractYearMonthNumber(value: string | undefined): number {
  if (!value) return -1;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") return -1;
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})/);
  if (iso) return Number(iso[1]) * 100 + Number(iso[2]);
  const us = trimmed.match(/^(\d{1,2})\/\d{1,2}\/(\d{2,4})/);
  if (us) {
    let y = Number(us[2]);
    if (y < 100) y += 2000;
    return y * 100 + Number(us[1]);
  }
  return -1;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function loadCfColumnOrder(): CfColumnId[] {
  if (typeof window === "undefined") return defaultCfColumnOrder;
  try {
    const raw = window.localStorage.getItem(CF_COLUMN_ORDER_KEY);
    if (!raw) return defaultCfColumnOrder;
    const parsed = JSON.parse(raw) as string[];
    if (!Array.isArray(parsed)) return defaultCfColumnOrder;
    // Older saved order (before Specialist / Location): keep the user's
    // order and put the new column right after Category.
    if (parsed.length === legacyCfColumnOrder.length && parsed.every((id) => legacyCfColumnOrder.includes(id as CfColumnId)) && new Set(parsed).size === parsed.length) {
      const next = [...(parsed as CfColumnId[])];
      next.splice(next.indexOf("category") + 1, 0, "sentTo");
      return next;
    }
    if (parsed.length !== defaultCfColumnOrder.length) return defaultCfColumnOrder;
    const valid = parsed.every((id) => defaultCfColumnOrder.includes(id as CfColumnId));
    return valid ? (parsed as CfColumnId[]) : defaultCfColumnOrder;
  } catch { return defaultCfColumnOrder; }
}

function isCfColumnId(value: unknown): value is CfColumnId {
  return typeof value === "string" && defaultCfColumnOrder.includes(value as CfColumnId);
}

function loadCfSortLevels(): CfSortLevel[] {
  if (typeof window === "undefined") return defaultCfSortLevels;
  try {
    const raw = window.localStorage.getItem(CF_SORT_LEVELS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const cleaned: CfSortLevel[] = [];
        const seen = new Set<CfColumnId>();
        for (const entry of parsed) {
          if (!entry || typeof entry !== "object") continue;
          const col = (entry as { column?: unknown }).column;
          const asc = (entry as { asc?: unknown }).asc;
          if (!isCfColumnId(col) || typeof asc !== "boolean") continue;
          if (seen.has(col)) continue;
          seen.add(col);
          cleaned.push({ column: col, asc });
          if (cleaned.length >= CF_MAX_SORT_LEVELS) break;
        }
        if (cleaned.length > 0) return cleaned;
      }
    }
    // One-time migration from the old single-key + secondary-key pair.
    const oldCol = window.localStorage.getItem(CF_SORT_COLUMN_KEY);
    const oldAsc = window.localStorage.getItem(CF_SORT_ASC_KEY);
    const secCol = window.localStorage.getItem(CF_SECONDARY_SORT_COLUMN_KEY);
    const secAsc = window.localStorage.getItem(CF_SECONDARY_SORT_ASC_KEY);
    const migrated: CfSortLevel[] = [];
    if (isCfColumnId(oldCol)) {
      migrated.push({ column: oldCol, asc: oldAsc === "true" });
    }
    if (isCfColumnId(secCol) && (!migrated[0] || migrated[0].column !== secCol)) {
      migrated.push({ column: secCol, asc: secAsc === null ? true : secAsc === "true" });
    }
    return migrated.length > 0 ? migrated : defaultCfSortLevels;
  } catch {
    return defaultCfSortLevels;
  }
}

function saveCfSortLevels(levels: CfSortLevel[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CF_SORT_LEVELS_KEY, JSON.stringify(levels));
}

function saveCfColumnOrder(order: CfColumnId[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CF_COLUMN_ORDER_KEY, JSON.stringify(order));
}

const columnLabels: Record<ListColumnId, string> = {
  patient: "Patient",
  initialExam: "Initial Exam",
  dateOfLoss: "Date Of Injury",
  attorney: "Attorney",
  status: "Status",
  compliance: "Compliance",
  review: "Review",
};

function loadColumnOrder(): ListColumnId[] {
  if (typeof window === "undefined") return defaultColumnOrder;
  try {
    const raw = window.localStorage.getItem(COLUMN_ORDER_KEY);
    if (!raw) return defaultColumnOrder;
    const parsed = JSON.parse(raw) as string[];
    if (!Array.isArray(parsed)) return defaultColumnOrder;
    const known = parsed.filter((id): id is ListColumnId => defaultColumnOrder.includes(id as ListColumnId));
    if (known.length === 0) return defaultColumnOrder;
    // Keep a saved custom order, and append any column added since it was
    // saved (e.g. Review) instead of throwing the whole order away.
    const withNew = [...known];
    for (const id of defaultColumnOrder) {
      if (withNew.includes(id)) continue;
      // Compliance sits right after Status, even in a saved custom order.
      const after = id === "compliance" ? withNew.indexOf("status") : -1;
      if (after >= 0) withNew.splice(after + 1, 0, id);
      else withNew.push(id);
    }
    return withNew;
  } catch { return defaultColumnOrder; }
}

function saveColumnOrder(order: ListColumnId[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(COLUMN_ORDER_KEY, JSON.stringify(order));
}

type PatientView = "list" | "detail" | "caseFlow" | "toDo" | "birthdays";

type DetailRow = {
  label: string;
  key: "attorney" | "dob" | "dateOfLoss" | PatientMatrixField;
};

type NewPatientDraft = {
  lastName: string;
  firstName: string;
  sex: PatientRecord["sex"] | "";
  maritalStatus: MaritalStatus | "";
  attorney: string;
  attorneyPhone: string;
  dob: string;
  dateOfLoss: string;
  phone: string;
  addressStreet: string;
  addressUnit: string;
  addressCity: string;
  addressState: string;
  addressZip: string;
  email: string;
  notes: string;
  isCashPatient: boolean;
  locationId: string;
  /** New Patient Evaluation (first visit): MM/DD/YYYY + typed 12h time. */
  evalDate: string;
  evalTime: string;
  evalProvider: string;
  evalLocation: string;
};

const detailRowsTemplate: DetailRow[] = [
  { label: "Attorney", key: "attorney" },
  { label: "Contact", key: "contact" },
  { label: "DOB", key: "dob" },
  { label: "Date Of Injury", key: "dateOfLoss" },
  { label: "Initial Exam", key: "initialExam" },
  { label: "Lien", key: "lien" },
  { label: "Prior Care", key: "priorCare" },
  { label: "Xray Sent", key: "xraySent" },
  { label: "Xray Done", key: "xrayDone" },
  { label: "Xray Received", key: "xrayReceived" },
  { label: "Xray Reviewed", key: "xrayReviewed" },
  { label: "Re-Exam 1", key: "reExam1" },
  { label: "MRI Sent", key: "mriSent" },
  { label: "MRI Scheduled", key: "mriScheduled" },
  { label: "MRI Done", key: "mriDone" },
  { label: "MRI Received", key: "mriReceived" },
  { label: "MRI Reviewed", key: "mriReviewed" },
  { label: "Specialist Sent", key: "specialistSent" },
  { label: "Specialist Scheduled", key: "specialistScheduled" },
  { label: "Specialist Report", key: "specialistReport" },
  { label: "Re-Exam 2", key: "reExam2" },
  { label: "Re-Exam 3", key: "reExam3" },
  { label: "Discharge", key: "discharge" },
  { label: "R&B Sent", key: "rbSent" },
  { label: "RedReq Sent", key: "redReqSigned" },
  { label: "Billed", key: "billed" },
  { label: "Initial To Discharge", key: "initialToDischarge" },
  { label: "Discharge To R&B", key: "dischargeToRb" },
  { label: "Paid Date", key: "paidDate" },
  { label: "R&B To Paid", key: "rbToPaid" },
  { label: "RedReq Sent To Paid", key: "redReqSignedToPaid" },
  { label: "Paid Amount", key: "paidAmount" },
  { label: "Bill %", key: "billPercent" },
  { label: "Notes", key: "notes" },
  { label: "Review", key: "review" },
];

const dateMatrixFields = new Set<PatientMatrixField>([
  "initialExam",
  "xraySent",
  "xrayDone",
  "xrayReceived",
  "xrayReviewed",
  "reExam1",
  "mriSent",
  "mriScheduled",
  "mriDone",
  "mriReceived",
  "mriReviewed",
  "specialistSent",
  "specialistScheduled",
  "specialistReport",
  "reExam2",
  "reExam3",
  "discharge",
  "rbSent",
  "redReqSigned",
  "paidDate",
]);

function normalizeAttorneyKey(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanAttorneyLabel(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function formatUsDateInput(rawValue: string) {
  const digits = rawValue.replace(/\D/g, "").slice(0, 8);
  if (!digits) {
    return "";
  }
  if (digits.length <= 2) {
    return digits;
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

function buildCaseNumberPreview(dateOfLoss: string, lastName: string, firstName: string) {
  const dateDigits = dateOfLoss.replace(/\D/g, "");
  if (dateDigits.length < 8) {
    return "";
  }

  const stamp = caseNumberStampFor(
    loadOfficeSettings().caseNumberFormat,
    patients.map((existing) => existing.matrix?.caseSeq),
  );
  if (stamp.caseNumberFormat) {
    return renderCaseNumber(stamp.caseNumberFormat, {
      mm: dateDigits.slice(0, 2),
      dd: dateDigits.slice(2, 4),
      yyyy: dateDigits.slice(4, 8),
      lastName,
      firstName,
      seq: parseInt(stamp.caseSeq ?? "", 10) || undefined,
    });
  }

  const lastInitials = lastName.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 2);
  const firstInitials = firstName.replace(/[^a-z]/gi, "").toUpperCase().slice(0, 2);
  const mmddyy = `${dateDigits.slice(0, 2)}${dateDigits.slice(2, 4)}${dateDigits.slice(6, 8)}`;
  return `${mmddyy}${lastInitials}${firstInitials}`;
}

function composePatientAddress(street: string, unit: string, city: string, state: string, zip: string) {
  const cleanStreet = street.trim();
  const cleanUnit = unit.trim();
  const cleanCity = city.trim();
  const cleanState = state.trim().toUpperCase();
  const cleanZip = zip.trim();

  const cityStateZip = [cleanCity, [cleanState, cleanZip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [cleanStreet, cleanUnit, cityStateZip].filter(Boolean).join(", ");
}

function getFollowUpBadgeClass(category: FollowUpCategory) {
  if (category === "X-Ray") {
    return "bg-[color-mix(in_srgb,var(--brand-primary)_16%,var(--bg-panel))] text-[var(--text-main)]";
  }
  if (category === "MRI / CT") {
    return "bg-[color-mix(in_srgb,#6149b3_20%,var(--bg-panel))] text-[var(--text-main)]";
  }
  if (category === "Lien / LOP") {
    return "bg-[color-mix(in_srgb,#5a77a8_20%,var(--bg-panel))] text-[var(--text-main)]";
  }
  return "tone-warn";
}

// Extra columns the Print "Include" picker can add (even if not on screen).
type PrintExtraId = "attorneyPhone" | "discharge" | "rbDate" | "billAmount";
const PRINT_EXTRAS: Array<{ id: PrintExtraId; label: string; hint: string }> = [
  { id: "attorneyPhone", label: "Attorney #", hint: "Attorney phone from Contacts" },
  { id: "discharge", label: "Discharge Date", hint: "Discharge box, else latest attended Discharge visit" },
  { id: "rbDate", label: "R&B Date", hint: "R&B Sent date (Billing)" },
  { id: "billAmount", label: "Bill Amount", hint: "Billed total so far" },
];
// Per-device preference: notegoat.* is never cloud-synced.
const PRINT_EXTRAS_KEY = "notegoat.patients.print-extras.v1";
function loadPrintExtras(): PrintExtraId[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PRINT_EXTRAS_KEY) ?? "[]");
    return Array.isArray(parsed) ? PRINT_EXTRAS.map((e) => e.id).filter((id) => parsed.includes(id)) : [];
  } catch {
    return [];
  }
}
function savePrintExtras(ids: PrintExtraId[]) {
  try {
    window.localStorage.setItem(PRINT_EXTRAS_KEY, JSON.stringify(ids));
  } catch {
    /* private mode etc. — the choice just isn't remembered */
  }
}
const printMoney = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

/** Case Flow "Age" text — same words on screen and in print. */
function followUpAgeLabel(days: number | null, staleDaysThreshold: number) {
  if (days === null) return "No date";
  if (days < 0) return `In ${Math.abs(days)}d`;
  return days >= staleDaysThreshold ? `Stale ${days}d` : `${days}d`;
}

function getAgePillClass(days: number | null, staleDaysThreshold: number) {
  const warningThreshold = Math.max(1, Math.floor(staleDaysThreshold / 2));
  if (days === null) {
    return "bg-[var(--bg-soft)] text-[var(--text-muted)]";
  }
  if (days >= staleDaysThreshold) {
    return "tone-alert";
  }
  if (days >= warningThreshold) {
    return "tone-warn";
  }
  if (days >= 0) {
    return "tone-ok";
  }
  return "bg-[color-mix(in_srgb,var(--brand-primary)_16%,var(--bg-panel))] text-[var(--text-main)]";
}

function cleanedListNotes(patient: PatientRecord): string {
  const stored = typeof window === "undefined" ? null : getCaseNote(patient.id);
  const raw = stored !== null ? stored : (patient.matrix?.notes ?? "");
  if (typeof window === "undefined") return raw;
  const entries = loadCaseNoteEntries().filter((entry) => entry.patientId === patient.id);
  return stripDatedNoteCopies(raw, entries, patient.id);
}

function getDetailValue(patient: PatientRecord, key: DetailRow["key"], dischargeIso: string, initialExam: string) {
  if (key === "attorney") {
    return cleanAttorneyLabel(patient.attorney) || "-";
  }
  if (key === "dob") {
    return formatUsDateDisplay(patient.dob || "-");
  }
  if (key === "dateOfLoss") {
    return formatUsDateDisplay(patient.dateOfLoss || "-");
  }
  if (key === "contact") {
    return patient.matrix?.contact || patient.phone || "-";
  }
  // Discharge and its spans: whatever date is in the patient's Discharge box
  // (saved, or the latest checked-in/out Discharge visit) — lib/discharge-date.
  if (key === "discharge") {
    return dischargeIso ? formatLeadingDateDisplay(dischargeIso) : "-";
  }
  if (key === "initialToDischarge") {
    return formatMonthDaySpan(monthDaySpan(initialExam, dischargeIso));
  }
  if (key === "dischargeToRb") {
    return formatMonthDaySpan(monthDaySpan(dischargeIso, patient.matrix?.rbSent ?? ""));
  }
  if (key === "redReqSignedToPaid") {
    return formatMonthDaySpan(monthDaySpan(patient.matrix?.redReqSigned ?? "", patient.matrix?.paidDate ?? ""));
  }
  const raw = key === "initialExam" ? initialExam : patient.matrix?.[key];
  const value = (key === "notes" ? cleanedListNotes(patient) : raw) || "-";
  if (dateMatrixFields.has(key)) {
    return formatLeadingDateDisplay(value);
  }
  return value;
}

export default function PatientsPage() {
  // Folder preview replaces this list with one row per person. The switch
  // defaults off, so production still renders the case list below.
  return <LegacyPatientsPage folderList={patientFoldersEnabled()} />;
}

export function LegacyPatientsPage({ mode = "patients", folderList = false }: { mode?: "patients" | "cases"; folderList?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // When a patient page navigates here via Save & Close, it appends
  // ?saved=<patient name>. Pull the value once and clear it from the
  // URL so a refresh doesn't replay the banner.
  const savedFromQuery = searchParams.get("saved");
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  useEffect(() => {
    if (!savedFromQuery) return;
    setSavedBanner(savedFromQuery);
    // Strip the query param so a refresh / navigation doesn't re-show
    // the banner. window.history.replaceState avoids the re-render
    // that router.replace would trigger.
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("saved");
      window.history.replaceState({}, "", url.toString());
    }
    // Auto-fade after 5 seconds — the message did its job.
    const timeoutId = window.setTimeout(() => setSavedBanner(null), 5000);
    return () => window.clearTimeout(timeoutId);
  }, [savedFromQuery]);
  const [listVersion, setListVersion] = useState(0);
  useEffect(() => onLocalChange(PATIENTS_STORAGE_KEY, () => setListVersion((v) => v + 1)), []);

  const { caseStatuses, lienLabel, lienOptions, complianceEnabled, statusLabel } = useCaseStatuses();
  const { allOptions: allComplianceOptions, options: complianceOptions, shownOptions: complianceShownOptions } = useComplianceOptions();
  const { scheduleAppointments, addAppointments, updateManyAppointments } = useScheduleAppointments();
  const { packagesByPatient } = usePatientPackages();
  const { appointmentTypes } = useScheduleAppointmentTypes();
  const { scheduleSettings: globalScheduleSettings } = useScheduleSettings();
  /** After Create Patient: booking result (shown in the form when the visit couldn't be booked). */
  const [newPatientBookingIssue, setNewPatientBookingIssue] = useState<{ patientId: string; name: string; reason: string } | null>(null);
  /** G.O.A.T. /new: things to double-check on the prefilled form. */
  const [newPatientAsk, setNewPatientAsk] = useState<string[]>([]);
  const [returningDismissed, setReturningDismissed] = useState("");
  // Discharge dates as the patient page's Discharge box shows them.
  const dischargeIndex = useMemo(() => buildDischargeIndex(scheduleAppointments), [scheduleAppointments]);
  // Initial Exam dates as the patient page's Initial Exam box shows them.
  const initialExamIndex = useMemo(() => buildInitialExamIndex(scheduleAppointments), [scheduleAppointments]);
  // New Patient Intake needs every visit (any checked-in visit means seen).
  const intakeVisitIndex = useMemo(() => buildNewPatientIntakeIndex(scheduleAppointments), [scheduleAppointments]);
  const { contacts } = useContactDirectory();
  const { dashboardWorkspaceSettings } = useDashboardWorkspaceSettings();
  const { recordsByPatientId: followUpOverridesByPatientId } = usePatientFollowUpOverrides();
  const { tasks, addTask, updateTask, toggleTaskDone, removeTask, clearCompleted } = useTasks();
  // "Clear task" (ignore, not Done): hidden everywhere, restorable under "Show cleared".
  const { clearedIds, clearedList, clear: clearTaskId, restore: restoreTaskId } = useClearedTasks();
  const [showClearedCf, setShowClearedCf] = useState(false);
  const [showClearedTodo, setShowClearedTodo] = useState(false);
  const confirmClear = async (id: string, label: string) => {
    if ((await appConfirm(`Clear "${label}"? It stops showing in Case Flow, To-Do and G.O.A.T. and won't come back for this case. Restore it any time under "Show cleared".`))) clearTaskId(id, label);
  };
  const { getRecord: getPatientBillingRecord } = usePatientBilling();
  const { enabled: avatarsOn, photos: casePhotos } = useCasePhotoMap();
  // Print "Include" picker: which view it's for, and the remembered extras.
  const [printPickerFor, setPrintPickerFor] = useState<"list" | "caseFlow" | null>(null);
  const [printExtras, setPrintExtras] = useState<PrintExtraId[]>(() => loadPrintExtras());
  const defaultCaseStatus = (caseStatuses[0]?.name ?? "Active") as PatientRecord["caseStatus"];
  const defaultLienOption = lienOptions[0] ?? "Not Set";
  // What a brand-new case starts as. Both prefer the office's own wording
  // ("Active", "Pending") and fall back to the first configured option, so
  // an office that renamed its statuses still gets something valid.
  const newCaseStatus = useMemo(() => {
    const active = caseStatuses.find((entry) => entry.name.trim().toLowerCase() === "active");
    return (active?.name ?? defaultCaseStatus) as PatientRecord["caseStatus"];
  }, [caseStatuses, defaultCaseStatus]);
  const newLienStatus = useMemo(() => {
    const pending = lienOptions.find((option) => option.trim().toLowerCase() === "pending");
    return pending ?? defaultLienOption;
  }, [lienOptions, defaultLienOption]);
  const [view, setView] = useState<PatientView>("list");
  // Patient List type filter. Case List List/Detail/Case Flow/To Do stay PI;
  // the Non-PI tab uses section "cash".
  const [section, setSection] = useState<"all" | "pi" | "cash" | "birthdays">(mode === "cases" ? "pi" : "all");
  // Cash is a list. Birthdays is its own view. All and PI use the selected sub-tab.
  const activeView: PatientView =
    section === "birthdays" ? "birthdays" : section === "cash" ? "list" : view;

  // To Do state
  const [taskQuickTitle, setTaskQuickTitle] = useState("");
  const [taskQuickPriority, setTaskQuickPriority] = useState<TaskPriority>("Medium");
  const [taskQuickAssignee, setTaskQuickAssignee] = useState("");
  // Team members a task can be assigned to (the owner plus each member).
  const taskPeople = useWorkspacePeople(loadOfficeSettings().doctorName?.trim() || "");
  const [taskQuickDueDate, setTaskQuickDueDate] = useState("");
  const [taskQuickPatientId, setTaskQuickPatientId] = useState("");
  const [taskQuickPatientQuery, setTaskQuickPatientQuery] = useState("");
  const [taskSearch, setTaskSearch] = useState("");
  const [taskStatusFilter, setTaskStatusFilter] = useState<"All" | "Open" | "Done">(() =>
    loadDashboardWorkspaceSettings().myTasks.openOnly ? "Open" : "All",
  );
  const [taskPriorityFilter, setTaskPriorityFilter] = useState<"All" | TaskPriority>("All");
  const [taskMessage, setTaskMessage] = useState("");
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskTitle, setEditTaskTitle] = useState("");
  const [editTaskPriority, setEditTaskPriority] = useState<TaskPriority>("Medium");
  const [editTaskDueDate, setEditTaskDueDate] = useState("");
  const [editTaskError, setEditTaskError] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  // Month-range filter on Date of Injury, WITHIN the selected year. "1".."12"
  // or "" for any. From alone = that single month; From+To = the span. Only
  // applies when a specific Year is chosen.
  const [fromMon, setFromMon] = useState("");
  const [toMon, setToMon] = useState("");
  // The list opens on the current year so it isn't the entire history
  // every time. Searching ignores the year (see filteredPatients), so an
  // older case is still one search away.
  const currentYear = String(new Date().getFullYear());
  const [yearDraft, setYearDraft] = useState(currentYear);
  const [attorneyDraft, setAttorneyDraft] = useState("ALL");
  const [statusDraft, setStatusDraft] = useState("ALL");
  const [year, setYear] = useState(currentYear);
  const [attorney, setAttorney] = useState("ALL");
  const [status, setStatus] = useState("ALL");
  // Review follow-up filter (Not Requested / Requested / Received).
  const [reviewFilter, setReviewFilter] = useState("ALL");
  // Compliance filter — only exists while the Compliance column is switched on.
  const [complianceFilter, setComplianceFilter] = useState("ALL");
  // Review changes made from this list, applied on top of the patient record
  // so the row and the filter update instantly.
  const [reviewOverrides, setReviewOverrides] = useState<Record<string, string>>({});
  const [complianceOverrides, setComplianceOverrides] = useState<Record<string, string>>({});
  // Multi-location: filter the list by the shared "current location" view.
  const { multiLocation, locations, selectedLocationId, setLocation } = useLocationView();
  // Office changes made from this list's office cell; bumps the list memo so
  // the row and the office filter update right away.
  const [officeOverrides, setOfficeOverrides] = useState<Record<string, string>>({});
  const { canEdit } = useWorkspaceAccess();

  // Sort state (persisted)
  const [sortColumn, setSortColumn] = useState<ListColumnId>(() => loadPatientListSort(defaultColumnOrder, { column: "patient", asc: true }).column);
  const [sortAsc, setSortAsc] = useState(() => loadPatientListSort(defaultColumnOrder, { column: "patient", asc: true }).asc);

  // Case Flow sort: ordered list of {column, asc} levels (max 3). Each
  // level breaks ties from the level above. The legacy primary/secondary
  // keys still feed in via loadCfSortLevels' migration path.
  const [cfSortLevels, setCfSortLevels] = useState<CfSortLevel[]>(() => loadCfSortLevels());
  const persistCfSortLevels = (next: CfSortLevel[]) => {
    setCfSortLevels(next);
    saveCfSortLevels(next);
  };
  // Per-user "hide this category" set — toggled by the chip row above
  // the Case Flow table. Click a chip to gray it out and remove all of
  // that category's rows from the list; click again to bring them back.
  // Persisted across sessions.
  const [cfHiddenCategories, setCfHiddenCategories] = useState<Set<CfFollowUpCategory>>(
    () => loadCfHiddenCategories(),
  );
  const toggleCfCategoryVisibility = (category: CfFollowUpCategory) => {
    setCfHiddenCategories((current) => {
      const next = new Set(current);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      saveCfHiddenCategories(next);
      return next;
    });
  };
  const [cfColumnOrder, setCfColumnOrder] = useState<CfColumnId[]>(() => loadCfColumnOrder());
  // Specialist / Location header follows the "Show:" chips: only Specialist →
  // "Specialist"; only X-Ray and/or MRI / CT → "Location"; anything mixed →
  // "Specialist / Location".
  const cfSentToLabel = (() => {
    const shown = cfFollowUpCategoryOrder.filter((c) => !cfHiddenCategories.has(c));
    if (shown.length === 1 && shown[0] === "Specialist") return "Specialist";
    if (shown.length > 0 && shown.every((c) => c === "X-Ray" || c === "MRI / CT")) return "Location";
    return "Specialist / Location";
  })();
  const cfLabel = (colId: CfColumnId) => (colId === "sentTo" ? cfSentToLabel : cfColumnLabels[colId]);
  const [cfDragColumnId, setCfDragColumnId] = useState<CfColumnId | null>(null);

  // Column order (draggable)
  const [columnOrder, setColumnOrder] = useState<ListColumnId[]>(() => loadColumnOrder());
  const [dragColumnId, setDragColumnId] = useState<ListColumnId | null>(null);

  const [showNewPatientModal, setShowNewPatientModal] = useState(false);
  const [newPatientFromAddCase, setNewPatientFromAddCase] = useState(false);
  const [casePopup, setCasePopup] = useState<null | { source: "new" } | { source: "intake"; patientId: string } | { source: "add" }>(null);
  const [contactGap, setContactGap] = useState<ContactGap | null>(null);
  const contactGapCaseIdRef = useRef("");
  const pendingLandingHrefRef = useRef("");
  const [addCasePatientId, setAddCasePatientId] = useState("");
  const [caseMessage, setCaseMessage] = useState("");
  const [caseConflict, setCaseConflict] = useState<CasePopupConflict | null>(null);
  const [newPatientMessage, setNewPatientMessage] = useState("");
  // Taken / outside-hours first visit: the open times as buttons + "Book anyway".
  // Both belong to one date + time + office; changing any of them clears them.
  const [newPatientBookAnyway, setNewPatientBookAnyway] = useState("");
  const [newPatientDraft, setNewPatientDraft] = useState<NewPatientDraft>({
    lastName: "",
    firstName: "",
    sex: "",
    maritalStatus: "",
    attorney: "",
    attorneyPhone: "",
    dob: "",
    dateOfLoss: "",
    phone: "",
    addressStreet: "",
    addressUnit: "",
    addressCity: "",
    addressState: "",
    addressZip: "",
    email: "",
    notes: "",
    isCashPatient: false,
    locationId: "",
    evalDate: "",
    evalTime: "",
    evalProvider: "",
    evalLocation: "",
  });

  const resetNewPatientDraft = () => {
    setNewPatientDraft({
      lastName: "",
      firstName: "",
      sex: "",
      maritalStatus: "",
      attorney: "",
      attorneyPhone: "",
      dob: "",
      dateOfLoss: "",
      phone: "",
      addressStreet: "",
      addressUnit: "",
      addressCity: "",
      addressState: "",
      addressZip: "",
      email: "",
      notes: "",
      isCashPatient: false,
      locationId: "",
      evalDate: "",
      evalTime: "",
      evalProvider: "",
      evalLocation: "",
    });
  };

  const openNewPatientModal = (fromAddCase = false) => {
    setNewPatientFromAddCase(fromAddCase === true);
    setNewPatientMessage("");
    setNewPatientBookAnyway("");
    setNewPatientBookingIssue(null);
    setNewPatientAsk([]);
    setReturningDismissed("");
    resetNewPatientDraft();
    setCasePopup(null);
    setCaseMessage("");
    setCaseConflict(null);
    const office = loadOfficeSettings();
    setNewPatientDraft((c) => ({ ...c, locationId: c.locationId || (selectedLocationId && selectedLocationId !== NO_OFFICE_FILTER ? selectedLocationId : ""), evalProvider: office.doctorName?.trim() ?? "", evalLocation: office.officeName?.trim() ?? "" }));
    setShowNewPatientModal(true);
  };
  // G.O.A.T. "/new …" lands here (/patients?new=1) with the pasted call parsed into the form.
  const newFromQuery = searchParams.get("new");
  useEffect(() => {
    if (newFromQuery !== "1") return;
    const pre = takeNewPatientPrefill();
    openNewPatientModal();
    if (pre) {
      const d = pre.draft;
      setNewPatientDraft((c) => ({
        ...c,
        lastName: d.lastName ?? c.lastName,
        firstName: d.firstName ?? c.firstName,
        phone: d.phone ?? c.phone,
        attorney: d.attorney ?? c.attorney,
        dateOfLoss: d.dateOfInjury ?? c.dateOfLoss,
        isCashPatient: d.nonPi ?? c.isCashPatient,
        notes: d.note ?? c.notes,
      }));
      setNewPatientAsk(pre.ask);
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    window.history.replaceState({}, "", url.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ?new=1
  }, [newFromQuery]);

  const closeNewPatientModal = () => {
    setShowNewPatientModal(false);
    setNewPatientFromAddCase(false);
    setNewPatientMessage("");
    setNewPatientBookAnyway("");
  };

  const attorneyContacts = useMemo(() => {
    const deduped = new Map<string, (typeof contacts)[number]>();
    contacts.forEach((contact) => {
      if (normalizeAttorneyKey(contact.category) !== "attorney") {
        return;
      }
      const key = normalizeAttorneyKey(contact.name);
      if (!key || deduped.has(key)) {
        return;
      }
      deduped.set(key, contact);
    });
    return Array.from(deduped.values());
  }, [contacts]);

  const newPatientSlotKey = `${newPatientDraft.evalDate}|${newPatientDraft.evalTime}|${newPatientDraft.locationId}`;
  const createNewPatient = () => {
    const firstName = newPatientDraft.firstName.trim();
    const lastName = newPatientDraft.lastName.trim();
    if (!firstName || !lastName) {
      setNewPatientMessage("Patient first and last name are required.");
      return;
    }
    // Only the name is required (phone optional, Mike 2026-12-21), so a patient
    // can be added straight from a text and the case details filled later.
    // A phone that was typed still needs all 10 digits.
    const phoneProblem = optionalPatientPhoneProblem(newPatientDraft.phone);
    if (phoneProblem) {
      setNewPatientMessage(phoneProblem);
      return;
    }
    if (newPatientDraft.dateOfLoss.trim() && !mdyToIso(newPatientDraft.dateOfLoss)) {
      setNewPatientMessage("Date Of Injury must be MM/DD/YYYY (or leave it blank for now).");
      return;
    }

    // + Case exam date/time → the first appointment. Checked BEFORE the
    // patient is created so a bad date/time or a full slot is fixed first.
    const loc = locations.find((l) => l.id === newPatientDraft.locationId) ?? (locations.length === 1 ? locations[0] : null);
    const settings = loc?.officeHours ? { ...globalScheduleSettings, officeHours: loc.officeHours } : globalScheduleSettings;
    const reviewed = reviewCasePopup(
      {
        attorney: newPatientDraft.attorney,
        attorneyPhone: newPatientDraft.attorneyPhone,
        dateOfLoss: newPatientDraft.dateOfLoss,
        evalDate: newPatientDraft.evalDate,
        evalTime: newPatientDraft.evalTime,
      },
      {
        bookAnyway: newPatientBookAnyway === newPatientSlotKey,
        appointments: scheduleAppointments,
        settings,
        types: appointmentTypes,
      },
    );
    if (!reviewed.ok) {
      setNewPatientMessage(reviewed.message);
      setCaseMessage(reviewed.message);
      setCaseConflict(reviewed.conflict ?? null);
      setCasePopup({ source: "new" });
      return;
    }
    const firstVisit = reviewed.visit;

    const attorneyName = newPatientDraft.isCashPatient
      ? ""
      : cleanAttorneyLabel(newPatientDraft.attorney || "Self");
    const attorneyPhone = newPatientDraft.isCashPatient
      ? ""
      : formatUsPhoneInput(newPatientDraft.attorneyPhone);
    const createdPatient = createPatientRecord({
      firstName,
      lastName,
      sex: newPatientDraft.sex || undefined,
      maritalStatus: newPatientDraft.maritalStatus || undefined,
      attorney: attorneyName,
      dob: newPatientDraft.dob,
      dateOfLoss: newPatientDraft.isCashPatient ? "" : newPatientDraft.dateOfLoss,
      // + Case with an exam date stores that date as the Initial Exam. Left
      // blank, every reader still shows the New Patient visit's date.
      initialExam: newPatientDraft.isCashPatient ? "" : reviewed.initialExamIso,
      phone: formatUsPhoneInput(newPatientDraft.phone),
      email: newPatientDraft.email.trim(),
      address: composePatientAddress(
        newPatientDraft.addressStreet,
        newPatientDraft.addressUnit,
        newPatientDraft.addressCity,
        newPatientDraft.addressState,
        newPatientDraft.addressZip,
      ),
      // A new case starts the same way every time: open, lien pending,
      // and nothing booked — so the case status, the lien and the
      // "Schedule Initial Visit" step all start themselves. All three are
      // changed on the patient file once things move.
      caseStatus: newCaseStatus,
      lienStatus: newPatientDraft.isCashPatient ? "" : newLienStatus,
      priorCare: "",
      notes: newPatientDraft.notes.trim(),
      isCashPatient: newPatientDraft.isCashPatient,
      locationId: newPatientDraft.locationId || undefined,
    });

    if (!createdPatient) {
      setNewPatientMessage("Could not create patient. Check required fields and try again.");
      return;
    }
    // Self Represented: an Attorney Phone typed in + Case is this patient's own, saved on their record.
    if (!newPatientDraft.isCashPatient && isSelfRepresentedAttorney(attorneyName) && attorneyPhone) {
      updatePatientRecordById(createdPatient.id, { matrix: selfRepresentedContactPatch(attorneyPhone, readSelfRepresentedContact(createdPatient.matrix).email) });
    }

    // Book the first visit. The patient is already saved; if this fails we
    // say so and leave the patient in place (book it from the Schedule).
    if (firstVisit) {
      const record: ScheduleAppointmentRecord = {
        id: createAppointmentId(),
        patientId: createdPatient.id,
        patientName: createdPatient.fullName,
        provider: newPatientDraft.evalProvider.trim(),
        location: newPatientDraft.evalLocation.trim(),
        appointmentType: firstVisit.type,
        caseLabel: newPatientDraft.isCashPatient ? "" : scheduleCaseLabel(createdPatient.dateOfLoss, createdPatient.fullName),
        room: "",
        date: firstVisit.iso,
        startTime: firstVisit.time,
        durationMin: firstVisit.durationMin,
        status: "Scheduled",
        note: "",
        // "Book anyway" = the Schedule's override (same flag the Schedule and G.O.A.T. save).
        overrideOfficeHours: firstVisit.override,
      };
      try {
        addAppointments([record]);
      } catch (error) {
        setNewPatientBookingIssue({ patientId: createdPatient.id, name: createdPatient.fullName, reason: error instanceof Error ? error.message : "the schedule couldn't be saved" });
        setNewPatientMessage("");
        return;
      }
    }

    setShowNewPatientModal(false);
    setNewPatientMessage("");
    // ?addContact=1 asks the page to offer "Add to Contacts?" once. With
    // patient folders on, Create Patient opens the Patient Profile; with
    // folders off, the case page as before.
    const landingHref = newPatientLandingHref(createdPatient.id, patients, patientFoldersEnabled());
    rememberPendingPatientContact(createdPatient.id, landingHref.split("?")[0]?.replace("/patients/", "") ?? "");
    const gap = newPatientDraft.isCashPatient ? null : attorneyContactGap(contacts, attorneyName, attorneyPhone);
    if (gap) {
      contactGapCaseIdRef.current = createdPatient.id;
      pendingLandingHrefRef.current = landingHref;
      setContactGap(gap);
      return;
    }
    router.push(landingHref);
  };

  const newPatientCaseNumberPreview = useMemo(
    () =>
      buildCaseNumberPreview(
        newPatientDraft.dateOfLoss,
        newPatientDraft.lastName,
        newPatientDraft.firstName,
      ),
    [newPatientDraft.dateOfLoss, newPatientDraft.firstName, newPatientDraft.lastName],
  );

  const detailRows = useMemo(
    () =>
      detailRowsTemplate.map((row) =>
        row.key === "lien"
          ? {
              ...row,
              label: lienLabel,
            }
          : row,
      ),
    [lienLabel],
  );

  const years = useMemo(
    () => {
      // Always offer this year, even before anyone has been seen in it —
      // it's the default, so it has to be in the list.
      const collected = new Set<string>([currentYear]);
      for (const patient of patients) {
        const y =
          extractYearFromDateString(initialExamOf(patient, initialExamIndex)) ||
          extractYearFromDateString(patient.dateOfLoss) ||
          extractYearFromDateString(patient.lastUpdate ?? "");
        if (y) collected.add(y);
      }
      // Newest year first so the dropdown opens to recent years
      const sorted = Array.from(collected).sort((a, b) => Number(b) - Number(a));
      return ["ALL", ...sorted];
    },
    [patients, currentYear, initialExamIndex],
  );

  const attorneyOptions = useMemo(() => {
    const deduped = new Map<string, string>();
    patients.forEach((patient) => {
      const cleanName = cleanAttorneyLabel(patient.attorney);
      const key = normalizeAttorneyKey(cleanName);
      if (key && !deduped.has(key)) {
        deduped.set(key, cleanName);
      }
    });
    return ["ALL", ...Array.from(deduped.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))];
  }, []);

  const statusFilterOptions = useMemo(
    () => caseStatuses.map((statusConfig) => statusConfig.name),
    [caseStatuses],
  );

  const statusConfigByName = useMemo(
    () => new Map(caseStatuses.map((statusConfig) => [statusConfig.name.toLowerCase(), statusConfig] as const)),
    [caseStatuses],
  );
  const closedCaseStatuses = useMemo(
    () => caseStatuses.filter((statusConfig) => statusConfig.isCaseClosed).map((statusConfig) => statusConfig.name),
    [caseStatuses],
  );
  const followUpSettings = dashboardWorkspaceSettings.patientFollowUp;
  const enabledFollowUpCategories = useMemo(() => {
    const labels: string[] = [];
    if (followUpSettings.includeXray) {
      labels.push("X-Ray");
    }
    if (followUpSettings.includeMriCt) {
      labels.push("MRI / CT");
    }
    if (followUpSettings.includeSpecialist) {
      labels.push("Specialist");
    }
    if (followUpSettings.includeLienLop) {
      labels.push(lienLabel);
    }
    return labels;
  }, [
    followUpSettings.includeLienLop,
    followUpSettings.includeMriCt,
    followUpSettings.includeSpecialist,
    followUpSettings.includeXray,
    lienLabel,
  ]);

  const applyFilters = () => {
    setYear(yearDraft);
    setAttorney(attorneyDraft);
    setStatus(statusDraft);
  };

  const reviewOf = useCallback(
    (patient: PatientRecord): string => normalizeReviewStatus(reviewOverrides[patient.id] ?? patient.matrix?.review),
    [reviewOverrides],
  );

  // Compliance as shown now: a just-picked value wins until the saved patient catches up.
  const complianceOf = useCallback(
    (patient: PatientRecord): string => complianceOverrides[patient.id] ?? patient.compliance ?? "",
    [complianceOverrides],
  );

  const complianceCanEdit = complianceAccess(complianceEnabled, canEdit("patients")).canEdit;
  const handleListComplianceChange = (patient: PatientRecord, next: string) => {
    if (!complianceCanEdit) return;
    setComplianceOverrides((current) => ({ ...current, [patient.id]: next }));
    try {
      // "" clears it (written as null); only this one field is patched.
      updatePatientRecordById(patient.id, { compliance: normalizeCompliance(next) ?? "" });
    } catch (err) {
      console.error("[patients] compliance update failed:", err);
    }
  };

  const handleListReviewChange = (patient: PatientRecord, next: string) => {
    setReviewOverrides((current) => ({ ...current, [patient.id]: next }));
    try {
      // matrix is merged, so this only touches review.
      updatePatientRecordById(patient.id, { matrix: { review: next } });
    } catch (err) {
      console.error("[patients] review update failed:", err);
    }
  };

  // The Review column only appears while filtering by a review status, so the
  // everyday list stays uncluttered and review follow-up still has its pills.
  const visibleColumns = useMemo(
    () =>
      columnOrder.filter(
        (colId) =>
          (colId !== "review" || reviewFilter !== "ALL") &&
          (colId !== "compliance" || complianceEnabled),
      ),
    [columnOrder, reviewFilter, complianceEnabled],
  );

  const visitsByPatientId = useMemo(() => {
    const map = new Map<string, Array<{ date: string; status?: string }>>();
    for (const appointment of scheduleAppointments) {
      if (!appointment.patientId) continue;
      const list = map.get(appointment.patientId) ?? [];
      list.push({ date: appointment.date, status: appointment.status });
      map.set(appointment.patientId, list);
    }
    return map;
  }, [scheduleAppointments]);

  const examOrFirstVisitOf = (patient: PatientRecord) =>
    nonPiExamOrFirstVisit(initialExamOf(patient, initialExamIndex), visitsByPatientId.get(patient.id) ?? []);

  const filteredPatients = useMemo(() => {
    const q = searchDraft.trim().toLowerCase();
    // Month-range bounds within the selected year (only meaningful when a
    // specific Year is chosen). From alone = single month; From+To = span.
    const fromN = Number(fromMon) || 0;
    const toN = Number(toMon) || 0;
    const startMon = fromN || toN; // prefer From; fall back to To
    const endMon = toN || fromN; // prefer To; fall back to From
    const monthRangeActive = year !== "ALL" && startMon > 0;
    const filtered = patients.filter((patient) => {
      // Skip soft-deleted patients
      if (patient.deleted) return false;
      // Case List List/Detail/Case Flow/To Do stay PI (section starts as "pi").
      // The Non-PI tab and Patient List Cash filter use section === "cash".
      if (section === "pi" && isNonPiPatient(patient)) return false;
      if (section === "cash" && !isNonPiPatient(patient)) return false;

      // Patient List and Case List share matchesPatientListQuery (name + attorney).
      // The Non-PI tab also searches phone, since those rows have no attorney.
      // Words followed by a space are whole words ("armen " ≠ Armenuhi).
      const matchesSearch =
        section === "cash"
          ? matchesPatientListQuery(searchDraft, [patient.fullName, patient.phone])
          : matchesPatientListQuery(searchDraft, [patient.fullName, patient.attorney]);

      // Filter by INITIAL EXAM date (year + optional month range within
      // it), falling back to the date of injury — a patient taken in today
      // has no initial exam yet and must not drop out of this year's list.
      // First real date of: initial exam, date of injury, or (added before any
      // case details) the day they were added. -1 = no date, so skip it.
      const examYm =
        [
          initialExamOf(patient, initialExamIndex),
          section === "cash" ? nonPiExamOrFirstVisit("", visitsByPatientId.get(patient.id) ?? []) : "",
          patient.dateOfLoss,
          patient.lastUpdate ?? "",
        ]
          .map(extractYearMonthNumber)
          .find((n) => n > 0) ?? -1;
      const matchesYear =
        year === "ALL" ||
        (examYm > 0 && String(Math.floor(examYm / 100)) === year);

      let matchesMonthRange = true;
      if (monthRangeActive) {
        const mon = examYm > 0 ? examYm % 100 : -1;
        matchesMonthRange = mon >= startMon && mon <= endMon;
      }

      const matchesAttorney =
        attorney === "ALL" ||
        normalizeAttorneyKey(patient.attorney) === normalizeAttorneyKey(attorney);

      const matchesStatus = status === "ALL" || patient.caseStatus === status;
      // Switching the column off also switches its filter off.
      const matchesCompliance =
        !complianceEnabled || matchesComplianceFilter(complianceOf(patient), complianceFilter, complianceOptions);
      const matchesReview =
        reviewFilter === "ALL" ||
        // "Request" means ready to ask: still at Request, and the case isn't
        // Active or Dropped (those shouldn't be asked yet / at all).
        (reviewFilter === REVIEW_REQUEST
          ? isReadyToRequestReview(patient.caseStatus, reviewOf(patient))
          : reviewOf(patient) === reviewFilter);

      // Location filter (only when multi-location is on and a specific
      // location is selected). "" selected = all locations.
      // Patients with no office (or a removed one) show under every office.
      const matchesLocation =
        !multiLocation || matchesOfficeFilter(patient.locationId, selectedLocationId, locations.map((l) => l.id));

      // A search looks across every year — the year filter is about what
      // the list opens on, not a wall around what can be found.
      const withinDates = q ? true : matchesYear && matchesMonthRange;
      return (
        matchesSearch && withinDates && matchesAttorney && matchesStatus && matchesCompliance && matchesReview && matchesLocation
      );
    });

    // Sort
    // Dates are stored as strings in several historical shapes — `MM/DD/YYYY`,
    // `M/D/YY`, ISO `YYYY-MM-DD`, and any of those with trailing notes appended
    // (e.g. "04/02/2026 (rescheduled)"). We must accept ALL of them or rows
    // silently sort to "missing" (-1) and end up out of order. This previously
    // caused initial-exam sort to drop ISO-stored or note-suffixed rows into
    // the wrong position. We mirror the same leading-date detection that
    // `formatLeadingDateDisplay` already uses for rendering.
    const usDateToSortKey = (raw: string | undefined): number => {
      if (!raw) return -1;
      const trimmed = raw.trim();
      if (!trimmed || trimmed === "-") return -1;
      // ISO leading: YYYY-MM-DD optionally followed by anything
      const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (isoMatch) {
        const year = Number(isoMatch[1]);
        const month = Number(isoMatch[2]);
        const day = Number(isoMatch[3]);
        if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
          return year * 10000 + month * 100 + day;
        }
        return -1;
      }
      // US leading: M/D/YY or M/D/YYYY optionally followed by anything
      const usMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
      if (!usMatch) return -1;
      const month = Number(usMatch[1]);
      const day = Number(usMatch[2]);
      let year = Number(usMatch[3]);
      if (year < 100) year += 2000;
      if (!Number.isFinite(month) || !Number.isFinite(day) || !Number.isFinite(year)) return -1;
      return year * 10000 + month * 100 + day;
    };
    // Empty dates always sort to the BOTTOM regardless of asc/desc, so a
    // brand-new patient with no Initial Exam date doesn't fall to the top
    // when sorting newest-first.
    const compareUsDates = (aRaw: string | undefined, bRaw: string | undefined) => {
      const aKey = usDateToSortKey(aRaw);
      const bKey = usDateToSortKey(bRaw);
      const aMissing = aKey < 0;
      const bMissing = bKey < 0;
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;  // a goes after b
      if (bMissing) return -1; // b goes after a
      return aKey - bKey;
    };

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      let datesNeutral = false; // when true, don't flip cmp for desc order
      if (sortColumn === "patient") {
        cmp = a.fullName.localeCompare(b.fullName, undefined, { sensitivity: "base" });
      } else if (sortColumn === "attorney") {
        cmp = cleanAttorneyLabel(a.attorney).localeCompare(cleanAttorneyLabel(b.attorney), undefined, { sensitivity: "base" });
      } else if (sortColumn === "dateOfLoss") {
        cmp = compareUsDates(a.dateOfLoss, b.dateOfLoss);
        datesNeutral = true;
      } else if (sortColumn === "initialExam") {
        cmp = compareUsDates(initialExamOf(a, initialExamIndex), initialExamOf(b, initialExamIndex));
        datesNeutral = true;
      } else if (sortColumn === "status") {
        cmp = statusLabel(a.caseStatus).localeCompare(statusLabel(b.caseStatus));
      } else if (sortColumn === "compliance") {
        cmp = complianceRank(complianceOf(a), complianceOptions) - complianceRank(complianceOf(b), complianceOptions);
      } else if (sortColumn === "review") {
        cmp = reviewOf(a).localeCompare(reviewOf(b));
      }
      if (datesNeutral) {
        // Anchor missing dates to the bottom: if exactly one is missing the
        // comparator already returned ±1; preserve that orientation regardless
        // of asc/desc so empty rows never bubble to the top.
        const aMissing =
          sortColumn === "initialExam"
            ? usDateToSortKey(initialExamOf(a, initialExamIndex)) < 0
            : usDateToSortKey(a.dateOfLoss) < 0;
        const bMissing =
          sortColumn === "initialExam"
            ? usDateToSortKey(initialExamOf(b, initialExamIndex)) < 0
            : usDateToSortKey(b.dateOfLoss) < 0;
        if (aMissing !== bMissing) {
          return aMissing ? 1 : -1;
        }
      }
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- officeOverrides re-runs the filter after an office-cell save (the patient list is module-level)
  }, [attorney, searchDraft, status, complianceEnabled, complianceFilter, complianceOf, complianceOptions, reviewFilter, reviewOf, year, fromMon, toMon, sortColumn, sortAsc, section, mode, multiLocation, selectedLocationId, locations, initialExamIndex, officeOverrides, listVersion, visitsByPatientId]);

  const intakePatients = useMemo(
    () => filteredPatients.filter((patient) => isInNewPatientIntake(patient, intakeVisitIndex)),
    [filteredPatients, intakeVisitIndex],
  );
  const listedPatients = useMemo(
    () => filteredPatients.filter((patient) => !isInNewPatientIntake(patient, intakeVisitIndex)),
    [filteredPatients, intakeVisitIndex],
  );
  const caseAttorneyOptions = useMemo<CaseAttorneyOption[]>(
    () =>
      attorneyContacts.map((contact) => ({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
      })),
    [attorneyContacts],
  );

  const openCasePopup = (next: { source: "new" } | { source: "intake"; patientId: string } | { source: "add" }) => {
    setCaseMessage("");
    setCaseConflict(null);
    if (next.source === "add") setAddCasePatientId("");
    setCasePopup(next);
  };

  const casePopupNames = () => {
    if (casePopup?.source === "intake") {
      const patient = patients.find((row) => row.id === casePopup.patientId);
      return patient ? splitFullName(patient.fullName) : { firstName: "", lastName: "" };
    }
    if (casePopup?.source === "add") {
      const patient = patients.find((row) => row.id === addCasePatientId);
      return patient ? splitFullName(patient.fullName) : { firstName: "", lastName: "" };
    }
    return { firstName: newPatientDraft.firstName, lastName: newPatientDraft.lastName };
  };

  const casePopupInitial = (): CasePopupDraft => {
    if (casePopup?.source === "intake") {
      const patient = patients.find((row) => row.id === casePopup.patientId);
      // "Self" / "pro se" stay on the draft so the dropdown selects SELF
      // instead of looking blank or like a name someone typed.
      const attorney = patient?.attorney ?? "";
      const matched = !isSelfRepresentedAttorney(attorney)
        ? attorneyContacts.find((contact) => normalizeAttorneyKey(contact.name) === normalizeAttorneyKey(attorney))
        : undefined;
      const doi = patient?.dateOfLoss ?? "";
      return {
        attorney,
        attorneyPhone: matched
          ? formatUsPhoneInput(matched.phone)
          : isSelfRepresentedAttorney(attorney)
            ? formatUsPhoneInput(readSelfRepresentedContact(patient?.matrix).phone)
            : "",
        dateOfLoss: isoToUsDate(doi) || (/^\d{2}\/\d{2}\/\d{4}$/.test(doi) ? doi : ""),
        evalDate: "",
        evalTime: "",
      };
    }
    return {
      attorney: newPatientDraft.attorney,
      attorneyPhone: newPatientDraft.attorneyPhone,
      dateOfLoss: newPatientDraft.dateOfLoss,
      evalDate: newPatientDraft.evalDate,
      evalTime: newPatientDraft.evalTime,
    };
  };

  const offerAttorneyContact = (caseId: string, name: string, phone: string) => {
    const gap = attorneyContactGap(contacts, cleanAttorneyLabel(name), formatUsPhoneInput(phone));
    if (!gap) return;
    contactGapCaseIdRef.current = caseId;
    setContactGap(gap);
  };

  const settingsForLocation = (locationId: string) => {
    const loc = locations.find((l) => l.id === locationId) ?? (locations.length === 1 ? locations[0] : null);
    return loc?.officeHours ? { ...globalScheduleSettings, officeHours: loc.officeHours } : globalScheduleSettings;
  };

  const saveCasePopup = (draft: CasePopupDraft, bookAnyway: boolean) => {
    const intakeId = casePopup?.source === "intake" ? caseIdForPatientRef(casePopup.patientId) : "";
    const locationId = intakeId
      ? patients.find((row) => row.id === intakeId)?.locationId || newPatientDraft.locationId
      : newPatientDraft.locationId;
    // + Case on an existing intake patient: if that patient already has a live
    // visit on the Initial Exam date, keep it. Their own visit makes the slot
    // look "taken", so don't block the save on that conflict.
    const examIsoForExisting = intakeId ? mdyToIso(draft.evalDate) : "";
    const existingVisit = intakeId && examIsoForExisting
      ? findPatientAppointmentOnDate(scheduleAppointments, intakeId, examIsoForExisting)
      : undefined;
    let reviewed = reviewCasePopup(draft, {
      bookAnyway: bookAnyway || Boolean(existingVisit),
      appointments: scheduleAppointments,
      settings: settingsForLocation(locationId),
      types: appointmentTypes,
    });
    if (!reviewed.ok) {
      setCaseMessage(reviewed.message);
      setCaseConflict(reviewed.conflict ?? null);
      return;
    }
    if (!intakeId) {
      setNewPatientDraft((current) => ({
        ...current,
        attorney: draft.attorney,
        attorneyPhone: draft.attorneyPhone,
        dateOfLoss: draft.dateOfLoss,
        evalDate: draft.evalDate,
        evalTime: draft.evalTime,
      }));
      const key = `${draft.evalDate}|${draft.evalTime}|${newPatientDraft.locationId}`;
      setNewPatientBookAnyway(reviewed.visit?.override ? key : "");
      setCasePopup(null);
      setCaseMessage("");
      setCaseConflict(null);
      return;
    }
    const patient = patients.find((row) => row.id === intakeId);
    if (!patient) {
      setCasePopup(null);
      return;
    }
    const attorneyName = isSelfRepresentedAttorney(draft.attorney)
      ? SELF_ATTORNEY_VALUE
      : cleanAttorneyLabel(draft.attorney || patient.attorney || "Self");
    const intakeSelfPhone = isSelfRepresentedAttorney(attorneyName) ? formatUsPhoneInput(draft.attorneyPhone) : "";
    updatePatientRecordById(intakeId, {
      attorney: attorneyName || "Self",
      dateOfLoss: reviewed.dateOfLossIso,
      lastUpdate: new Date().toISOString().slice(0, 10),
      ...(reviewed.initialExamIso || intakeSelfPhone
        ? {
            matrix: {
              ...(reviewed.initialExamIso ? { initialExam: reviewed.initialExamIso } : {}),
              ...(intakeSelfPhone ? selfRepresentedContactPatch(intakeSelfPhone, readSelfRepresentedContact(patient.matrix).email) : {}),
            },
          }
        : {}),
    });
    // Move any appointment saved under this patient's profile id (pf-<id>)
    // onto the case id, so the case page lists it.
    const relinkIds = new Set(profileLinkedRowIds(scheduleAppointments, intakeId));
    if (relinkIds.size > 0) {
      updateManyAppointments(
        (entry) => relinkIds.has(entry.id),
        (entry) => ({ ...entry, patientId: intakeId }),
      );
    }
    if (reviewed.visit) {
      // One New Patient visit per Initial Exam date: any live visit this
      // patient already has that day (under the case id or its pf- profile
      // id) is kept instead of booking a duplicate.
      const already = Boolean(existingVisit) || Boolean(findPatientAppointmentOnDate(scheduleAppointments, intakeId, reviewed.visit.iso));
      if (!already) {
        const office = loadOfficeSettings();
        try {
          addAppointments([
            {
              id: createAppointmentId(),
              patientId: intakeId,
              patientName: patient.fullName,
              provider: office.doctorName?.trim() ?? "",
              location: office.officeName?.trim() ?? "",
              appointmentType: reviewed.visit.type,
              caseLabel: scheduleCaseLabel(reviewed.dateOfLossIso, patient.fullName),
              room: "",
              date: reviewed.visit.iso,
              startTime: reviewed.visit.time,
              durationMin: reviewed.visit.durationMin,
              status: "Scheduled",
              note: "",
              overrideOfficeHours: reviewed.visit.override,
            },
          ]);
        } catch (error) {
          setCaseMessage(error instanceof Error ? error.message : "The schedule couldn't be saved.");
          return;
        }
      }
    }
    setCasePopup(null);
    setCaseMessage("");
    setCaseConflict(null);
    const patientHref = patientContactOfferPending([intakeId, `pf-${intakeId}`]) ? caseAddContactHref(intakeId) : "";
    if (patientHref) {
      rememberPendingPatientContact(intakeId);
      pendingLandingHrefRef.current = patientHref;
    }
    offerAttorneyContact(intakeId, attorneyName, draft.attorneyPhone);
    if (patientHref && !attorneyContactGap(contacts, attorneyName, draft.attorneyPhone)) {
      pendingLandingHrefRef.current = "";
      router.push(patientHref);
    }
  };

  const addCasePeople = useMemo(() => {
    const seen = new Set<string>();
    const out: { id: string; name: string; dob: string }[] = [];
    for (const patient of patients) {
      if (patient.deleted) continue;
      const key = `${patient.fullName.trim().toLowerCase()}|${patient.dob ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: patient.id, name: patient.fullName, dob: patient.dob ?? "" });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [listVersion]);

  const saveAddedCase = (draft: CasePopupDraft, bookAnyway: boolean) => {
    const base = patients.find((row) => row.id === addCasePatientId);
    if (!base) {
      setCaseMessage("Choose a patient.");
      return;
    }
    const locationId = base.locationId || "";
    const reviewed = reviewCasePopup(draft, {
      bookAnyway,
      appointments: scheduleAppointments,
      settings: settingsForLocation(locationId),
      types: appointmentTypes,
    });
    if (!reviewed.ok) {
      setCaseMessage(reviewed.message);
      setCaseConflict(reviewed.conflict ?? null);
      return;
    }
    const cash = draft.kind === "cash";
    const names = splitFullName(base.fullName);
    const created = createPatientRecord({
      firstName: names.firstName,
      lastName: names.lastName,
      dob: base.dob,
      sex: base.sex,
      maritalStatus: base.maritalStatus,
      phone: base.phone,
      email: base.email,
      address: base.address,
      attorney: cash ? "" : cleanAttorneyLabel(draft.attorney || "Self") || "Self",
      dateOfLoss: cash ? "" : draft.dateOfLoss,
      initialExam: reviewed.initialExamIso,
      isCashPatient: cash,
      locationId,
    });
    if (!created) {
      setCaseMessage("Could not add that case.");
      return;
    }
    const addedSelfPhone = !cash && isSelfRepresentedAttorney(draft.attorney) ? formatUsPhoneInput(draft.attorneyPhone) : "";
    if (addedSelfPhone) {
      updatePatientRecordById(created.id, { matrix: selfRepresentedContactPatch(addedSelfPhone, readSelfRepresentedContact(created.matrix).email) });
    }
    if (reviewed.visit) {
      const office = loadOfficeSettings();
      try {
        addAppointments([
          {
            id: createAppointmentId(),
            patientId: created.id,
            patientName: created.fullName,
            provider: office.doctorName?.trim() ?? "",
            location: office.officeName?.trim() ?? "",
            appointmentType: reviewed.visit.type,
            caseLabel: scheduleCaseLabel(reviewed.dateOfLossIso, created.fullName),
            room: "",
            date: reviewed.visit.iso,
            startTime: reviewed.visit.time,
            durationMin: reviewed.visit.durationMin,
            status: "Scheduled",
            note: "",
            overrideOfficeHours: reviewed.visit.override,
          },
        ]);
      } catch (error) {
        setCaseMessage(error instanceof Error ? error.message : "The schedule couldn't be saved.");
        return;
      }
    }
    setCasePopup(null);
    setAddCasePatientId("");
    setCaseMessage("");
    setCaseConflict(null);
    const patientHref = patientContactOfferPending([base.id, created.id, `pf-${base.id}`]) ? caseAddContactHref(created.id) : "";
    if (patientHref) {
      rememberPendingPatientContact(created.id);
      pendingLandingHrefRef.current = patientHref;
    }
    if (!cash) offerAttorneyContact(created.id, draft.attorney, draft.attorneyPhone);
    if (patientHref && (cash || !attorneyContactGap(contacts, draft.attorney, draft.attorneyPhone))) {
      pendingLandingHrefRef.current = "";
      router.push(patientHref);
    }
  };
  const returningMatches = useMemo(
    () =>
      findReturningPatients(patients, {
        firstName: newPatientDraft.firstName,
        lastName: newPatientDraft.lastName,
      }),
    [newPatientDraft.firstName, newPatientDraft.lastName, listVersion],
  );
  const returningKey = returningNameKey(newPatientDraft.firstName, newPatientDraft.lastName);
  const fillReturningPatient = (id: string) => {
    const patient = patients.find((row) => row.id === id);
    if (!patient) return;
    setNewPatientDraft((current) => fillEmptyDemographics(current, demographicsFromPatient(patient)));
    setReturningDismissed(returningKey);
  };
  const newPatientDuplicates = useMemo(
    () =>
      findDuplicateCases(patients, {
        firstName: newPatientDraft.firstName,
        lastName: newPatientDraft.lastName,
        dateOfLoss: newPatientDraft.dateOfLoss,
      }),
    [newPatientDraft.firstName, newPatientDraft.lastName, newPatientDraft.dateOfLoss, listVersion],
  );

  const toggleSort = (col: ListColumnId) => {
    // Remembered per browser (outside the workspace cloud snapshot).
    const next = nextSort({ column: sortColumn, asc: sortAsc }, col);
    setSortColumn(next.column);
    setSortAsc(next.asc);
    savePatientListSort(next);
  };

  const handleColumnDragStart = (col: ListColumnId) => {
    setDragColumnId(col);
  };
  const handleColumnDragOver = (e: React.DragEvent, col: ListColumnId) => {
    e.preventDefault();
    if (!dragColumnId || dragColumnId === col) return;
    setColumnOrder((prev) => {
      const next = [...prev];
      const fromIndex = next.indexOf(dragColumnId);
      const toIndex = next.indexOf(col);
      if (fromIndex === -1 || toIndex === -1) return prev;
      next.splice(fromIndex, 1);
      next.splice(toIndex, 0, dragColumnId);
      saveColumnOrder(next);
      return next;
    });
  };
  const handleColumnDragEnd = () => {
    setDragColumnId(null);
  };

  const updateCfSortLevel = (index: number, patch: Partial<CfSortLevel>) => {
    const next = cfSortLevels.map((level, i) => (i === index ? { ...level, ...patch } : level));
    persistCfSortLevels(next);
  };
  const removeCfSortLevel = (index: number) => {
    if (cfSortLevels.length <= 1) return;
    persistCfSortLevels(cfSortLevels.filter((_, i) => i !== index));
  };
  const addCfSortLevel = () => {
    if (cfSortLevels.length >= CF_MAX_SORT_LEVELS) return;
    const used = new Set(cfSortLevels.map((l) => l.column));
    const nextCol = defaultCfColumnOrder.find((c) => !used.has(c)) ?? defaultCfColumnOrder[0];
    persistCfSortLevels([...cfSortLevels, { column: nextCol, asc: true }]);
  };

  // Case Flow column drag handlers
  const handleCfDragStart = (col: CfColumnId) => setCfDragColumnId(col);
  const handleCfDragOver = (e: React.DragEvent, col: CfColumnId) => {
    e.preventDefault();
    if (!cfDragColumnId || cfDragColumnId === col) return;
    setCfColumnOrder((prev) => {
      const next = [...prev];
      const fromIndex = next.indexOf(cfDragColumnId);
      const toIndex = next.indexOf(col);
      if (fromIndex === -1 || toIndex === -1) return prev;
      next.splice(fromIndex, 1);
      next.splice(toIndex, 0, cfDragColumnId);
      saveCfColumnOrder(next);
      return next;
    });
  };
  const handleCfDragEnd = () => setCfDragColumnId(null);

  // Who already has a visit on the books. A canceled or no-showed
  // appointment doesn't count — those patients still need booking.
  const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

  const patientIdsWithVisit = useMemo(() => {
    const ids = new Set<string>();
    // Legacy appointments (pre-dating the patientId field) carry only a
    // name. Resolve those too, or those patients look unbooked forever.
    const bookedNames = new Set<string>();
    for (const appointment of scheduleAppointments) {
      if (appointment.status === "Canceled" || appointment.status === "No Show") continue;
      if (appointment.patientId) ids.add(appointment.patientId);
      else if (appointment.patientName) bookedNames.add(normalizeName(appointment.patientName));
    }
    if (bookedNames.size > 0) {
      for (const patient of patients) {
        if (bookedNames.has(normalizeName(patient.fullName))) ids.add(patient.id);
      }
    }
    return ids;
    // `patients` is a module-level list, not React state — it can't be a
    // dependency. The appointment list changing is what re-runs this.
  }, [scheduleAppointments]);

  // Same split as the Patient List: patients still in New Patient Intake stay only there.
  const followUpItems = useMemo(() => {
    return buildFollowUpItems(listedPatients, {
      // Same rules G.O.A.T.'s case-pipeline answers use (lib/case-flow-options).
      ...caseFlowOptions(followUpSettings, closedCaseStatuses, followUpOverridesByPatientId),
      patientIdsWithVisit,
      // Initial Visit is checked off by the Patient Info Initial Exam date.
      effectiveInitialExam: (patient) => initialExamOf(patient, initialExamIndex),
      clearedIds,
    });
  }, [
    followUpSettings,
    closedCaseStatuses,
    listedPatients,
    patientIdsWithVisit,
    initialExamIndex,
    followUpSettings.includeLienLop,
    followUpSettings.includeMriCt,
    followUpSettings.includeSpecialist,
    followUpSettings.includeXray,
    followUpSettings.lienLopClearStatuses,
    followUpSettings.xrayClearStatuses,
    followUpSettings.mriCtClearStatuses,
    followUpSettings.specialistClearStatuses,
    followUpSettings.mriAppearMode,
    followUpSettings.mriAppearDays,
    followUpSettings.mriCtClearedBy,
    followUpSettings.specialistAppearWhen,
    followUpSettings.specialistClearedBy,
    followUpSettings.xrayAppearAuto,
    followUpSettings.xrayClearedBy,
    followUpOverridesByPatientId,
    clearedIds,
  ]);

  const followUpCounts = useMemo(
    () => ({
      total: followUpItems.length,
      xray: followUpItems.filter((entry) => entry.category === "X-Ray").length,
      mri: followUpItems.filter((entry) => entry.category === "MRI / CT").length,
      specialist: followUpItems.filter((entry) => entry.category === "Specialist").length,
      lienLop: followUpItems.filter((entry) => entry.category === "Lien / LOP").length,
      initialVisit: followUpItems.filter((entry) => entry.category === "Initial Visit").length,
    }),
    [followUpItems],
  );

  const sortedFollowUpItems = useMemo(() => {
    // Category sort follows the office workflow, not the alphabet:
    // paperwork (Lien) first, then initial imaging (X-Ray), advanced
    // imaging (MRI/CT), then specialist referral. Anything unexpected
    // sorts after the known ones.
    const categoryOrder: Record<string, number> = {
      // Nothing matters before the patient is actually booked in.
      "Initial Visit": 0,
      "Lien / LOP": 1,
      "X-Ray": 2,
      "MRI / CT": 3,
      Specialist: 4,
    };
    const categoryRank = (value: string) =>
      value in categoryOrder ? categoryOrder[value] : 99;
    const compareBy = (
      a: (typeof followUpItems)[number],
      b: (typeof followUpItems)[number],
      column: CfColumnId,
      asc: boolean,
    ) => {
      if (column === "patient") return a.patientName.localeCompare(b.patientName);
      if (column === "caseNumber") return (a.caseNumber || "").localeCompare(b.caseNumber || "");
      if (column === "attorney") return (a.attorney || "").localeCompare(b.attorney || "");
      if (column === "category") return categoryRank(a.category) - categoryRank(b.category);
      if (column === "sentTo") {
        // Blank ("—") rows always sort last, whichever direction is picked.
        const left = (a.sentTo ?? "").trim();
        const right = (b.sentTo ?? "").trim();
        if (!left && !right) return 0;
        if (!left) return asc ? 1 : -1;
        if (!right) return asc ? -1 : 1;
        return left.localeCompare(right, undefined, { sensitivity: "base" });
      }
      if (column === "followUp") return a.stage.localeCompare(b.stage);
      if (column === "anchorDate") return (a.anchorDate || "").localeCompare(b.anchorDate || "");
      if (column === "age") return (a.daysFromAnchor ?? -99999) - (b.daysFromAnchor ?? -99999);
      if (column === "caseStatus") return statusLabel(a.caseStatus).localeCompare(statusLabel(b.caseStatus));
      return 0;
    };
    // Apply per-user category hide BEFORE sorting so the count of rows
    // shown matches the chip toggles exactly. Hidden categories don't
    // contribute to followUpCounts deliberately — the count badges
    // above the table reflect the underlying queue, not the filtered
    // view, so the user can still see "you have 3 lien items hidden".
    const items = followUpItems.filter(
      (entry) => !cfHiddenCategories.has(entry.category as CfFollowUpCategory),
    );
    items.sort((a, b) => {
      for (const level of cfSortLevels) {
        const cmp = compareBy(a, b, level.column, level.asc);
        const directed = level.asc ? cmp : -cmp;
        if (directed !== 0) return directed;
      }
      return 0;
    });
    return items;
  }, [followUpItems, cfSortLevels, cfHiddenCategories]);

  // --- Print (exactly the current view: same filters, sort, columns, all rows) ---
  const printFilterParts = () => {
    const q = searchDraft.trim();
    const monthSpan = (() => {
      const fromN = Number(fromMon) || 0;
      const toN = Number(toMon) || 0;
      const a = fromN || toN;
      const b = toN || fromN;
      if (!a || year === "ALL") return "";
      return a === b ? MONTH_NAMES[a - 1] : `${MONTH_NAMES[a - 1]}–${MONTH_NAMES[b - 1]}`;
    })();
    const loc = multiLocation && selectedLocationId ? locations.find((l) => l.id === selectedLocationId) : null;
    return [
      mode === "cases" && section === "cash" ? NON_PI_LABEL : mode === "cases" ? "PI" : section === "cash" ? "Cash" : section === "all" ? "All" : "PI",
      // While searching, the year is not applied (same as the list).
      q ? `Search: “${q}” · all years` : year !== "ALL" ? `Initial Exam: ${monthSpan ? `${monthSpan} ` : ""}${year}` : "All years",
      loc ? `Location: ${locationLabel(loc)}` : multiLocation && selectedLocationId === NO_OFFICE_FILTER ? `Location: ${NO_OFFICE_LABEL}` : "",
      attorney !== "ALL" ? `Attorney: ${cleanAttorneyLabel(attorney)}` : "",
      status !== "ALL" ? `Status: ${status}` : "",
      complianceEnabled && complianceFilter !== "ALL" ? `Compliance: ${complianceFilter === COMPLIANCE_NOT_SET ? COMPLIANCE_NOT_SET_LABEL : complianceLabel(complianceFilter, complianceOptions) || complianceFilter}` : "",
      reviewFilter !== "ALL" ? `Review: ${reviewFilter}${reviewFilter === REVIEW_REQUEST ? " (ready to ask)" : ""}` : "",
    ].filter(Boolean);
  };
  const extraCell = (patient: PatientRecord | undefined, id: PrintExtraId): string => {
    if (!patient) return "-";
    if (id === "attorneyPhone") {
      const key = normalizeAttorneyKey(patient.attorney);
      const contact = key && !isSelfRepresentedAttorney(patient.attorney)
        ? attorneyContacts.find((c) => normalizeAttorneyKey(c.name) === key)
        : undefined;
      if (isSelfRepresentedAttorney(patient.attorney)) return readSelfRepresentedContact(patient.matrix).phone || "-";
      return contact?.phone || "-";
    }
    if (id === "discharge") {
      const iso = patientDischargeIso(patient, dischargeIndex);
      return iso ? formatLeadingDateDisplay(iso) : "-";
    }
    if (id === "rbDate") return patient.matrix?.rbSent ? formatLeadingDateDisplay(patient.matrix.rbSent) : "-";
    // Same source the patient page's Billed box loads: billing record, else the saved field.
    const record = getPatientBillingRecord(patient.id);
    const raw = record ? record.billedAmount : Number.parseFloat(String(patient.matrix?.billed ?? "").replace(/[^0-9.]/g, ""));
    return Number.isFinite(raw) && (record || String(patient.matrix?.billed ?? "").trim()) ? printMoney(raw) : "-";
  };
  /** Screen columns + chosen extras: Attorney # right after Attorney (if shown), the rest at the end. */
  const withExtras = <T,>(
    base: Array<{ label: string; cell: (row: T) => string | PrintCell; isAttorney?: boolean }>,
    patientOf: (row: T) => PatientRecord | undefined,
    extras: PrintExtraId[],
  ) => {
    const cols = [...base];
    for (const id of extras) {
      const meta = PRINT_EXTRAS.find((e) => e.id === id)!;
      const col = { label: meta.label, cell: (row: T) => extraCell(patientOf(row), id) };
      const at = id === "attorneyPhone" ? cols.findIndex((c) => c.isAttorney) : -1;
      if (at >= 0) cols.splice(at + 1, 0, col);
      else cols.push(col);
    }
    return cols;
  };
  const sortWords = (label: string, asc: boolean, isDate: boolean) =>
    `${label} (${isDate ? (asc ? "oldest first" : "newest first") : asc ? "A–Z" : "Z–A"})`;

  const handlePrintList = (extras: PrintExtraId[]) => {
    const locationOf = (patient: PatientRecord) => {
      const loc = locations.find((l) => l.id === patient.locationId);
      return loc ? locationLabel(loc) : NO_OFFICE_LABEL;
    };
    const cellFor = (patient: PatientRecord, colId: ListColumnId): string | PrintCell => {
      if (colId === "patient") {
        const name = multiLocation ? `${patient.fullName} · ${locationOf(patient)}` : patient.fullName;
        return hasPatientPhone(patient.phone) ? { text: name, sub: patient.phone } : name;
      }
      if (colId === "initialExam") return formatLeadingDateDisplay(initialExamOf(patient, initialExamIndex) || "-");
      if (colId === "dateOfLoss") return formatUsDateDisplay(patient.dateOfLoss);
      if (colId === "attorney") return cleanAttorneyLabel(patient.attorney);
      if (colId === "status") return statusLabel(patient.caseStatus);
      if (colId === "compliance") return normalizeCompliance(complianceOf(patient)) ? complianceDisplay(complianceOf(patient), allComplianceOptions).label : "-";
      if (colId === "review") return reviewOf(patient);
      return "";
    };
    const isDate = sortColumn === "initialExam" || sortColumn === "dateOfLoss";
    const cols = withExtras<PatientRecord>(
      visibleColumns.map((colId) => ({ label: columnLabels[colId], cell: (p) => cellFor(p, colId), isAttorney: colId === "attorney" })),
      (p) => p,
      extras,
    );
    const html = buildPrintTableHtml({
      officeName: loadOfficeSettings().officeName,
      title: "Patients",
      description: [...printFilterParts(), `Sorted by ${sortWords(columnLabels[sortColumn], sortAsc, isDate)}`].join(" · "),
      columns: cols.map((c) => c.label),
      rows: listedPatients.map((patient) => cols.map((c) => c.cell(patient))),
      printedAt: formatPrintedAt(),
      rowNoun: "patient",
      emptyText: "No patients match the selected filters.",
    });
    printHtmlDocument(html);
  };

  const handlePrintCaseFlow = (extras: PrintExtraId[]) => {
    const cellFor = (item: (typeof sortedFollowUpItems)[number], colId: CfColumnId): string | PrintCell => {
      if (colId === "patient") return item.note ? { text: item.patientName, sub: item.note } : item.patientName;
      if (colId === "caseNumber") return item.caseNumber || "-";
      if (colId === "attorney") return item.attorney || "-";
      if (colId === "category") return item.category === "Lien / LOP" ? lienLabel : item.category;
      if (colId === "sentTo") return item.sentTo?.trim() || "—";
      if (colId === "followUp") return item.stage;
      if (colId === "anchorDate") return item.anchorDate ? formatUsDateDisplay(item.anchorDate) : "-";
      if (colId === "age") return followUpAgeLabel(item.daysFromAnchor, followUpSettings.staleDaysThreshold);
      return statusLabel(item.caseStatus);
    };
    // Same as the "Show:" chips on screen: every category not grayed out.
    const shown = cfFollowUpCategoryOrder
      .filter((c) => !cfHiddenCategories.has(c))
      .map((c) => (c === "Lien / LOP" ? lienLabel : c));
    const sortText = cfSortLevels
      .map((l) =>
        // Age counts days since the date, so a smaller age is newer.
        sortWords(cfLabel(l.column), l.column === "age" ? !l.asc : l.asc, l.column === "anchorDate" || l.column === "age"),
      )
      .join(", then ");
    type CfItem = (typeof sortedFollowUpItems)[number];
    const byId = new Map(filteredPatients.map((p) => [p.id, p]));
    const cols = withExtras<CfItem>(
      cfColumnOrder.map((colId) => ({ label: cfLabel(colId), cell: (item) => cellFor(item, colId), isAttorney: colId === "attorney" })),
      (item) => byId.get(item.patientId),
      extras,
    );
    const html = buildPrintTableHtml({
      officeName: loadOfficeSettings().officeName,
      title: "Patients — Case Flow",
      description: [...printFilterParts(), `Showing: ${shown.length ? shown.join(", ") : "none"}`, `Sorted by ${sortText}`].join(" · "),
      columns: cols.map((c) => c.label),
      rows: sortedFollowUpItems.map((item) => cols.map((c) => c.cell(item))),
      printedAt: formatPrintedAt(),
      rowNoun: "item",
      emptyText: "No follow-up items in the current filter.",
    });
    printHtmlDocument(html);
  };

  // --- To Do helpers ---
  const filteredTasks = useMemo(() => {
    const query = taskSearch.trim().toLowerCase();
    return tasks.filter((task) => {
      if (clearedIds.has(taskClearId(task.id))) return false;
      if (taskStatusFilter === "Done" && !task.done) return false;
      if (taskStatusFilter === "Open" && task.done) return false;
      if (taskPriorityFilter !== "All" && task.priority !== taskPriorityFilter) return false;
      if (!query) return true;
      const dueDateUs = formatUsDateFromIso(task.dueDate);
      return matchesSearchQuery(taskSearch, [task.title, dueDateUs]);
    });
  }, [tasks, taskSearch, taskStatusFilter, taskPriorityFilter, clearedIds]);

  const taskOpenCount = tasks.filter((t) => !t.done && !clearedIds.has(taskClearId(t.id))).length;
  // G.O.A.T. to-do lines link here: /patients?view=toDo&task=<id> opens To-Do and highlights that task.
  const taskFromQuery = searchParams.get("task");
  const viewFromQuery = searchParams.get("view");
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null);
  useEffect(() => {
    if (viewFromQuery !== "toDo" && !taskFromQuery) return;
    setView("toDo");
    if (!taskFromQuery) return;
    setHighlightTaskId(taskFromQuery);
    const t = window.setTimeout(() => document.getElementById(`task-${taskFromQuery}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
    const off = window.setTimeout(() => setHighlightTaskId(null), 6000);
    return () => { window.clearTimeout(t); window.clearTimeout(off); };
  }, [taskFromQuery, viewFromQuery]);
  const taskDoneCount = tasks.length - taskOpenCount;

  // formatTaskDateInput removed — <UsDateInput> does its own formatting.

  function toIsoFromUsDate(value: string) {
    const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return "";
    const month = Number(match[1]);
    const day = Number(match[2]);
    const yr = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return "";
    const d = new Date(Date.UTC(yr, month - 1, day));
    if (Number.isNaN(d.getTime()) || d.getUTCFullYear() !== yr || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return "";
    return `${yr}-${`${month}`.padStart(2, "0")}-${`${day}`.padStart(2, "0")}`;
  }

  function priorityBadgeClass(priority: TaskPriority) {
    if (priority === "Urgent") return "tone-alert";
    if (priority === "High") return "tone-warn";
    if (priority === "Medium") return "tone-info";
    return "tone-ok";
  }

  const handleAddTask = () => {
    const dueDateIso = taskQuickDueDate.trim() ? toIsoFromUsDate(taskQuickDueDate) : "";
    if (taskQuickDueDate.trim() && !dueDateIso) { setTaskMessage("Enter due date as MM/DD/YYYY."); return; }
    const linkedPatient = taskQuickPatientId ? patients.find((p) => p.id === taskQuickPatientId) : undefined;
    const result = addTask({
      title: taskQuickTitle,
      priority: taskQuickPriority,
      dueDate: dueDateIso,
      patientId: linkedPatient?.id,
      patientName: linkedPatient?.fullName,
      assignee: taskQuickAssignee || undefined,
    });
    if (!result.added) { setTaskMessage(result.reason); return; }
    setTaskQuickTitle(""); setTaskQuickPriority("Medium"); setTaskQuickDueDate(""); setTaskQuickAssignee("");
    setTaskQuickPatientId(""); setTaskQuickPatientQuery("");
    setTaskMessage("Task added.");
  };

  const taskPatientCaseEntries = useMemo(
    () => patients.map((p) => ({
      id: p.id,
      fullName: p.fullName,
      caseNumber: caseNumberOf(p),
    })),
    [],
  );

  const taskPatientMatches = useMemo(() => {
    const q = taskQuickPatientQuery.trim().toLowerCase();
    if (!q || taskQuickPatientId) return [];
    return taskPatientCaseEntries
      .filter((e) => matchesPatientListQuery(taskQuickPatientQuery, [e.fullName]))
      .slice(0, 6);
  }, [taskPatientCaseEntries, taskQuickPatientQuery, taskQuickPatientId]);

  const selectTaskPatient = (entry: { id: string; fullName: string; caseNumber: string }) => {
    setTaskQuickPatientId(entry.id);
    setTaskQuickPatientQuery(entry.fullName);
  };

  const clearTaskPatient = () => {
    setTaskQuickPatientId("");
    setTaskQuickPatientQuery("");
  };

  const startEditingTask = (task: TaskRecord) => {
    setEditingTaskId(task.id); setEditTaskTitle(task.title); setEditTaskPriority(task.priority);
    setEditTaskDueDate(formatUsDateFromIso(task.dueDate)); setEditTaskError("");
  };
  const cancelEditingTask = () => {
    setEditingTaskId(null); setEditTaskTitle(""); setEditTaskPriority("Medium"); setEditTaskDueDate(""); setEditTaskError("");
  };
  const saveEditingTask = (taskId: string) => {
    const title = editTaskTitle.trim();
    if (!title) { setEditTaskError("Task name is required."); return; }
    const dueDateIso = editTaskDueDate.trim() ? toIsoFromUsDate(editTaskDueDate) : "";
    if (editTaskDueDate.trim() && !dueDateIso) { setEditTaskError("Enter due date as MM/DD/YYYY."); return; }
    updateTask(taskId, { title, priority: editTaskPriority, dueDate: dueDateIso });
    setTaskMessage("Task updated."); cancelEditingTask();
  };

  // ── Birthday helpers ──
  const birthdayEntries = useMemo(() => {
    const today = new Date();
    const todayMonth = today.getMonth();
    const todayDate = today.getDate();
    const todayDay = today.getDay(); // 0=Sun

    // Window: today through end of the current week (Saturday).
    // Previously the window opened on Sunday, which surfaced birthdays
    // that had already passed earlier in the week ("Joe's birthday was
    // Monday" on Friday is just noise — there's nothing to act on).
    // Shifting the start to today keeps the panel focused on
    // birthdays we can still reach this week. End-of-week stays at
    // Saturday so the "this week" framing is preserved.
    const weekStart = new Date(today);
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date(today);
    weekEnd.setDate(todayDate + (6 - todayDay));
    weekEnd.setHours(23, 59, 59, 999);

    const wsMonth = weekStart.getMonth();
    const wsDate = weekStart.getDate();
    const weMonth = weekEnd.getMonth();
    const weDate = weekEnd.getDate();

    type BirthdayEntry = {
      id: string;
      fullName: string;
      phone: string;
      dob: string;
      birthdayMonth: number;
      birthdayDay: number;
      isToday: boolean;
    };

    const entries: BirthdayEntry[] = [];
    for (const p of patients) {
      if (!p.dob) continue;
      const match = p.dob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!match) continue;
      const bMonth = Number(match[2]) - 1;
      const bDay = Number(match[3]);

      let inWeek = false;
      if (wsMonth === weMonth) {
        inWeek = bMonth === wsMonth && bDay >= wsDate && bDay <= weDate;
      } else {
        inWeek =
          (bMonth === wsMonth && bDay >= wsDate) ||
          (bMonth === weMonth && bDay <= weDate);
      }

      if (inWeek) {
        entries.push({
          id: p.id,
          fullName: p.fullName,
          phone: p.phone || "",
          dob: p.dob,
          birthdayMonth: bMonth,
          birthdayDay: bDay,
          isToday: bMonth === todayMonth && bDay === todayDate,
        });
      }
    }

    // Sort: today first, then by day of week
    entries.sort((a, b) => {
      if (a.isToday && !b.isToday) return -1;
      if (!a.isToday && b.isToday) return 1;
      // Sort by month then day
      if (a.birthdayMonth !== b.birthdayMonth) return a.birthdayMonth - b.birthdayMonth;
      return a.birthdayDay - b.birthdayDay;
    });

    return entries;
  }, []);

  const birthdayWeekLabel = useMemo(() => {
    // Label mirrors birthdayEntries' window: today through Saturday,
    // not Sunday through Saturday, so the user sees the same range
    // they're scrolling through.
    const today = new Date();
    const todayDay = today.getDay();
    const weekEnd = new Date(today);
    weekEnd.setDate(today.getDate() + (6 - todayDay));
    const fmt = (d: Date) =>
      d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return `${fmt(today)} - ${fmt(weekEnd)}, ${weekEnd.getFullYear()}`;
  }, []);

  const handlePrintNonPi = () => {
    const cols = [
      {
        label: "Patient",
        cell: (patient: PatientRecord): string | PrintCell =>
          hasPatientPhone(patient.phone) ? { text: patient.fullName, sub: patient.phone } : patient.fullName,
      },
      {
        label: "Initial Exam",
        cell: (patient: PatientRecord) => formatLeadingDateDisplay(examOrFirstVisitOf(patient) || "-"),
      },
      { label: "Status", cell: (patient: PatientRecord) => statusLabel(patient.caseStatus) },
      {
        label: "Balance",
        cell: (patient: PatientRecord) => {
          const balance = nonPiPackageBalance(packagesByPatient[patient.id]);
          return balance == null ? "—" : formatCashAmount(balance);
        },
      },
    ];
    const html = buildPrintTableHtml({
      officeName: loadOfficeSettings().officeName,
      title: `Patients — ${NON_PI_LABEL}`,
      description: printFilterParts().join(" · "),
      columns: cols.map((c) => c.label),
      rows: listedPatients.map((patient) => cols.map((c) => c.cell(patient))),
      printedAt: formatPrintedAt(),
      rowNoun: "patient",
      emptyText: "No patients match the selected filters.",
    });
    printHtmlDocument(html);
  };

  const openHref = (id: string) => `/patients/${id}`;

  return (
    <div className="space-y-5">
      {folderList ? (
        <PatientFolderListPage onNewPatient={openNewPatientModal} />
      ) : (
      <>
      {printPickerFor && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-[15vh]"
          onClick={() => setPrintPickerFor(null)}
          role="presentation"
        >
          <div
            aria-label="Print options"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <h4 className="text-base font-semibold">
              Print {printPickerFor === "caseFlow" ? "Case Flow" : "patient list"}
            </h4>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Prints exactly this view: same filters, sort and columns, every matching row.
            </p>
            <p className="mt-3 text-sm font-semibold text-[var(--text-muted)]">Include</p>
            <div className="mt-1 grid gap-1.5">
              {PRINT_EXTRAS.map((extra) => (
                <label key={extra.id} className="flex cursor-pointer items-start gap-2 rounded-lg px-1 py-0.5 hover:bg-[var(--bg-soft)]">
                  <input
                    checked={printExtras.includes(extra.id)}
                    className="mt-1"
                    onChange={(event) =>
                      setPrintExtras((prev) =>
                        PRINT_EXTRAS.map((e) => e.id).filter((id) =>
                          id === extra.id ? event.target.checked : prev.includes(id),
                        ),
                      )
                    }
                    type="checkbox"
                  />
                  <span className="text-sm">
                    <span className="font-semibold">{extra.label}</span>
                    <span className="block text-xs text-[var(--text-muted)]">{extra.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                className="rounded-lg bg-[var(--bg-soft)] px-3 py-1.5 text-sm font-semibold"
                onClick={() => setPrintPickerFor(null)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const target = printPickerFor;
                  savePrintExtras(printExtras);
                  setPrintPickerFor(null);
                  if (target === "caseFlow") handlePrintCaseFlow(printExtras);
                  else handlePrintList(printExtras);
                }}
                type="button"
              >
                🖨 Print
              </button>
            </div>
          </div>
        </div>
      )}
      {savedBanner && (
        <div
          className="tone-ok flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-semibold shadow-sm"
          role="status"
        >
          <span className="text-lg">✓</span>
          <span>
            Saved &amp; synced to cloud:{" "}
            <span className="font-bold">{savedBanner}</span>
          </span>
        </div>
      )}
      <section className="panel-card p-4">
        {mode !== "cases" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xl font-semibold">All Patients Workspace</h3>
          </div>
          <button className="btn btn-primary" onClick={() => openNewPatientModal()} type="button">
            New Patient
          </button>
        </div>
        )}

        <div className={`${mode === "cases" ? "" : "mt-4"} space-y-2`}>
          {/* Top row: patient type on Patient List. Case List keeps Birthdays + Add Case. */}
          <div className="flex flex-wrap items-center gap-2">
            {mode !== "cases" && (
              <div className="flex flex-wrap gap-2" data-testid="patient-list-type-filter">
                {(
                  [
                    ["all", "All"],
                    ["pi", "PI"],
                    ["cash", "Cash"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    className={`rounded-xl px-4 py-2 text-sm font-semibold ${
                      section === id ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                    }`}
                    key={id}
                    onClick={() => setSection(id)}
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <button
              className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold ${
                section === "birthdays" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
              }`}
              onClick={() => setSection("birthdays")}
              type="button"
            >
              <span className="text-base leading-none">&#127874;</span>
              Birthdays
            </button>
            {mode === "cases" && (
              <button className="btn btn-primary ml-auto" onClick={() => openCasePopup({ source: "add" })} type="button">
                Add Case
              </button>
            )}
          </div>
          {/* PI sub-tabs. On Case List they stay visible so you can leave Birthdays or Non-PI. */}
          {(mode === "cases" || section === "pi" || section === "all") && (
            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line-soft)] pt-2">
              <button
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                  section !== "cash" && section !== "birthdays" && view === "list" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                }`}
                onClick={() => {
                  if (mode === "cases") setSection("pi");
                  setView("list");
                }}
                type="button"
              >
                List
              </button>
              <button
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                  section !== "cash" && section !== "birthdays" && view === "detail" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                }`}
                onClick={() => {
                  if (mode === "cases") setSection("pi");
                  setView("detail");
                }}
                type="button"
              >
                Detail
              </button>
              <button
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                  section !== "cash" && section !== "birthdays" && view === "caseFlow" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                }`}
                onClick={() => {
                  if (mode === "cases") setSection("pi");
                  setView("caseFlow");
                }}
                type="button"
              >
                Case Flow
              </button>
              <button
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold ${
                  section !== "cash" && section !== "birthdays" && view === "toDo" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                }`}
                onClick={() => {
                  if (mode === "cases") setSection("pi");
                  setView("toDo");
                }}
                type="button"
              >
                <span>To Do</span>
                {taskOpenCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                      section !== "cash" && section !== "birthdays" && view === "toDo"
                        ? "bg-white/25 text-white"
                        : "bg-[var(--brand-primary)] text-white"
                    }`}
                  >
                    {taskOpenCount}
                  </span>
                )}
              </button>
              {mode === "cases" && (
                <button
                  className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                    section === "cash" ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)]"
                  }`}
                  data-testid="case-list-non-pi-tab"
                  onClick={() => setSection("cash")}
                  type="button"
                >
                  {NON_PI_LABEL}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="theme-surface mt-4 space-y-3 rounded-xl border border-[var(--line-soft)] p-3">
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Search</span>
            <input
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={mode === "cases" && section === "cash" ? "Search patient or phone..." : "Search patient or attorney..."}
              value={searchDraft}
            />
          </label>

          <div className={`grid gap-3 md:grid-cols-2 ${
            multiLocation
              ? complianceEnabled ? "xl:grid-cols-[minmax(0,1fr)_12rem_16rem_11rem_11rem_11rem]" : "xl:grid-cols-[minmax(0,1fr)_12rem_16rem_11rem_11rem]"
              : complianceEnabled ? "xl:grid-cols-[minmax(0,1fr)_16rem_11rem_11rem_11rem]" : "xl:grid-cols-[minmax(0,1fr)_16rem_11rem_11rem]"
          }`}>
            <div className="grid gap-1 text-sm font-semibold text-[var(--text-muted)]">
              <span className="flex flex-wrap items-center gap-2">
                Initial Exam — year / months
                {(fromMon || toMon) && (
                  <button
                    className="text-xs font-normal text-[var(--brand-primary)] underline"
                    onClick={() => {
                      setFromMon("");
                      setToMon("");
                    }}
                    type="button"
                  >
                    clear
                  </button>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm font-normal text-[var(--text-primary)]"
                  onChange={(event) => {
                    setYearDraft(event.target.value);
                    setYear(event.target.value);
                    if (event.target.value === "ALL") {
                      setFromMon("");
                      setToMon("");
                    }
                  }}
                  value={yearDraft}
                >
                  {years.map((yearOption) => (
                    <option key={yearOption} value={yearOption}>
                      {yearOption === "ALL" ? "All years" : yearOption}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="From month"
                  className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-xs font-normal disabled:opacity-40"
                  disabled={year === "ALL"}
                  onChange={(event) => setFromMon(event.target.value)}
                  title={year === "ALL" ? "Pick a year first" : "From month"}
                  value={fromMon}
                >
                  <option value="">From…</option>
                  {MONTH_NAMES.map((name, i) => (
                    <option key={name} value={String(i + 1)}>
                      {name}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-[var(--text-muted)]">to</span>
                <select
                  aria-label="To month"
                  className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-xs font-normal disabled:opacity-40"
                  disabled={year === "ALL"}
                  onChange={(event) => setToMon(event.target.value)}
                  title={year === "ALL" ? "Pick a year first" : "To month (blank = single month)"}
                  value={toMon}
                >
                  <option value="">To…</option>
                  {MONTH_NAMES.map((name, i) => (
                    <option key={name} value={String(i + 1)}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {multiLocation && (
              <label className="grid gap-1 text-sm font-semibold text-[var(--text-muted)]">
                Location
                <select
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                  onChange={(event) => setLocation(event.target.value)}
                  value={selectedLocationId}
                >
                  <option value="">All locations</option>
                  <option value={NO_OFFICE_FILTER}>{NO_OFFICE_LABEL}</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {locationLabel(loc)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {!(mode === "cases" && section === "cash") && (
            <label className="grid min-w-0 gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Attorney
              <select
                className="w-full min-w-0 truncate rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => { setAttorneyDraft(event.target.value); setAttorney(event.target.value); }}
                value={attorneyDraft}
              >
                {attorneyOptions.map((attorneyOption) => (
                  <option key={attorneyOption} value={attorneyOption}>
                    {attorneyOption}
                  </option>
                ))}
              </select>
            </label>
            )}

            <label className="grid min-w-0 gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Status
              <select
                className="w-full min-w-0 truncate rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => {
                  const nextStatus = event.target.value;
                  setStatusDraft(nextStatus);
                  setStatus(nextStatus);
                  // Subpoena statuses: show every year (older subpoena cases).
                  const nextYear = yearForSelectedStatus(nextStatus, yearDraft, caseStatuses);
                  if (nextYear !== yearDraft) {
                    setYearDraft(nextYear);
                    setYear(nextYear);
                    if (nextYear === "ALL") {
                      setFromMon("");
                      setToMon("");
                    }
                  }
                }}
                value={statusDraft}
              >
                <option value="ALL">ALL</option>
                {statusFilterOptions.map((statusOption) => (
                  <option key={statusOption} value={statusOption}>
                    {statusLabel(statusOption)}
                  </option>
                ))}
              </select>
            </label>

            {complianceEnabled && !(mode === "cases" && section === "cash") && (
              <label className="grid min-w-0 gap-1 text-sm font-semibold text-[var(--text-muted)]">
                Compliance
                <select
                  className="w-full min-w-0 truncate rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                  onChange={(event) => setComplianceFilter(event.target.value)}
                  value={complianceFilter}
                >
                  <option value="ALL">ALL</option>
                  {complianceOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                  <option value={COMPLIANCE_NOT_SET}>{COMPLIANCE_NOT_SET_LABEL}</option>
                </select>
              </label>
            )}

            {!(mode === "cases" && section === "cash") && (
            <label className="grid min-w-0 gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Review
              <select
                className="w-full min-w-0 truncate rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => setReviewFilter(event.target.value)}
                value={reviewFilter}
              >
                <option value="ALL">ALL</option>
                {REVIEW_STATUSES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            )}
          </div>
        </div>
      </section>

      <NewPatientIntakeSection onAddCase={(patientId) => openCasePopup({ source: "intake", patientId })} missingInfoFor={(patient) => missingInfoForRecord(patient as PatientRecord, splitFullName, initialExamOf(patient as PatientRecord, initialExamIndex))} patients={intakePatients} schedule={intakeVisitIndex} />

      {activeView === "list" && mode === "cases" && section === "cash" && (
        <section className="panel-card overflow-hidden" data-testid="case-list-non-pi-table">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--line-soft)] px-4 py-2.5 text-sm">
            <span className="font-semibold">
              {listedPatients.length} patient{listedPatients.length === 1 ? "" : "s"}
            </span>
            {(() => {
              const active = [
                status !== "ALL" ? `Status: ${status}` : "",
                year !== "ALL" && !searchDraft.trim() ? `Year: ${year}` : "",
                searchDraft.trim() ? `Search: “${searchDraft.trim()}” · all years` : "",
              ].filter(Boolean);
              return active.length ? (
                <span className="text-[var(--text-muted)]">{active.join(" · ")}</span>
              ) : null;
            })()}
            <button
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-1 text-sm font-semibold text-[var(--text-main)] hover:bg-[color-mix(in_srgb,var(--brand-primary)_6%,transparent)]"
              onClick={handlePrintNonPi}
              title={`Print this ${NON_PI_LABEL} list`}
              type="button"
            >
              <span aria-hidden>🖨</span> Print
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr className="bg-[var(--bg-soft)] text-left text-sm text-[var(--text-main)]">
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Initial Exam</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {listedPatients.map((patient) => {
                  const balance = nonPiPackageBalance(packagesByPatient[patient.id]);
                  return (
                    <tr key={patient.id} className="border-t border-[var(--line-soft)]">
                      <td className="px-4 py-3 text-[var(--text-main)]">
                        <div className="flex items-start gap-2">
                          {avatarsOn && <PatientAvatar name={patient.fullName} photo={casePhotos.get(patient.id)} />}
                          <div className="min-w-0">
                            <Link
                              href={openHref(patient.id)}
                              className="font-semibold text-[var(--text)] underline"
                              title={patient.fullName}
                            >
                              {patient.fullName}
                            </Link>
                            <MissingInfoChip keys={missingInfoForRecord(patient, splitFullName, initialExamOf(patient, initialExamIndex))} />
                            {hasPatientPhone(patient.phone) && (
                              <p className="text-sm text-[var(--text-muted)]">
                                <SmsSendMenu
                                  context={{
                                    patient: {
                                      ...splitFullName(patient.fullName),
                                      fullName: patient.fullName,
                                    },
                                  }}
                                  phone={patient.phone}
                                />
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[var(--text-main)]">
                        {formatLeadingDateDisplay(examOrFirstVisitOf(patient) || "-")}
                      </td>
                      <td className="px-4 py-3 text-[var(--text-main)]">
                        <span
                          className="status-pill"
                          style={softPillStyle(statusConfigByName.get(patient.caseStatus.toLowerCase())?.color ?? "#0d79bf")}
                        >
                          {statusLabel(patient.caseStatus)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-[var(--text-main)]">
                        {balance == null ? "—" : formatCashAmount(balance)}
                      </td>
                    </tr>
                  );
                })}
                {listedPatients.length === 0 && (
                  <tr className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={4}>
                      No patients match the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeView === "list" && !(mode === "cases" && section === "cash") && (
        <section className="panel-card overflow-hidden">
          {/* How many patients the current filters match — e.g. Review:
              Received → "7 patients". */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--line-soft)] px-4 py-2.5 text-sm">
            <span className="font-semibold">
              {listedPatients.length} patient{listedPatients.length === 1 ? "" : "s"}
            </span>
            {(() => {
              const active = [
                attorney !== "ALL" ? `Attorney: ${cleanAttorneyLabel(attorney)}` : "",
                status !== "ALL" ? `Status: ${status}` : "",
                complianceEnabled && complianceFilter !== "ALL"
                  ? `Compliance: ${complianceFilter === COMPLIANCE_NOT_SET ? COMPLIANCE_NOT_SET_LABEL : complianceLabel(complianceFilter, complianceOptions) || complianceFilter}`
                  : "",
                reviewFilter !== "ALL"
                  ? `Review: ${reviewFilter}${reviewFilter === REVIEW_REQUEST ? " (ready to ask)" : ""}`
                  : "",
                // While searching, the year is not applied — say so rather
                // than listing a filter that isn't doing anything.
                year !== "ALL" && !searchDraft.trim() ? `Year: ${year}` : "",
                searchDraft.trim()
                  ? `Search: “${searchDraft.trim()}” · all years`
                  : "",
              ].filter(Boolean);
              return active.length ? (
                <span className="text-[var(--text-muted)]">{active.join(" · ")}</span>
              ) : null;
            })()}
            <button
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--line-soft)] bg-white px-3 py-1 text-sm font-semibold text-[var(--text-main)] hover:bg-[color-mix(in_srgb,var(--brand-primary)_6%,transparent)]"
              onClick={() => setPrintPickerFor("list")}
              title="Print this list — same filters, sort and columns, every matching patient"
              type="button"
            >
              <span aria-hidden>🖨</span> Print
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr className="bg-[var(--bg-soft)] text-left text-sm text-[var(--text-main)]">
                  {visibleColumns.map((colId) => (
                    <th
                      key={colId}
                      className={`cursor-pointer select-none px-4 py-3 text-[var(--text-main)] transition-colors hover:bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)] ${sortColumn === colId ? "bg-[color-mix(in_srgb,var(--brand-primary)_22%,var(--bg-soft))]" : ""} ${dragColumnId === colId ? "opacity-50" : ""}`}
                      draggable
                      onClick={() => toggleSort(colId)}
                      onDragEnd={handleColumnDragEnd}
                      onDragOver={(e) => handleColumnDragOver(e, colId)}
                      onDragStart={() => handleColumnDragStart(colId)}
                    >
                      <span className="inline-flex items-center gap-1">
                        {columnLabels[colId]}
                        {sortColumn === colId && (
                          <span className="text-[10px]">{sortAsc ? "▲" : "▼"}</span>
                        )}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {listedPatients.map((patient) => (
                  <tr key={patient.id} className="border-t border-[var(--line-soft)]">
                    {visibleColumns.map((colId) => {
                      const sortedCell = sortColumn === colId ? "bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)]" : "";
                      if (colId === "patient") {
                        return (
                          <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>
                            <div className="flex items-start gap-2">
                              {avatarsOn && <PatientAvatar name={patient.fullName} photo={casePhotos.get(patient.id)} />}
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <Link
                                    href={openHref(patient.id)}
                                    className={`min-w-0 font-semibold text-[var(--text)] underline ${
                                      multiLocation ? "block w-40 shrink-0 truncate sm:w-56" : ""
                                    }`}
                                    title={patient.fullName}
                                  >
                                    {patient.fullName}
                                  </Link>
                                  {multiLocation && (
                                    <OfficeCellMenu
                                      locationId={patient.locationId}
                                      locations={locations}
                                      onSaved={(id) => setOfficeOverrides((cur) => ({ ...cur, [patient.id]: id }))}
                                      patientId={patient.id}
                                      readOnly={!canEdit("patients")}
                                    />
                                  )}
                                  <MissingInfoChip keys={missingInfoForRecord(patient, splitFullName, initialExamOf(patient, initialExamIndex))} />
                                </div>
                                {hasPatientPhone(patient.phone) && (
                                  <p className="text-sm text-[var(--text-muted)]">
                                    <SmsSendMenu
                                      context={{
                                        patient: {
                                          ...splitFullName(patient.fullName),
                                          fullName: patient.fullName,
                                        },
                                      }}
                                      phone={patient.phone}
                                    />
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                        );
                      }
                      if (colId === "initialExam") {
                        return <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>{formatLeadingDateDisplay(initialExamOf(patient, initialExamIndex) || "-")}</td>;
                      }
                      if (colId === "dateOfLoss") {
                        return <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>{formatUsDateDisplay(patient.dateOfLoss)}</td>;
                      }
                      if (colId === "attorney") {
                        return <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>{cleanAttorneyLabel(patient.attorney)}</td>;
                      }
                      if (colId === "status") {
                        return (
                          <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>
                            <span
                              className="status-pill"
                              style={softPillStyle(statusConfigByName.get(patient.caseStatus.toLowerCase())?.color ?? "#0d79bf")}
                            >
                              {statusLabel(patient.caseStatus)}
                            </span>
                          </td>
                        );
                      }
                      if (colId === "compliance") {
                        // Same soft pill as Case Status; click to pick from a menu of colored options.
                        const shown = complianceDisplay(complianceOf(patient), allComplianceOptions);
                        // Options switched off in Settings are no longer offered, but a patient that has one still shows it.
                        const rowOptions = shown.option && !shown.option.show ? [...complianceShownOptions, shown.option] : complianceShownOptions;
                        return (
                          <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>
                            <ColorPillMenu
                              ariaLabel={`Compliance for ${patient.fullName}`}
                              choices={rowOptions}
                              onChange={(next) => handleListComplianceChange(patient, next)}
                              readOnly={!complianceCanEdit}
                              shownColor={shown.option?.color}
                              shownLabel={shown.label}
                              title={complianceCanEdit ? "Change compliance — saves immediately" : "You have view-only access"}
                              unsetLabel={COMPLIANCE_NOT_SET_LABEL}
                              value={shown.option?.id ?? ""}
                            />
                          </td>
                        );
                      }
                      if (colId === "review") {
                        const current = reviewOf(patient);
                        const tone = reviewStatusTone(current);
                        const options = reviewSelectOptionsFor(current);
                        return (
                          <td key={colId} className={`px-4 py-3 text-[var(--text-main)] ${sortedCell}`}>
                            <select
                              className={`rounded-full border px-2.5 py-1 text-sm font-semibold ${tone}`}
                              onChange={(event) => handleListReviewChange(patient, event.target.value)}
                              title="Change review status — saves immediately"
                              value={current}
                            >
                              {options.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                          </td>
                        );
                      }
                      return null;
                    })}
                  </tr>
                ))}
                {listedPatients.length === 0 && (
                  <tr className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={visibleColumns.length}>
                      No patients match the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeView === "detail" && (
        <section className="panel-card overflow-hidden">
          <div className="border-b border-[var(--line-soft)] p-4">
            <h4 className="text-lg font-semibold">Detail Matrix</h4>
            <p className="text-sm text-[var(--text-muted)]">
              All filtered patients shown in one side-by-side case matrix.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-[1800px] border-collapse">
              <tbody>
                <tr className="bg-[var(--bg-soft)]">
                  <th className="w-[220px] border-r border-[var(--line-soft)] px-4 py-3 text-left">
                    Patient
                  </th>
                  {listedPatients.map((patient) => (
                    <th key={`name-${patient.id}`} className="border-r border-[var(--line-soft)] px-4 py-3 text-left">
                      {patient.fullName}
                    </th>
                  ))}
                </tr>
                {detailRows.map((row) => (
                  <tr key={row.label} className="border-t border-[var(--line-soft)]">
                    <td className="border-r border-[var(--line-soft)] bg-[var(--bg-soft)] px-4 py-3 font-semibold">
                      {row.label}
                    </td>
                    {listedPatients.map((patient) => (
                      <td key={`${row.label}-${patient.id}`} className="border-r border-[var(--line-soft)] px-4 py-3">
                        {getDetailValue(patient, row.key, patientDischargeIso(patient, dischargeIndex), initialExamOf(patient, initialExamIndex))}
                      </td>
                    ))}
                  </tr>
                ))}
                {listedPatients.length === 0 && (
                  <tr className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={2}>
                      No patients match the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeView === "caseFlow" && (
        <section className="panel-card overflow-hidden">
          <div className="border-b border-[var(--line-soft)] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-lg font-semibold">Case Flow</h4>
                <p className="text-sm text-[var(--text-muted)]">
                  All filtered patients with pending follow-up steps. Categories shown:{" "}
                  {enabledFollowUpCategories.length ? enabledFollowUpCategories.join(", ") : "None selected"}.
                </p>
              </div>
              <div className="grid justify-items-end gap-1 text-right text-sm">
                <button
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line-soft)] bg-white px-3 py-1 text-sm font-semibold text-[var(--text-main)] hover:bg-[color-mix(in_srgb,var(--brand-primary)_6%,transparent)]"
                  onClick={() => setPrintPickerFor("caseFlow")}
                  title="Print the Case Flow rows shown — same categories, sort and columns"
                  type="button"
                >
                  <span aria-hidden>🖨</span> Print
                </button>
                <p>
                  <span className="font-semibold text-[var(--text-main)]">{followUpCounts.total}</span> Total
                </p>
                <p>
                  X-Ray <span className="font-semibold">{followUpCounts.xray}</span> • MRI/CT{" "}
                  <span className="font-semibold">{followUpCounts.mri}</span> • Specialist{" "}
                  <span className="font-semibold">{followUpCounts.specialist}</span> • {lienLabel}{" "}
                  <span className="font-semibold">{followUpCounts.lienLop}</span>
                </p>
                <ClearedToggle
                  list={clearedList.filter((r) => r.id.startsWith("fu:"))}
                  onRestore={restoreTaskId}
                  open={showClearedCf}
                  setOpen={setShowClearedCf}
                />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 font-semibold text-[var(--text-muted)]">Show:</span>
              {cfFollowUpCategoryOrder.map((category) => {
                const isHidden = cfHiddenCategories.has(category);
                // Display label for the lien chip honors the user's
                // configured lienLabel ("Lien / LOP" by default but
                // some offices call it "LOP", "Lien", etc.). Underlying
                // category string in the queue is always "Lien / LOP".
                const label = category === "Lien / LOP" ? lienLabel : category;
                return (
                  <button
                    key={category}
                    type="button"
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                      isHidden
                        ? "border-[var(--line-soft)] bg-white text-[var(--text-muted)] line-through"
                        : "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                    }`}
                    onClick={() => toggleCfCategoryVisibility(category)}
                    title={isHidden ? `Show ${label} rows` : `Hide ${label} rows`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex flex-col gap-1.5 text-xs">
              {cfSortLevels.map((level, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <span className="w-24 font-semibold text-[var(--text-muted)]">
                    {index === 0 ? "Sort by:" : "+ Then by:"}
                  </span>
                  <select
                    className="rounded-md border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
                    value={level.column}
                    onChange={(e) => updateCfSortLevel(index, { column: e.target.value as CfColumnId })}
                  >
                    {defaultCfColumnOrder.map((colId) => (
                      <option key={colId} value={colId}>
                        {cfLabel(colId)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => updateCfSortLevel(index, { asc: !level.asc })}
                    title="Toggle direction"
                  >
                    {level.asc ? "▲ Asc" : "▼ Desc"}
                  </button>
                  {cfSortLevels.length > 1 && (
                    <button
                      type="button"
                      className="rounded-md border border-[var(--line-soft)] bg-white px-2 py-1 text-sm text-[var(--text-muted)] hover:bg-[rgba(180,59,52,0.08)] hover:text-[#b43b34]"
                      onClick={() => removeCfSortLevel(index)}
                      title="Remove this sort level"
                      aria-label="Remove sort level"
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
              {cfSortLevels.length < CF_MAX_SORT_LEVELS && (
                <div className="ml-24">
                  <button
                    type="button"
                    className="rounded-md border border-dashed border-[var(--line-soft)] bg-white px-2 py-1 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[color-mix(in_srgb,var(--brand-primary)_6%,transparent)]"
                    onClick={addCfSortLevel}
                  >
                    + Add sort level
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-[1080px] w-full border-collapse">
              <thead>
                <tr className="bg-[var(--bg-soft)] text-left text-sm">
                  {cfColumnOrder.map((colId) => {
                    const sortIndex = cfSortLevels.findIndex((l) => l.column === colId);
                    const sortLevel = sortIndex >= 0 ? cfSortLevels[sortIndex] : null;
                    return (
                      <th
                        key={colId}
                        className={`cursor-grab select-none px-4 py-3 transition-colors ${cfDragColumnId === colId ? "opacity-50" : ""}`}
                        draggable
                        onDragEnd={handleCfDragEnd}
                        onDragOver={(e) => handleCfDragOver(e, colId)}
                        onDragStart={() => handleCfDragStart(colId)}
                        title="Drag to reorder columns"
                      >
                        <span className="inline-flex items-center gap-1">
                          {cfLabel(colId)}
                          {sortLevel && (
                            <span className={`text-[10px] ${sortIndex === 0 ? "" : "text-[var(--text-muted)]"}`}>
                              {sortIndex === 0 ? "" : `${sortIndex + 1}°`}
                              {sortLevel.asc ? "▲" : "▼"}
                            </span>
                          )}
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedFollowUpItems.map((item) => (
                  <tr key={item.id} className="border-t border-[var(--line-soft)]">
                    {cfColumnOrder.map((colId) => {
                      if (colId === "patient") {
                        return (
                          <td key={colId} className="px-4 py-3">
                            <Link href={openHref(item.patientId)} className="font-semibold text-[var(--text)] underline">
                              {item.patientName}
                            </Link>
                            {item.note && <p className="text-xs text-[var(--text-muted)]">{item.note}</p>}
                          </td>
                        );
                      }
                      if (colId === "caseNumber") {
                        return <td key={colId} className="px-4 py-3 font-semibold">{item.caseNumber || "-"}</td>;
                      }
                      if (colId === "attorney") {
                        return <td key={colId} className="px-4 py-3">{item.attorney || "-"}</td>;
                      }
                      if (colId === "category") {
                        return (
                          <td key={colId} className="px-4 py-3">
                            <span className={`rounded-full px-2 py-1 text-xs font-semibold ${getFollowUpBadgeClass(item.category)}`}>
                              {item.category === "Lien / LOP" ? lienLabel : item.category}
                            </span>
                          </td>
                        );
                      }
                      if (colId === "sentTo") {
                        return <td key={colId} className="px-4 py-3">{item.sentTo?.trim() || "—"}</td>;
                      }
                      if (colId === "followUp") {
                        return (
                          <td key={colId} className="px-4 py-3">
                            {item.stage}
                            <button
                              className="ml-2 rounded-md border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-muted)] hover:text-[#b43b34]"
                              onClick={() => confirmClear(item.clearId ?? followUpClearId(item.patientId, item.category), `${item.category === "Lien / LOP" ? lienLabel : item.category}${item.clearId && item.sentTo ? " · " + item.sentTo : ""} · ${item.patientName}`)}
                              title="Clear (ignore) this task for this case — not Done. Restore under Show cleared."
                              type="button"
                            >
                              Clear task
                            </button>
                          </td>
                        );
                      }
                      if (colId === "anchorDate") {
                        return <td key={colId} className="px-4 py-3">{item.anchorDate ? formatUsDateDisplay(item.anchorDate) : "-"}</td>;
                      }
                      if (colId === "age") {
                        return (
                          <td key={colId} className="px-4 py-3">
                            <span
                              className={`rounded-full px-2 py-1 text-xs font-semibold ${getAgePillClass(
                                item.daysFromAnchor,
                                followUpSettings.staleDaysThreshold,
                              )}`}
                            >
                              {followUpAgeLabel(item.daysFromAnchor, followUpSettings.staleDaysThreshold)}
                            </span>
                          </td>
                        );
                      }
                      // caseStatus
                      return (
                        <td key={colId} className="px-4 py-3">
                          <span
                            className="status-pill"
                            style={softPillStyle(statusConfigByName.get(item.caseStatus.toLowerCase())?.color ?? "#0d79bf")}
                          >
                            {statusLabel(item.caseStatus)}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {sortedFollowUpItems.length === 0 && (
                  <tr className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={cfColumnOrder.length}>
                      No follow-up items in the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeView === "toDo" && (
        <div className="space-y-4">
          <section className="panel-card p-4">
            <h4 className="text-lg font-semibold">Quick Add</h4>
            <div className="mt-3 grid gap-3 md:grid-cols-12">
              <label className="grid gap-1 md:col-span-12">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Task *</span>
                <input
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onChange={(e) => setTaskQuickTitle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddTask(); } }}
                  placeholder="Call attorney re: lien update"
                  value={taskQuickTitle}
                />
              </label>
              <label className="relative grid gap-1 md:col-span-4">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Patient</span>
                <input
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onChange={(e) => {
                    const v = e.target.value;
                    setTaskQuickPatientQuery(v);
                    if (taskQuickPatientId) {
                      setTaskQuickPatientId("");
                    }
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter" && taskPatientMatches.length === 0) { e.preventDefault(); handleAddTask(); } }}
                  placeholder="Search patient..."
                  value={taskQuickPatientQuery}
                />
                {taskQuickPatientId && (
                  <button
                    className="absolute right-2 top-[30px] rounded-md px-2 text-xs text-[var(--text-muted)]"
                    onClick={clearTaskPatient}
                    type="button"
                  >
                    Clear
                  </button>
                )}
                {taskPatientMatches.length > 0 && (
                  <ul className="absolute left-0 right-0 top-[60px] z-10 max-h-56 overflow-auto rounded-xl border border-[var(--line-soft)] bg-white shadow-lg">
                    {taskPatientMatches.map((entry) => (
                      <li key={entry.id}>
                        <button
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--bg-soft)]"
                          onClick={() => selectTaskPatient(entry)}
                          type="button"
                        >
                          <span>{entry.fullName}</span>
                          <span className="text-xs text-[var(--text-muted)]">{entry.caseNumber}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </label>
              <label className="grid gap-1 md:col-span-2">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Assign to</span>
                <select className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2" onChange={(e) => setTaskQuickAssignee(e.target.value)} value={taskQuickAssignee}>
                  <option value="">Unassigned</option>
                  {taskPeople.map((p) => (
                    <option key={p.userId} value={p.label}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 md:col-span-2">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Priority</span>
                <select className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2" onChange={(e) => setTaskQuickPriority(e.target.value as TaskPriority)} value={taskQuickPriority}>
                  <option value="Low">Low</option><option value="Medium">Medium</option><option value="High">High</option><option value="Urgent">Urgent</option>
                </select>
              </label>
              <label className="grid gap-1 md:col-span-2">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Due Date</span>
                <UsDateInput
                  className="w-full rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onChange={(formatted) => setTaskQuickDueDate(formatted)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddTask(); } }}
                  value={taskQuickDueDate}
                />
              </label>
              <div className="flex items-end md:col-span-2">
                <button className="btn btn-primary w-full" onClick={handleAddTask} type="button">Add</button>
              </div>
            </div>
            {taskMessage && <p className="mt-3 text-sm font-semibold text-[var(--text-muted)]">{taskMessage}</p>}
          </section>

          <section className="panel-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-lg font-semibold">Tasks</h4>
              <div className="flex items-center gap-3 text-sm">
                <span className="tone-info rounded-full px-3 py-1 font-semibold">{taskOpenCount} Open</span>
                <span className="tone-ok rounded-full px-3 py-1 font-semibold">{taskDoneCount} Done</span>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-12">
              <label className="grid gap-1 md:col-span-7">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Search</span>
                <input className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2" onChange={(e) => setTaskSearch(e.target.value)} placeholder="Search task or due date..." value={taskSearch} />
              </label>
              <label className="grid gap-1 md:col-span-2">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Status</span>
                <select className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2" onChange={(e) => setTaskStatusFilter(e.target.value as "All" | "Open" | "Done")} value={taskStatusFilter}>
                  <option value="All">All</option><option value="Open">Open</option><option value="Done">Done</option>
                </select>
              </label>
              <label className="grid gap-1 md:col-span-2">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Priority</span>
                <select className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2" onChange={(e) => setTaskPriorityFilter(e.target.value as "All" | TaskPriority)} value={taskPriorityFilter}>
                  <option value="All">All</option><option value="Low">Low</option><option value="Medium">Medium</option><option value="High">High</option><option value="Urgent">Urgent</option>
                </select>
              </label>
              <div className="flex items-end md:col-span-1">
                <button className="btn btn-secondary w-full" onClick={async () => { if ((await appConfirm("Clear all completed tasks?"))) clearCompleted(); }} type="button">Clear Done</button>
                <ClearedToggle list={clearedList.filter((r) => r.id.startsWith("task:"))} onRestore={restoreTaskId} open={showClearedTodo} setOpen={setShowClearedTodo} />
              </div>
            </div>

            <div className="mt-4 space-y-2">
              {filteredTasks.map((task) => (
                <article className={`rounded-xl border border-[var(--line-soft)] px-3 py-3 ${task.done ? "bg-[var(--bg-soft)]" : "theme-surface"} ${highlightTaskId === task.id ? "ring-2 ring-[var(--brand-primary)]" : ""}`} id={`task-${task.id}`} key={task.id}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-3">
                      <input checked={task.done} className="mt-1" onChange={() => toggleTaskDone(task.id)} type="checkbox" />
                      <div className="grid gap-2">
                        {editingTaskId === task.id ? (
                          <div className="grid gap-2 sm:grid-cols-12">
                            <label className="grid gap-1 sm:col-span-6"><span className="text-xs font-semibold text-[var(--text-muted)]">Task</span><input className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm" onChange={(e) => setEditTaskTitle(e.target.value)} value={editTaskTitle} /></label>
                            <label className="grid gap-1 sm:col-span-3"><span className="text-xs font-semibold text-[var(--text-muted)]">Priority</span><select className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm" onChange={(e) => setEditTaskPriority(e.target.value as TaskPriority)} value={editTaskPriority}><option value="Low">Low</option><option value="Medium">Medium</option><option value="High">High</option><option value="Urgent">Urgent</option></select></label>
                            <label className="grid gap-1 sm:col-span-3"><span className="text-xs font-semibold text-[var(--text-muted)]">Due Date</span><UsDateInput className="w-full rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm" onChange={(formatted) => setEditTaskDueDate(formatted)} value={editTaskDueDate} /></label>
                          </div>
                        ) : (
                          <>
                            <p className={`font-semibold ${task.done ? "text-[var(--text-muted)] line-through" : ""}`}>{task.title}</p>
                            <p className="text-xs text-[var(--text-muted)]">Created: {new Date(task.createdAt).toLocaleDateString("en-US")}{task.dueDate ? ` • Due: ${formatUsDateFromIso(task.dueDate)}` : ""}{task.patientName ? ` • Patient: ${task.patientName}` : ""}{task.assignee ? ` • For: ${task.assignee}` : ""}</p>
                          </>
                        )}
                        {editingTaskId === task.id && editTaskError ? <p className="text-xs font-semibold text-[#b43b34]">{editTaskError}</p> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {editingTaskId === task.id ? (
                        <>
                          <button className="btn btn-primary btn-sm" onClick={() => saveEditingTask(task.id)} type="button">Save</button>
                          <button className="btn btn-secondary btn-sm" onClick={cancelEditingTask} type="button">Cancel</button>
                        </>
                      ) : (
                        <>
                          <span className={`rounded-full px-2 py-1 text-xs font-semibold ${priorityBadgeClass(task.priority)}`}>{task.priority}</span>
                          <select
                            className="max-w-[10rem] rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
                            onChange={(e) => updateTask(task.id, { assignee: e.target.value })}
                            title="Assign to"
                            value={task.assignee ?? ""}
                          >
                            <option value="">Unassigned</option>
                            {task.assignee && !taskPeople.some((p) => p.label === task.assignee) && (
                              <option value={task.assignee}>{task.assignee}</option>
                            )}
                            {taskPeople.map((p) => (
                              <option key={p.userId} value={p.label}>{p.label}</option>
                            ))}
                          </select>
                          <select className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm" onChange={(e) => updateTask(task.id, { priority: e.target.value as TaskPriority })} value={task.priority}>
                            <option value="Low">Low</option><option value="Medium">Medium</option><option value="High">High</option><option value="Urgent">Urgent</option>
                          </select>
                          <button className="btn btn-secondary btn-sm" onClick={() => startEditingTask(task)} type="button">Edit</button>
                        </>
                      )}
                      {!task.done && <button className="rounded-lg border border-[var(--line-soft)] bg-white px-3 py-1 text-sm font-semibold text-[var(--text-muted)]" onClick={() => confirmClear(taskClearId(task.id), task.title)} title="Clear (ignore) — not Done. Restore under Show cleared." type="button">Clear task</button>}
                      <button className="btn btn-secondary btn-sm" onClick={() => { void (async () => { if (!(await appConfirm("Remove this task?"))) return; if (!(await ensureDeleteAllowed("tasks"))) return; if (editingTaskId === task.id) cancelEditingTask(); removeTask(task.id); })(); }} type="button">Remove</button>
                    </div>
                  </div>
                </article>
              ))}
              {filteredTasks.length === 0 && (
                <p className="theme-surface rounded-xl border border-[var(--line-soft)] px-3 py-4 text-sm text-[var(--text-muted)]">No tasks found.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {activeView === "birthdays" && (
        <div className="space-y-4">
          <section className="panel-card p-4">
            <div className="flex items-center gap-3">
              <span className="text-2xl" role="img" aria-label="cake">🎂</span>
              <div>
                <h4 className="text-lg font-semibold">Birthdays This Week</h4>
                <p className="text-sm text-[var(--text-muted)]">{birthdayWeekLabel}</p>
              </div>
            </div>
          </section>

          {birthdayEntries.length === 0 ? (
            <section className="panel-card p-6 text-center">
              <p className="text-3xl" role="img" aria-label="party">🎉</p>
              <p className="mt-2 text-sm text-[var(--text-muted)]">
                No patient birthdays this week.
              </p>
            </section>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {birthdayEntries.map((entry) => {
                const birthYear = Number(entry.dob.split("-")[0]);
                const birthdayDate = new Date(new Date().getFullYear(), entry.birthdayMonth, entry.birthdayDay);
                const dayLabel = birthdayDate.toLocaleDateString("en-US", { weekday: "long" });
                const dateLabel = `${String(entry.birthdayMonth + 1).padStart(2, "0")}/${String(entry.birthdayDay).padStart(2, "0")}`;
                const age = new Date().getFullYear() - birthYear;
                return (
                  <article
                    key={entry.id}
                    className={`panel-card overflow-hidden ${entry.isToday ? "ring-2 ring-amber-400" : ""}`}
                  >
                    {entry.isToday && (
                      <div className="tone-warn px-3 py-1 text-center text-xs font-bold">
                        🎉 Today!
                      </div>
                    )}
                    <div className="flex items-start gap-3 p-4">
                      <span className="text-2xl leading-none" role="img" aria-label="birthday">{entry.isToday ? "🎂" : "🎁"}</span>
                      <div className="min-w-0 flex-1">
                        <Link
                          className="text-base font-bold text-[var(--brand-primary)] hover:underline"
                          href={openHref(entry.id)}
                        >
                          {entry.fullName}
                        </Link>
                        {hasPatientPhone(entry.phone) && (
                          <p className="mt-0.5 text-sm text-[var(--text-muted)]">
                            <SmsSendMenu
                              context={{
                                patient: {
                                  ...splitFullName(entry.fullName),
                                  fullName: entry.fullName,
                                },
                              }}
                              phone={entry.phone}
                            />
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-full bg-[var(--bg-soft)] px-2.5 py-1 font-semibold">
                            {dayLabel}, {dateLabel}
                          </span>
                          <span className="rounded-full bg-[var(--bg-soft)] px-2.5 py-1 font-semibold text-[var(--text-muted)]">
                            Turning {age}
                          </span>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      </>
      )}

      {showNewPatientModal && (
        <div className="modal-overlay fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/45 px-4 py-8">
          <ScrollLock />
          {/* Quick add: the name is enough. + Case opens a popup for
              attorney, date of injury, case number, and an optional first exam. */}
          <form className="panel-card mx-auto w-full max-w-3xl overflow-hidden p-0" data-testid="new-patient-modal" onSubmit={(e) => { e.preventDefault(); createNewPatient(); }}>
            <div className="flex items-start justify-between gap-3 border-b border-[var(--line-soft)] px-5 py-4">
              <div>
                {newPatientFromAddCase && (
                  <div className="mb-3 flex flex-wrap gap-2">
                    <button
                      className="rounded-full bg-[var(--bg-soft)] px-4 py-1.5 text-sm font-semibold"
                      onClick={() => {
                        setShowNewPatientModal(false);
                        setNewPatientFromAddCase(false);
                        setCasePopup({ source: "add" });
                      }}
                      type="button"
                    >
                      Existing
                    </button>
                    <button className="rounded-full bg-[var(--brand-primary)] px-4 py-1.5 text-sm font-semibold text-white" type="button">
                      New
                    </button>
                  </div>
                )}
                <h3 className="text-xl font-semibold">New Patient</h3>
                <p className="text-sm text-[var(--text-muted)]">First and last name are enough. + Case adds the attorney, date of injury, and first exam.</p>
              </div>
              <button aria-label="Close" className="btn btn-secondary btn-sm" onClick={closeNewPatientModal} type="button">
                Close
              </button>
            </div>

            <div className="space-y-5 px-5 py-4">
              <QuickFillBox
                attorneys={attorneyContacts.map((contact) => contact.name)}
                onFill={(result: QuickFillResult) => {
                  setNewPatientDraft((current) => ({
                    ...current,
                    ...(result.firstName ? { firstName: result.firstName } : {}),
                    ...(result.lastName ? { lastName: result.lastName } : {}),
                    ...(result.phone ? { phone: result.phone } : {}),
                    ...(result.dob ? { dob: result.dob } : {}),
                    ...(result.dateOfLoss ? { dateOfLoss: result.dateOfLoss } : {}),
                    ...(result.attorney ? { attorney: result.attorney } : {}),
                    ...(result.addressStreet ? { addressStreet: result.addressStreet } : {}),
                    ...(result.addressUnit ? { addressUnit: result.addressUnit } : {}),
                    ...(result.addressCity ? { addressCity: result.addressCity } : {}),
                    ...(result.addressState ? { addressState: result.addressState } : {}),
                    ...(result.addressZip ? { addressZip: result.addressZip } : {}),
                    ...(result.evalDate ? { evalDate: result.evalDate } : {}),
                    ...(result.evalTime ? { evalTime: result.evalTime } : {}),
                  }));
                  if (result.ask.length > 0) setNewPatientAsk(result.ask);
                }}
                todayIso={new Date().toISOString().slice(0, 10)}
              />
              {newPatientAsk.length > 0 && (
                <div className="tone-warn rounded-lg px-3 py-2 text-sm" data-testid="new-patient-ask">
                  <p className="font-semibold">Filled in by G.O.A.T. — please check:</p>
                  <ul className="ml-4 list-disc">{newPatientAsk.map((q) => <li key={q}>{q}</li>)}</ul>
                </div>
              )}
              <DuplicateCaseWarning matches={newPatientDuplicates} />

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Patient</h4>
                <div className="grid gap-3 sm:grid-cols-3" data-row="new-patient-identity">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Last Name *</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, lastName: event.target.value }))}
                    placeholder=""
                    value={newPatientDraft.lastName}
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">First Name *</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, firstName: event.target.value }))}
                    placeholder=""
                    value={newPatientDraft.firstName}
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Phone</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    inputMode="numeric"
                    maxLength={12}
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, phone: formatUsPhoneInput(event.target.value) }))}
                    placeholder="818-555-0123"
                    value={newPatientDraft.phone}
                  />
                </label>
                {returningMatches.length > 0 && returningDismissed !== returningKey && (
                  <div className="sm:col-span-3">
                    <ReturningPatientBanner
                      matches={returningMatches}
                      onDismiss={() => setReturningDismissed(returningKey)}
                      onFill={fillReturningPatient}
                    />
                  </div>
                )}
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">DOB</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    inputMode="numeric"
                    maxLength={10}
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, dob: formatUsDateInput(event.target.value) }))}
                    placeholder="MM/DD/YYYY"
                    value={newPatientDraft.dob}
                  />
                </label>
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Sex</span>
                  <select
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, sex: event.target.value as NewPatientDraft["sex"] }))}
                    value={newPatientDraft.sex}
                  >
                    <option value="">—</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                  </select>
                </label>
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Marital Status</span>
                  <select
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    data-field="marital-status"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, maritalStatus: event.target.value as NewPatientDraft["maritalStatus"] }))}
                    value={newPatientDraft.maritalStatus}
                  >
                    <option value="">—</option>
                    {maritalStatusOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                </div>
              </section>

              <section>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Address</h4>
                <div className="grid gap-3 sm:grid-cols-6" data-row="new-patient-address">
                  <div className="sm:col-span-4">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Address 1</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, addressStreet: event.target.value }))}
                    placeholder="Street address"
                    value={newPatientDraft.addressStreet}
                  />
                </label>
                  </div>
                  <div className="sm:col-span-2">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Address 2</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, addressUnit: event.target.value }))}
                    placeholder="Unit / Apt"
                    value={newPatientDraft.addressUnit}
                  />
                </label>
                  </div>
                  <div className="sm:col-span-3">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">City</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, addressCity: event.target.value }))}
                    placeholder="City"
                    value={newPatientDraft.addressCity}
                  />
                </label>
                  </div>
                  <div className="sm:col-span-1">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">State</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    maxLength={2}
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, addressState: event.target.value.toUpperCase().replace(/[^A-Z]/g, "") }))}
                    placeholder="State"
                    value={newPatientDraft.addressState}
                  />
                </label>
                  </div>
                  <div className="sm:col-span-2">
                <label className="grid min-w-0 gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">ZIP</span>
                  <input
                    className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    inputMode="numeric"
                    maxLength={10}
                    onChange={(event) => setNewPatientDraft((current) => ({ ...current, addressZip: event.target.value.replace(/[^\d-]/g, "") }))}
                    placeholder="ZIP"
                    value={newPatientDraft.addressZip}
                  />
                </label>
                  </div>
                </div>
              </section>

              <section className="grid gap-3 sm:grid-cols-3">
                <div className="grid content-start gap-3">
                  {multiLocation && (
                    <label className="grid min-w-0 gap-1">
                      <span className="text-sm font-semibold text-[var(--text-muted)]">Location</span>
                      <select
                        className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                        onChange={(event) => setNewPatientDraft((current) => ({ ...current, locationId: event.target.value }))}
                        value={newPatientDraft.locationId}
                      >
                        <option value="">Select location…</option>
                        {locations.map((loc) => (
                          <option key={loc.id} value={loc.id}>
                            {locationLabel(loc)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="grid gap-1">
                    <span className="text-sm font-semibold text-[var(--text-muted)]">Case type</span>
                    <CaseKindChoice
                      onChange={(kind) => setNewPatientDraft((current) => ({ ...current, isCashPatient: kind === "cash" }))}
                      testId="new-patient-kind"
                      value={newPatientDraft.isCashPatient ? "cash" : "pi"}
                    />
                  </div>
                </div>
              </section>

              {!newPatientDraft.isCashPatient && (
                <section data-row="new-patient-case">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="rounded-lg border border-dashed border-[var(--line-soft)] px-3 py-1.5 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
                      data-testid="new-patient-add-case"
                      onClick={() => openCasePopup({ source: "new" })}
                      type="button"
                    >
                      + Case
                    </button>
                    {(newPatientDraft.attorney.trim() || newPatientDraft.dateOfLoss.trim() || newPatientDraft.evalDate.trim()) && (
                      <p className="text-sm text-[var(--text-muted)]" data-testid="new-patient-case-summary">
                        {[
                          newPatientDraft.attorney.trim(),
                          newPatientDraft.dateOfLoss.trim() && `DOI ${newPatientDraft.dateOfLoss.trim()}`,
                          newPatientCaseNumberPreview && `Case # ${newPatientCaseNumberPreview}`,
                          newPatientDraft.evalDate.trim() && `Exam ${newPatientDraft.evalDate.trim()}${newPatientDraft.evalTime.trim() ? ` ${newPatientDraft.evalTime.trim()}` : ""}`,
                        ].filter(Boolean).join(" · ")}
                      </p>
                    )}
                    {(newPatientDraft.attorney.trim() || newPatientDraft.dateOfLoss.trim() || newPatientDraft.evalDate.trim() || newPatientDraft.evalTime.trim()) && (
                      <button
                        className="text-xs font-semibold text-[var(--text-muted)] hover:underline"
                        onClick={() => setNewPatientDraft((c) => ({ ...c, attorney: "", attorneyPhone: "", dateOfLoss: "", evalDate: "", evalTime: "" }))}
                        type="button"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </section>
              )}

              {newPatientBookingIssue && (
                <div className="tone-warn rounded-lg px-3 py-2 text-sm font-semibold" role="alert">
                  {newPatientBookingIssue.name} was saved, but the first visit wasn&apos;t booked ({newPatientBookingIssue.reason}). Book it from the Schedule.{" "}
                  <Link className="text-[var(--brand-primary)] underline" href={openHref(newPatientBookingIssue.patientId)}>Open patient</Link>
                </div>
              )}
              {newPatientMessage && <p className="text-sm font-semibold text-[#b43b34]">{newPatientMessage}</p>}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--line-soft)] bg-[var(--bg-soft)] px-5 py-3">
              <button className="btn btn-secondary" onClick={closeNewPatientModal} type="button">
                Cancel
              </button>
              <button className="btn btn-primary" type="submit">
                Create Patient
              </button>
            </div>
          </form>
        </div>
      )}

      {casePopup && (
        <NewPatientCasePopup
          attorneys={caseAttorneyOptions}
          conflict={caseConflict}
          initial={casePopupInitial()}
          key={casePopup.source === "intake" ? casePopup.patientId : casePopup.source}
          message={caseMessage}
          onCaseNumber={(dateOfLoss) => {
            const names = casePopupNames();
            return buildCaseNumberPreview(dateOfLoss, names.lastName, names.firstName);
          }}
          onClose={() => {
            setCasePopup(null);
            setAddCasePatientId("");
            setCaseMessage("");
            setCaseConflict(null);
          }}
          onDismissIssue={() => {
            setCaseMessage("");
            setCaseConflict(null);
          }}
          onSave={casePopup.source === "add" ? saveAddedCase : saveCasePopup}
          purpose={casePopup.source === "intake" ? "intake" : "new"}
          askKind={casePopup.source === "add"}
          showPatientPicker={casePopup.source === "add"}
          people={addCasePeople}
          attachedId={addCasePatientId}
          onAttach={setAddCasePatientId}
          onNewPatient={() => openNewPatientModal(true)}
        />
      )}

      <ContactGapPrompt
        gap={contactGap}
        onSaved={(contact) => {
          const savedName = contact.name.trim();
          if (contactGapCaseIdRef.current && savedName) {
            updatePatientRecordById(contactGapCaseIdRef.current, { attorney: savedName });
          }
        }}
        onClose={() => {
          setContactGap(null);
          contactGapCaseIdRef.current = "";
          const href = pendingLandingHrefRef.current;
          pendingLandingHrefRef.current = "";
          if (href) router.push(href);
        }}
      />

    </div>
  );
}

/** "Show cleared (N)" → the cleared tasks with who/when and Restore. */
function ClearedToggle({ list, open, setOpen, onRestore }: { list: ClearedRecord[]; open: boolean; setOpen: (v: boolean) => void; onRestore: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="text-left text-xs">
      <button className="font-semibold text-[var(--brand-primary)] hover:underline" onClick={() => setOpen(!open)} type="button">
        {open ? "Hide cleared" : `Show cleared (${list.length})`}
      </button>
      {open && (
        <ul className="mt-1 grid gap-1">
          {list.map((r) => (
            <li className="flex flex-wrap items-center gap-2 rounded-md bg-[var(--bg-soft)] px-2 py-1" key={r.id}>
              <span className="font-semibold">{r.label || r.id}</span>
              <span className="text-[var(--text-muted)]">cleared{r.by ? ` by ${r.by}` : ""}{r.updatedAt ? ` · ${new Date(r.updatedAt).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" })}` : ""}</span>
              <button className="font-semibold text-[var(--brand-primary)] hover:underline" onClick={() => onRestore(r.id)} type="button">Restore</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
