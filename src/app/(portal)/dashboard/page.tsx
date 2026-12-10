"use client";

import { DRILL_SORT_KEY, nextDrillSort, parseDrillSort, sortDrillPatients, type DrillSort } from "@/lib/referral-drill-sort";
import { useReferralTicks } from "@/hooks/use-referral-ticks";
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { PatientDemographicsSection } from "@/components/patient-demographics-section";
import { ATTORNEY_PERFORMANCE_SECTION, useRememberedOpen } from "@/components/remembered-open";
import { ScrollLock } from "@/components/scroll-lock";
import { ReviewsSummary, WeeklySummary } from "@/components/weekly-summary";
import { ActivityLogPanel } from "@/components/activity-log-panel";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import {
  MANAGER_DASHBOARD_SECTIONS,
  canSeeDashboardSection,
  type DashboardSection,
} from "@/lib/admin-access";
import { useCaseStatuses } from "@/hooks/use-case-statuses";
import { patients, type PatientRecord } from "@/lib/mock-data";
import { usePatientBilling } from "@/hooks/use-patient-billing";
import { usePatientPackages } from "@/hooks/use-patient-packages";
import { sumPackagePayments } from "@/lib/patient-packages";
import { useCashPayments } from "@/hooks/use-cash-payments";
import { useScheduleAppointments } from "@/hooks/use-schedule-appointments";
import { buildDischargeIndex, patientDischargeIso } from "@/lib/discharge-date";
import { buildInitialExamIndex, patientInitialExamIso } from "@/lib/initial-exam-date";
import { buildNewPatientIntakeIndex, isInNewPatientIntake } from "@/lib/patient-list-intake";
import { paidCaseMissingLabel, paidCasePercent, type PaidCaseMoney } from "@/lib/paid-case-percent";

// Legacy single-level sort keys, preserved only for migration to v2.
const ATTORNEY_SORT_COLUMN_KEY = "casemate.attorney-perf-sort-column.v1";
const ATTORNEY_SORT_ASC_KEY = "casemate.attorney-perf-sort-asc.v1";
// New multi-level sort: array of {column, asc} stored as JSON, max 3 levels.
const ATTORNEY_SORT_LEVELS_KEY = "casemate.attorney-perf-sort-levels.v1";
const ATTORNEY_MAX_SORT_LEVELS = 3;

type AttorneyStatColumn =
  | "attorney"
  | "received"
  | "active"
  | "discharged"
  | "readyToSubmit"
  | "submitted"
  | "dropped"
  | "paid"
  | "avgTimeToRb"
  | "avgTimeToPaid"
  | "percentPaid";

const attorneyStatColumns: AttorneyStatColumn[] = [
  "attorney",
  "received",
  "active",
  "discharged",
  "readyToSubmit",
  "submitted",
  "dropped",
  "paid",
  "avgTimeToRb",
  "avgTimeToPaid",
  "percentPaid",
];

const attorneyStatLabels: Record<AttorneyStatColumn, string> = {
  attorney: "Attorney",
  received: "Received",
  active: "Active",
  discharged: "Discharged",
  readyToSubmit: "Ready To Submit",
  submitted: "Submitted",
  dropped: "Dropped",
  paid: "Paid",
  avgTimeToRb: "Avg. Time To R&B",
  avgTimeToPaid: "Avg. Time To Paid",
  percentPaid: "% Paid",
};

type AttorneySortLevel = { column: AttorneyStatColumn; asc: boolean };
const defaultAttorneySortLevels: AttorneySortLevel[] = [{ column: "received", asc: false }];

function isAttorneyStatColumn(value: unknown): value is AttorneyStatColumn {
  return typeof value === "string" && attorneyStatColumns.includes(value as AttorneyStatColumn);
}

function loadAttorneySortLevels(): AttorneySortLevel[] {
  if (typeof window === "undefined") return defaultAttorneySortLevels;
  try {
    const raw = window.localStorage.getItem(ATTORNEY_SORT_LEVELS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const cleaned: AttorneySortLevel[] = [];
        const seen = new Set<AttorneyStatColumn>();
        for (const entry of parsed) {
          if (!entry || typeof entry !== "object") continue;
          const col = (entry as { column?: unknown }).column;
          const asc = (entry as { asc?: unknown }).asc;
          if (!isAttorneyStatColumn(col) || typeof asc !== "boolean") continue;
          if (seen.has(col)) continue;
          seen.add(col);
          cleaned.push({ column: col, asc });
          if (cleaned.length >= ATTORNEY_MAX_SORT_LEVELS) break;
        }
        if (cleaned.length > 0) return cleaned;
      }
    }
    // One-time migration from the old single-key pair.
    const oldCol = window.localStorage.getItem(ATTORNEY_SORT_COLUMN_KEY);
    const oldAsc = window.localStorage.getItem(ATTORNEY_SORT_ASC_KEY);
    if (isAttorneyStatColumn(oldCol)) {
      return [{ column: oldCol, asc: oldAsc === "true" }];
    }
    return defaultAttorneySortLevels;
  } catch {
    return defaultAttorneySortLevels;
  }
}

function saveAttorneySortLevels(levels: AttorneySortLevel[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(ATTORNEY_SORT_LEVELS_KEY, JSON.stringify(levels));
}

const monthOrder = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DAYS_PER_MONTH = 30.436875;

function monthNameFromDate(dateValue: string) {
  const date = new Date(`${dateValue}T00:00:00`);
  return date.toLocaleString("en-US", { month: "long" });
}

/**
 * Parse a date string that may be in several formats and return the year
 * and month name. Initial Exam is stored as the user typed it (US format
 * MM/DD/YYYY), while other dates are ISO (YYYY-MM-DD). Returns null if
 * the value is empty or unparseable so the chart can skip it instead of
 * bucketing everything under a bogus month.
 */
function parseFlexibleDate(value: string | undefined): { year: number; monthName: string } | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") return null;

  // ISO first: YYYY-MM-DD (optionally followed by anything)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    if (!Number.isFinite(year) || month < 1 || month > 12) return null;
    return { year, monthName: monthOrder[month - 1] };
  }

  // US: M/D/YY or M/D/YYYY (optionally followed by anything)
  const usMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!usMatch) return null;
  const month = Number(usMatch[1]);
  let year = Number(usMatch[3]);
  if (year < 100) year += 2000;
  if (!Number.isFinite(year) || month < 1 || month > 12) return null;
  return { year, monthName: monthOrder[month - 1] };
}

function normalizeAttorneyKey(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanAttorneyLabel(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

/** One patient inside a referral drill-down (click a facility / specialist). */
type ReferralPatient = {
  id: string;
  name: string;
  caseStatus: string;
  /** Study counts at this facility. Both 0 for a specialist referral. */
  xray: number;
  mri: number;
  sentDate: string;
  attorney: string;
  /** Date of Loss (date of injury) as MM/DD/YYYY. */
  dateOfLoss: string;
};

/** Case fields shown on every drill-down row. */
function caseCols(patient: { attorney?: string; dateOfLoss?: string }): { attorney: string; dateOfLoss: string } {
  const raw = (patient.dateOfLoss ?? "").trim();
  const isoM = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return { attorney: (patient.attorney ?? "").trim(), dateOfLoss: isoM ? `${isoM[2]}/${isoM[3]}/${isoM[1]}` : raw };
}

/** "MM/DD/YYYY" or "YYYY-MM-DD" → a string that sorts chronologically. */
function sortableDate(value: string): string {
  const raw = (value ?? "").trim();
  const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return raw;
}

/** The send date off a referral record, whatever it happens to be called. */
function refSentDate(ref: Record<string, unknown>): string {
  const value = ref.sentDate ?? ref.dateSent ?? ref.sent;
  return typeof value === "string" ? value.trim() : "";
}

/** Newest referral first; undated last; ties broken by name. */
function sortReferralPatients(rows: ReferralPatient[]): ReferralPatient[] {
  return [...rows].sort((a, b) => {
    const aDate = sortableDate(a.sentDate);
    const bDate = sortableDate(b.sentDate);
    if (aDate && bDate && aDate !== bDate) return bDate.localeCompare(aDate);
    if (aDate && !bDate) return -1;
    if (!aDate && bDate) return 1;
    return a.name.localeCompare(b.name);
  });
}

function extractSpecialistLabel(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") {
    return "";
  }
  const withoutLeadingDate = trimmed.replace(/^\d{1,2}\/\d{1,2}\/\d{2,4}\s*/, "").trim();
  return withoutLeadingDate || trimmed;
}

function parseDollar(value: string | undefined): number {
  if (!value) return 0;
  const cleaned = value.replace(/[^0-9.\-]/g, "");
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

/** Live billing amount when one was entered, otherwise the saved field. 0 means blank. */
function enteredDollar(live: number | undefined, saved: string | undefined): number {
  if (typeof live === "number" && live > 0) return live;
  const parsed = parseDollar(saved);
  return parsed > 0 ? parsed : 0;
}

function parseMatrixDate(value: string | undefined): Date | null {
  if (!value) return null;
  const s = value.trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // US MM/DD/YYYY
  if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); // ISO YYYY-MM-DD
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Whole-day gap between two milestone dates. Returns null unless BOTH
// dates are present and the interval is positive — so incomplete cases
// (missing an endpoint) and zero/negative spans never enter an average
// and skew it. This is the "completed items only" rule.
function daysBetween(startValue: string | undefined, endValue: string | undefined): number | null {
  const start = parseMatrixDate(startValue);
  const end = parseMatrixDate(endValue);
  if (!start || !end) return null;
  const diff = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  return diff > 0 ? diff : null;
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

function average(values: number[]) {
  if (!values.length) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function formatMonthsFromDays(value: number) {
  if (!value) {
    return "N/A";
  }
  const months = value / DAYS_PER_MONTH;
  return `${months.toFixed(1)} months`;
}

function formatAverageCaseCount(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return "0";
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Default the year filter to the current calendar year if any patient
 * has a date-of-loss in it. Otherwise fall back to "ALL" so a brand-new
 * account doesn't open to an empty chart. Evaluated once at mount.
 */
function getDefaultYear(): string {
  const currentYear = new Date().getFullYear().toString();
  const hasCurrentYear = patients.some((patient) => {
    if (!patient.dateOfLoss) return false;
    try {
      return new Date(`${patient.dateOfLoss}T00:00:00`).getFullYear().toString() === currentYear;
    } catch {
      return false;
    }
  });
  return hasCurrentYear ? currentYear : "ALL";
}

/** Collapsible Dashboard section; open/closed is remembered per user (cloud-backed prefs). */
function DashboardSection({
  id,
  title,
  children,
}: {
  id: DashboardSection;
  title: string;
  children: React.ReactNode;
}) {
  const { open, toggle } = useRememberedOpen(id);
  return (
    <section className="panel-card p-4">
      <button
        className="flex w-full items-center justify-between rounded-xl section-bar px-3 py-2 text-lg font-semibold text-white"
        onClick={toggle}
        type="button"
      >
        <span>{title}</span>
        <span className="text-xl">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="mt-4">{children}</div>}
    </section>
  );
}

function CollapseChevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      viewBox="0 0 24 24"
    >
      <path d="m9 5 7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function DashboardPage() {
  const { roleTier } = useWorkspaceAccess();
  const attorneyPerformance = useRememberedOpen(ATTORNEY_PERFORMANCE_SECTION);
  // Discharge dates as the patient page's Discharge box shows them.
  const { scheduleAppointments } = useScheduleAppointments();
  const dischargeIndex = useMemo(() => buildDischargeIndex(scheduleAppointments), [scheduleAppointments]);
  // The date in each patient's Initial Exam box: saved (as stored), else the
  // earliest checked-in/out New Patient visit — lib/initial-exam-date.
  const initialExamIndex = useMemo(() => buildInitialExamIndex(scheduleAppointments), [scheduleAppointments]);
  // New Patient Intake needs every visit (any checked-in visit means seen).
  const intakeVisitIndex = useMemo(() => buildNewPatientIntakeIndex(scheduleAppointments), [scheduleAppointments]);
  const initialExamOf = useCallback(
    (patient: PatientRecord) => {
      const saved = patient.matrix?.initialExam ?? "";
      return saved.trim() ? saved : patientInitialExamIso(patient, initialExamIndex);
    },
    [initialExamIndex],
  );
  const { adminAccess } = useAdminAccess();
  // Clicking a facility / specialist row opens the list of who was sent there.
  const [referralDrill, setReferralDrill] = useState<{
    kind: "imaging" | "specialist";
    title: string;
    subtitle: string;
    patients: ReferralPatient[];
  } | null>(null);
  // Ticked-off patients, remembered per place so a half-worked list
  // survives closing the panel. Per browser, on purpose — this is a
  // personal "who have I called" marker, not shared office state.
  // Personal ticks, saved locally + in the cloud and merged per tick.
  const { checked: referralChecked, toggle: toggleReferralCheck } = useReferralTicks();
  // Drill-down sort (default Patient A–Z); saved per user, mirrored to the cloud.
  const [drillSort, setDrillSort] = useState<DrillSort>(() =>
    typeof window === "undefined" ? parseDrillSort(null) : parseDrillSort(window.localStorage.getItem(DRILL_SORT_KEY)),
  );
  const changeDrillSort = (k: DrillSort["key"]) => {
    const next = nextDrillSort(drillSort, k);
    setDrillSort(next);
    try {
      window.localStorage.setItem(DRILL_SORT_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };
  const { caseStatuses, statusLabel } = useCaseStatuses();
  // Live patient-billing records. The patient page writes paid amount
  // to BOTH this store (canonical) and patient.matrix.paidAmount (legacy
  // mirror). The matrix mirror can drift — SQL-migrated patients may
  // never have had it populated, and certain save paths can clobber it
  // back to "0" before the user re-enters a value. Reading from the
  // billing store first means the Billing Snapshot always reflects the
  // same Paid value the user sees in Additional Details → $ Paid Amount.
  const { getRecord: getPatientBillingRecord } = usePatientBilling();
  const { packagesByPatient } = usePatientPackages();
  const { paymentsByPatient } = useCashPayments();
  // Live filters — every dropdown/search update applies immediately, no
  // Go button. Previously we had a draft/applied split gated behind GO;
  // that friction wasn't worth the re-render cost on a mock-data page.
  const [year, setYear] = useState<string>(getDefaultYear);

  // Cash-patient revenue, filtered by the selected Year (packages by
  // purchase date, cash payments by payment date). Refunded packages
  // excluded from revenue. Also builds a per-patient outstanding list.
  const cashStats = useMemo(() => {
    const inYear = (dateStr: string | undefined) =>
      year === "ALL" || parseFlexibleDate(dateStr)?.year.toString() === year;
    const nameById = new Map(patients.map((p) => [p.id, p.fullName]));
    const activePatientIds = new Set<string>();

    let cashCollected = 0;
    for (const [pid, entries] of Object.entries(paymentsByPatient)) {
      for (const entry of entries) {
        if (!inYear(entry.date)) continue;
        cashCollected += entry.amount;
        activePatientIds.add(pid);
      }
    }

    let packagesSold = 0;
    let activePackages = 0;
    let packageValue = 0;
    let packagePaid = 0;
    const outstandingByPatient = new Map<string, number>();
    for (const [pid, pkgs] of Object.entries(packagesByPatient)) {
      for (const pkg of pkgs) {
        if (pkg.status === "refunded") continue;
        if (!inYear(pkg.purchaseDate)) continue;
        packagesSold += 1;
        if (pkg.status === "active") activePackages += 1;
        packageValue += pkg.snapshot.discountedPrice;
        const paid = sumPackagePayments(pkg);
        packagePaid += paid;
        activePatientIds.add(pid);
        const bal = pkg.snapshot.discountedPrice - paid;
        if (bal > 0) {
          outstandingByPatient.set(pid, (outstandingByPatient.get(pid) ?? 0) + bal);
        }
      }
    }
    const packageOutstanding = Math.max(0, packageValue - packagePaid);
    const outstandingList = Array.from(outstandingByPatient.entries())
      .map(([pid, amount]) => ({ pid, name: nameById.get(pid) ?? "Unknown", amount }))
      .sort((a, b) => b.amount - a.amount);
    const totalCashRoster = patients.filter((p) => !p.deleted && p.isCashPatient).length;

    return {
      cashPatients: year === "ALL" ? totalCashRoster : activePatientIds.size,
      packagesSold,
      activePackages,
      packageValue,
      packagePaid,
      packageOutstanding,
      cashCollected,
      totalCollected: cashCollected + packagePaid,
      outstandingList,
    };
  }, [packagesByPatient, paymentsByPatient, year]);
  const [attorney, setAttorney] = useState("ALL");
  const [status, setStatus] = useState("ALL");
  // Billing Snapshot starts hidden so nothing sensitive is visible when
  // the page first opens — click to reveal.
  const [showBilling, setShowBilling] = useState(false);
  const [showCash, setShowCash] = useState(false);

  const [attorneySortLevels, setAttorneySortLevels] = useState<AttorneySortLevel[]>(
    () => loadAttorneySortLevels(),
  );
  const persistAttorneySortLevels = (next: AttorneySortLevel[]) => {
    setAttorneySortLevels(next);
    saveAttorneySortLevels(next);
  };
  // Click a column header to sort by it. If it's already the sort column,
  // clicking toggles the direction. Text (Attorney) defaults to A→Z, the
  // numeric columns to highest-first.
  const handleAttorneyColumnClick = (colId: AttorneyStatColumn) => {
    const primary = attorneySortLevels[0];
    const asc =
      primary && primary.column === colId ? !primary.asc : colId === "attorney";
    persistAttorneySortLevels([{ column: colId, asc }]);
  };
  const updateAttorneySortLevel = (index: number, patch: Partial<AttorneySortLevel>) => {
    const next = attorneySortLevels.map((level, i) => (i === index ? { ...level, ...patch } : level));
    persistAttorneySortLevels(next);
  };
  const removeAttorneySortLevel = (index: number) => {
    if (attorneySortLevels.length <= 1) return;
    persistAttorneySortLevels(attorneySortLevels.filter((_, i) => i !== index));
  };
  const addAttorneySortLevel = () => {
    if (attorneySortLevels.length >= ATTORNEY_MAX_SORT_LEVELS) return;
    const used = new Set(attorneySortLevels.map((l) => l.column));
    const nextCol = attorneyStatColumns.find((c) => !used.has(c)) ?? attorneyStatColumns[0];
    // Numeric columns default to descending; text (Attorney) to ascending.
    persistAttorneySortLevels([
      ...attorneySortLevels,
      { column: nextCol, asc: nextCol === "attorney" },
    ]);
  };

  const years = useMemo(
    () => {
      const collected = new Set<string>();
      for (const patient of patients) {
        const parsed = parseFlexibleDate(patient.dateOfLoss);
        if (parsed && Number.isFinite(parsed.year)) {
          collected.add(parsed.year.toString());
        }
      }
      // Sort years newest-first for a more natural dropdown order
      const sorted = Array.from(collected).sort((a, b) => Number(b) - Number(a));
      return ["ALL", ...sorted];
    },
    [],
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
    // Sort case-insensitively so "ymPK" sits next to "YMPK" and "Ace Law"
    // appears at the top instead of buried mid-list. Patients page already
    // does this; statistics page was missing the sort and ended up with
    // attorneys ordered by first-seen-in-patient-list which read random.
    return [
      "ALL",
      ...Array.from(deduped.values()).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
    ];
  }, []);

  const statusFilterOptions = useMemo(
    () => caseStatuses.map((statusConfig) => statusConfig.name),
    [caseStatuses],
  );

  const filteredPatients = useMemo(() => {
    return patients.filter((patient) => {
      if (patient.deleted) return false; // Trash never counts.
      // Cash cases stay out of the PI statistics. Their own cash numbers are separate.
      if (patient.isCashPatient) return false;
      // Still in New Patient Intake (no attorney, or never seen). Not a case yet.
      if (isInNewPatientIntake(patient, intakeVisitIndex)) return false;
      const matchesYear =
        year === "ALL" ||
        (parseFlexibleDate(patient.dateOfLoss)?.year.toString() === year);

      const matchesAttorney =
        attorney === "ALL" ||
        normalizeAttorneyKey(patient.attorney) === normalizeAttorneyKey(attorney);

      const matchesStatus = status === "ALL" || patient.caseStatus === status;

      return matchesYear && matchesAttorney && matchesStatus;
    });
  }, [attorney, initialExamIndex, status, year]);

  const locationPatients = useMemo(
    () => patients.filter((patient) => !patient.deleted && !patient.isCashPatient && !isInNewPatientIntake(patient, intakeVisitIndex)),
    [initialExamIndex],
  );

  // Billing data from Additional Details → $ Billed, $ Paid Amount.
  // Prefer the live patient-billing record (canonical post-rollout
  // store, written every save) and fall back to the legacy matrix
  // mirror for any patient that doesn't have a billing record yet
  // (e.g. SQL-imported patients that haven't been opened in the new
  // patient page since the rollout). This matches what the user sees
  // in the $ Paid Amount field on the patient page — previously the
  // snapshot read the legacy mirror only, which could be stale or
  // "0" while the live billing record had the real value.
  const billingData = useMemo(() => {
    let billedTotal = 0;
    let paidTotal = 0;
    let billedCaseCount = 0; // patients with billed > 0
    let paidCaseCount = 0; // patients with paid > 0
    const paidCaseMoney: PaidCaseMoney[] = [];

    filteredPatients.forEach((patient) => {
      const billing = getPatientBillingRecord(patient.id);
      const billed = enteredDollar(billing?.billedAmount, patient.matrix?.billed);
      const paid = enteredDollar(billing?.paidAmount, patient.matrix?.paidAmount);
      billedTotal += billed;
      paidTotal += paid;
      if (billed > 0) billedCaseCount += 1;
      if (paid > 0) paidCaseCount += 1;
      paidCaseMoney.push({ caseStatus: patient.caseStatus, billed, paid });
    });

    const paidCases = paidCasePercent(paidCaseMoney);
    const avgBilled = billedCaseCount ? billedTotal / billedCaseCount : 0;
    const avgPaid = paidCaseCount ? paidTotal / paidCaseCount : 0;

    return {
      billedTotal,
      paidTotal,
      paidRate: paidCases.percent,
      paidMissingAmount: paidCases.missingAmount,
      avgBilled,
      avgPaid,
    };
  }, [filteredPatients, getPatientBillingRecord]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    caseStatuses.forEach((statusConfig) => {
      counts[statusConfig.name] = 0;
    });

    filteredPatients.forEach((patient) => {
      counts[patient.caseStatus] = (counts[patient.caseStatus] ?? 0) + 1;
    });
    return counts;
  }, [caseStatuses, filteredPatients]);

  // Cases By Month buckets by the patient's INITIAL EXAM date (the day
  // the patient first walked into the office), not date-of-loss. We parse
  // the raw user-entered value flexibly (US or ISO), skip anything
  // unparseable or missing, and — when a specific year is selected in
  // the filter — only count exams that fall inside that calendar year.
  // "ALL" aggregates across every year's exams.
  const monthCounts = useMemo(() => {
    const counts: Record<string, number> = Object.fromEntries(
      monthOrder.map((monthName) => [monthName, 0]),
    ) as Record<string, number>;

    filteredPatients.forEach((patient) => {
      const parsed = parseFlexibleDate(initialExamOf(patient));
      if (!parsed) return;
      if (year !== "ALL" && parsed.year.toString() !== year) return;
      counts[parsed.monthName] += 1;
    });

    return monthOrder.map((monthName) => ({
      month: monthName,
      count: counts[monthName],
    }));
  }, [filteredPatients, year, initialExamOf]);

  const totalCasesAcrossMonths = monthCounts.reduce((sum, entry) => sum + entry.count, 0);
  const monthsWithCases = monthCounts.filter((entry) => entry.count > 0).length;
  const averageCasesPerMonth = monthsWithCases > 0 ? totalCasesAcrossMonths / monthsWithCases : 0;

  // Cycle time averages from patient matrix (Additional Details)
  const timelineAverages = useMemo(() => {
    const initialToDischargeValues: number[] = [];
    const dischargeToRbValues: number[] = [];
    const rbToPaidValues: number[] = [];

    filteredPatients.forEach((patient) => {
      const m = patient.matrix;
      // Compute from the actual saved milestone DATES (the precomputed
      // matrix.initialToDischarge/dischargeToRb/rbToPaid fields are never
      // written by the app, so they were empty/garbage).
      // Discharge = the date in the patient's Discharge box (lib/discharge-date).
      const discharge = patientDischargeIso(patient, dischargeIndex);
      const itd = daysBetween(initialExamOf(patient), discharge);
      const dtr = daysBetween(discharge, m?.rbSent);
      const rtp = daysBetween(m?.rbSent, m?.paidDate);
      if (itd !== null) initialToDischargeValues.push(itd);
      if (dtr !== null) dischargeToRbValues.push(dtr);
      if (rtp !== null) rbToPaidValues.push(rtp);
    });

    return {
      initialToDischarge: average(initialToDischargeValues),
      dischargeToRb: average(dischargeToRbValues),
      rbToPaid: average(rbToPaidValues),
    };
  }, [dischargeIndex, filteredPatients, initialExamOf]);

  const imagingFacilityStats = useMemo(() => {
    type FacilityRow = {
      facility: string;
      xray: number;
      mri: number;
      casePatientIds: Set<string>;
      // Who was sent there, so the row can open the actual list of names.
      patients: Map<string, ReferralPatient>;
    };
    const grouped: Record<string, FacilityRow> = {};

    // Cases = distinct patients sent to the facility (any modality). Xrays/MRIs
    // = total studies (one per imaged region; a bilateral extremity = two).
    const addReferral = (
      patient: { id: string; fullName: string; caseStatus: string; attorney?: string; dateOfLoss?: string },
      facility: string,
      type: "xray" | "mri",
      count: number,
      sentDate: string,
    ) => {
      const key = facility.toLowerCase();
      if (!grouped[key]) {
        grouped[key] = {
          facility,
          xray: 0,
          mri: 0,
          casePatientIds: new Set<string>(),
          patients: new Map<string, ReferralPatient>(),
        };
      }
      grouped[key].casePatientIds.add(patient.id);
      const row = grouped[key].patients.get(patient.id) ?? {
        id: patient.id,
        name: patient.fullName,
        caseStatus: patient.caseStatus,
        ...caseCols(patient),
        xray: 0,
        mri: 0,
        sentDate: "",
      };
      if (type === "xray") row.xray += count;
      else row.mri += count;
      // Keep the most recent send date for this patient at this facility.
      if (sentDate && (!row.sentDate || sortableDate(sentDate) > sortableDate(row.sentDate))) {
        row.sentDate = sentDate;
      }
      grouped[key].patients.set(patient.id, row);
      if (type === "xray") {
        grouped[key].xray += count;
      } else {
        grouped[key].mri += count;
      }
    };

    // One study per imaged region; a bilateral (BL) extremity is two studies
    // (left + right). A referral with no regions still counts as one.
    const countStudies = (ref: Record<string, unknown>): number => {
      const regions = Array.isArray(ref.regions) ? (ref.regions as string[]) : [];
      if (!regions.length) return 1;
      const laterality =
        ref.lateralityByRegion && typeof ref.lateralityByRegion === "object"
          ? (ref.lateralityByRegion as Record<string, string>)
          : {};
      let count = 0;
      for (const region of regions) {
        count += laterality[region] === "BL" ? 2 : 1;
      }
      return count;
    };

    filteredPatients.forEach((patient) => {
      // X-Ray referrals
      if (Array.isArray(patient.xrayReferrals)) {
        for (const raw of patient.xrayReferrals) {
          const ref = raw as Record<string, unknown>;
          if (ref.isPrior === true) continue; // outside study, not our referral
          const center = typeof ref.center === "string" ? ref.center.trim() : "";
          if (!center) continue;
          addReferral(patient, center, "xray", countStudies(ref), refSentDate(ref));
        }
      }
      // MRI / CT referrals
      if (Array.isArray(patient.mriReferrals)) {
        for (const raw of patient.mriReferrals) {
          const ref = raw as Record<string, unknown>;
          if (ref.isPrior === true) continue; // outside study, not our referral
          const center = typeof ref.center === "string" ? ref.center.trim() : "";
          if (!center) continue;
          addReferral(patient, center, "mri", countStudies(ref), refSentDate(ref));
        }
      }
    });

    return Object.values(grouped)
      .map((row) => ({
        facility: row.facility,
        cases: row.casePatientIds.size,
        xray: row.xray,
        mri: row.mri,
        total: row.xray + row.mri,
        patients: sortReferralPatients([...row.patients.values()]),
      }))
      .sort((a, b) => b.total - a.total);
  }, [filteredPatients]);

  const buildSpecialistStats = useCallback((list: PatientRecord[]) => {
    const grouped: Record<
      string,
      { specialist: string; casePatientIds: Set<string>; patients: Map<string, ReferralPatient> }
    > = {};
    const bucket = (name: string) => {
      const key = name.toLowerCase();
      if (!grouped[key]) {
        grouped[key] = {
          specialist: name,
          casePatientIds: new Set<string>(),
          patients: new Map<string, ReferralPatient>(),
        };
      }
      return grouped[key];
    };

    list.forEach((patient) => {
      // Read from specialistReferrals array (the actual saved data)
      if (Array.isArray(patient.specialistReferrals)) {
        for (const raw of patient.specialistReferrals) {
          const ref = raw as Record<string, unknown>;
          const name = typeof ref.specialist === "string" ? ref.specialist.trim() : "";
          if (!name || name === "-") continue;

          const entry = bucket(name);
          entry.casePatientIds.add(patient.id);
          entry.patients.set(patient.id, {
            id: patient.id,
            name: patient.fullName,
            caseStatus: patient.caseStatus,
            ...caseCols(patient),
            xray: 0,
            mri: 0,
            sentDate: refSentDate(ref),
          });
        }
      }

      // Fallback: also check matrix.specialistSent for older data
      if (!Array.isArray(patient.specialistReferrals) || patient.specialistReferrals.length === 0) {
        const specialist = extractSpecialistLabel(patient.matrix?.specialistSent ?? "");
        if (!specialist) return;

        const entry = bucket(specialist);
        entry.casePatientIds.add(patient.id);
        entry.patients.set(patient.id, {
          id: patient.id,
          name: patient.fullName,
          caseStatus: patient.caseStatus,
          ...caseCols(patient),
          xray: 0,
          mri: 0,
          sentDate: patient.matrix?.specialistSent ?? "",
        });
      }
    });

    return Object.values(grouped)
      .map((row) => ({
        specialist: row.specialist,
        cases: row.casePatientIds.size,
        patients: sortReferralPatients([...row.patients.values()]),
      }))
      .sort((a, b) => b.cases - a.cases);
  }, []);
  const specialistReferralStats = useMemo(() => buildSpecialistStats(filteredPatients), [buildSpecialistStats, filteredPatients]);
  // Same rows with only Attorney/Status applied — tells the drill-down how many
  // of a specialist's patients the Year filter (by Date of Loss) is hiding.
  const specialistAllYears = useMemo(() => {
    if (year === "ALL") return null;
    const list = patients.filter((p) => !p.deleted && !p.isCashPatient && !isInNewPatientIntake(p, intakeVisitIndex) && (attorney === "ALL" || normalizeAttorneyKey(p.attorney) === normalizeAttorneyKey(attorney)) && (status === "ALL" || p.caseStatus === status));
    return new Map(buildSpecialistStats(list).map((r) => [r.specialist.toLowerCase(), r.cases]));
  }, [attorney, buildSpecialistStats, initialExamIndex, status, year]);

  const attorneyStats = useMemo(() => {
    const grouped: Record<
      string,
      {
        attorney: string;
        received: number;
        active: number;
        discharged: number;
        readyToSubmit: number;
        submitted: number;
        dropped: number;
        paid: number;
        billed: number;
        collected: number;
        paidCaseMoney: PaidCaseMoney[];
        timeToRbValues: number[];
        timeToPaidValues: number[];
      }
    > = {};

    filteredPatients.forEach((patient) => {
      const attorneyKey = normalizeAttorneyKey(patient.attorney);
      if (!grouped[attorneyKey]) {
        grouped[attorneyKey] = {
          attorney: cleanAttorneyLabel(patient.attorney),
          received: 0,
          active: 0,
          discharged: 0,
          readyToSubmit: 0,
          submitted: 0,
          dropped: 0,
          paid: 0,
          billed: 0,
          collected: 0,
          paidCaseMoney: [],
          timeToRbValues: [],
          timeToPaidValues: [],
        };
      }

      const row = grouped[attorneyKey];
      row.received += 1;
      row.active += patient.caseStatus === "Active" ? 1 : 0;
      row.discharged += patient.caseStatus === "Discharged" ? 1 : 0;
      row.readyToSubmit += patient.caseStatus === "Ready To Submit" ? 1 : 0;
      row.submitted += patient.caseStatus === "Submitted" ? 1 : 0;
      row.dropped += patient.caseStatus === "Dropped" ? 1 : 0;
      row.paid += patient.caseStatus === "Paid" ? 1 : 0;

      // Billing — prefer live patient-billing record (canonical), fall
      // back to legacy matrix mirror only when no record exists. Same
      // reasoning as the Billing Snapshot above: the matrix mirror can
      // be stale while the billing record holds the user-entered value.
      const billing = getPatientBillingRecord(patient.id);
      const billed = enteredDollar(billing?.billedAmount, patient.matrix?.billed);
      const paid = enteredDollar(billing?.paidAmount, patient.matrix?.paidAmount);
      row.billed += billed;
      row.collected += paid;
      row.paidCaseMoney.push({ caseStatus: patient.caseStatus, billed, paid });

      // Timeline from the saved milestone dates (completed spans only).
      const dtr = daysBetween(patientDischargeIso(patient, dischargeIndex), patient.matrix?.rbSent);
      const rtp = daysBetween(patient.matrix?.rbSent, patient.matrix?.paidDate);
      if (dtr !== null) row.timeToRbValues.push(dtr);
      if (rtp !== null) row.timeToPaidValues.push(rtp);
    });

    return Object.values(grouped).map((row) => {
      const avgTimeToRb = average(row.timeToRbValues);
      const avgTimeToPaid = average(row.timeToPaidValues);
      const paidCases = paidCasePercent(row.paidCaseMoney);
      return {
        ...row,
        avgTimeToRb,
        avgTimeToPaid,
        percentPaid: paidCases.percent,
        paidMissingAmount: paidCases.missingAmount,
      };
    });
  }, [dischargeIndex, filteredPatients, getPatientBillingRecord]);

  // Role gate: admins see everything; a manager sees what Settings →
  // Admin Access allows; staff see nothing (the nav hides the page too).
  const canSee = (section: DashboardSection) =>
    canSeeDashboardSection(roleTier, section, adminAccess);
  const visibleSections =
    MANAGER_DASHBOARD_SECTIONS.filter((s) => canSee(s.key)).length + (canSee("statistics") ? 1 : 0);

  const sortedAttorneyStats = useMemo(() => {
    const compareBy = (
      a: (typeof attorneyStats)[number],
      b: (typeof attorneyStats)[number],
      column: AttorneyStatColumn,
      asc: boolean,
    ) => {
      let cmp: number;
      if (column === "attorney") {
        cmp = a.attorney.localeCompare(b.attorney);
      } else if (column === "avgTimeToRb" || column === "avgTimeToPaid" || column === "percentPaid") {
        // Rows with no timing data, or no Paid cases (displayed as "N/A"),
        // always sort to the bottom regardless of direction.
        const av = a[column];
        const bv = b[column];
        if (!av && !bv) cmp = 0;
        else if (!av) return 1;
        else if (!bv) return -1;
        else cmp = av - bv;
      } else {
        cmp = (a[column] as number) - (b[column] as number);
      }
      return asc ? cmp : -cmp;
    };
    const items = [...attorneyStats];
    items.sort((a, b) => {
      for (const level of attorneySortLevels) {
        const c = compareBy(a, b, level.column, level.asc);
        if (c !== 0) return c;
      }
      // Final tiebreaker so the order is stable when all sort levels match.
      return a.attorney.localeCompare(b.attorney);
    });
    return items;
  }, [attorneyStats, attorneySortLevels]);

  return (
    <div className="space-y-5">
      {visibleSections === 0 && (
        <section className="panel-card p-4 text-sm text-[var(--text-muted)]">
          Your role doesn&apos;t include any Statistics sections. An admin can change that in Settings → Roles & Permissions.
        </section>
      )}
      {canSee("weeklySummary") && (
      <DashboardSection id="weeklySummary" title="Weekly Summary">
        <WeeklySummary />
      </DashboardSection>
      )}

      {canSee("reviews") && (
      <DashboardSection id="reviews" title="Reviews">
        <ReviewsSummary />
      </DashboardSection>
      )}

      {canSee("activityLog") && (
      <DashboardSection id="activityLog" title="Activity Log">
        <ActivityLogPanel />
      </DashboardSection>
      )}

      {canSee("statistics") && (
      <DashboardSection id="statistics" title="Statistics">
    <div className="space-y-5">
      <section className="panel-card p-4">

        <div className="space-y-3 rounded-xl border border-[var(--line-soft)] bg-white p-3">
          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Year
              <select
                className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => setYear(event.target.value)}
                value={year}
              >
                {years.map((yearOption) => (
                  <option key={yearOption} value={yearOption}>
                    {yearOption}
                  </option>
                ))}
              </select>
            </label>

            <label className="grid gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Attorney
              <select
                className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => setAttorney(event.target.value)}
                value={attorney}
              >
                {attorneyOptions.map((attorneyOption) => (
                  <option key={attorneyOption} value={attorneyOption}>
                    {attorneyOption}
                  </option>
                ))}
              </select>
            </label>

            <label className="grid gap-1 text-sm font-semibold text-[var(--text-muted)]">
              Status
              <select
                className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 font-normal text-[var(--text-primary)]"
                onChange={(event) => setStatus(event.target.value)}
                value={status}
              >
                <option value="ALL">ALL</option>
                {statusFilterOptions.map((statusOption) => (
                  <option key={statusOption} value={statusOption}>
                    {statusLabel(statusOption)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </section>

      <div className="space-y-5">
        {/* Left: the four snapshot cards in a 2×2. Beside them, on a wide
            screen: Cases By Month, Imaging, and Specialists. Narrow screens
            stack the whole row. */}
        <section
          className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(22rem,36rem)_minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,0.95fr)]"
          data-statistics-layout="top"
        >
          <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2" data-statistics-layout="2x2">
          <article className="panel-card h-full p-3">
            <h4 className="text-sm font-semibold">Total Cases</h4>
            <p className="mt-1 text-2xl font-bold tabular-nums">{filteredPatients.length}</p>
            <div className="mt-2 space-y-0.5">
              {caseStatuses.map((statusConfig) => (
                <p key={statusConfig.name} className="flex items-center gap-2 text-xs">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full border border-[var(--line-soft)]"
                    style={{ backgroundColor: statusConfig.color }}
                  />
                  <span className="min-w-0 flex-1 truncate">{statusLabel(statusConfig.name).toUpperCase()}</span>
                  <span className="font-semibold tabular-nums">{statusCounts[statusConfig.name] ?? 0}</span>
                </p>
              ))}
            </div>
          </article>

          <article className="panel-card h-full p-3">
            <h4 className="text-sm font-semibold">Cycle Lengths</h4>
            <div className="mt-2 space-y-1.5 text-xs">
              <p className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">Avg. Initial To Discharge</span>
                <span className="font-semibold tabular-nums">{formatMonthsFromDays(timelineAverages.initialToDischarge)}</span>
              </p>
              <p className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">Avg. Discharge To R&B</span>
                <span className="font-semibold tabular-nums">{formatMonthsFromDays(timelineAverages.dischargeToRb)}</span>
              </p>
              <p className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-muted)]">Avg. R&B To Paid</span>
                <span className="font-semibold tabular-nums">{formatMonthsFromDays(timelineAverages.rbToPaid)}</span>
              </p>
            </div>
          </article>

          <article className="panel-card h-full p-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">Billing Snapshot</h4>
              <button
                aria-label={showBilling ? "Hide billing numbers" : "Show billing numbers"}
                className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-xs font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                onClick={() => setShowBilling((prev) => !prev)}
                type="button"
              >
                {showBilling ? "Hide" : "Show"}
              </button>
            </div>
            {/*
              Billing Snapshot stays hidden until the user explicitly asks
              for it. When hidden we render a blurred copy of the numbers
              so the layout doesn't jump, plus a "click to reveal" button
              on top. This is for office-walk-by privacy — anyone glancing
              at the screen shouldn't see totals.
            */}
            <div className="relative mt-2">
              <div
                className={`space-y-1.5 text-xs transition-[filter] ${showBilling ? "" : "pointer-events-none select-none blur-md"}`}
                aria-hidden={!showBilling}
              >
                <p className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Billed</span>
                  <span className="font-bold">{formatMoney(billingData.billedTotal)}</span>
                </p>
                <p className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Paid</span>
                  <span className="font-bold">{formatMoney(billingData.paidTotal)}</span>
                </p>
                <p className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">% Paid (Paid Cases)</span>
                  <span className="font-bold tabular-nums">{billingData.paidRate === null ? "N/A" : `${billingData.paidRate.toFixed(1)}%`}</span>
                </p>
                {billingData.paidMissingAmount > 0 && (
                  <p className="text-[11px] text-[var(--text-muted)]" title="These Paid cases have no paid amount, so they are left out of the percent.">
                    {paidCaseMissingLabel(billingData.paidMissingAmount)}
                  </p>
                )}
                <p className="text-xs text-[var(--text-muted)]">
                  Paid cases only. A Paid case with no paid amount is left out.
                </p>
                <div className="my-2 border-t border-[var(--line-soft)]" />
                <p className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Avg/Billed</span>
                  <span className="font-bold">{formatMoney(billingData.avgBilled)}</span>
                </p>
                <p className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)]">Avg/Paid</span>
                  <span className="font-bold">{formatMoney(billingData.avgPaid)}</span>
                </p>
              </div>
              {!showBilling && (
                <button
                  className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-lg bg-white/60 text-sm font-semibold text-[var(--text-primary)] hover:bg-white/80"
                  onClick={() => setShowBilling(true)}
                  type="button"
                >
                  <span>Click to reveal</span>
                  <span className="text-xs font-normal text-[var(--text-muted)]">Hidden for privacy</span>
                </button>
              )}
            </div>
          </article>

          <article className="panel-card h-full p-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">Cash Snapshot</h4>
              <button
                aria-label={showCash ? "Hide cash numbers" : "Show cash numbers"}
                className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-xs font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                onClick={() => setShowCash((prev) => !prev)}
                type="button"
              >
                {showCash ? "Hide" : "Show"}
              </button>
            </div>
            <div className="relative mt-2">
              <div
                className={`space-y-1.5 text-xs transition-[filter] ${showCash ? "" : "pointer-events-none select-none blur-md"}`}
                aria-hidden={!showCash}
              >
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Cash Patients</span>
                  <span className="font-bold tabular-nums">{cashStats.cashPatients}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Active Packages</span>
                  <span className="font-bold tabular-nums">{cashStats.activePackages} / {cashStats.packagesSold}</span>
                </p>
                <div className="my-2 border-t border-[var(--line-soft)]" />
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Package Value</span>
                  <span className="font-bold tabular-nums">{formatMoney(cashStats.packageValue)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Collected</span>
                  <span className="font-bold tabular-nums text-emerald-700">{formatMoney(cashStats.packagePaid)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Outstanding</span>
                  <span className="font-bold tabular-nums text-[#c93b1d]">{formatMoney(cashStats.packageOutstanding)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Cash Payments</span>
                  <span className="font-bold tabular-nums text-emerald-700">{formatMoney(cashStats.cashCollected)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Total Collected</span>
                  <span className="font-bold tabular-nums text-emerald-700">{formatMoney(cashStats.totalCollected)}</span>
                </p>
                {/* Outstanding balances per patient — folded in here since an
                    outstanding balance is a cash/package concept. */}
                <div className="my-2 border-t border-[var(--line-soft)]" />
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  Outstanding by patient
                </p>
                {cashStats.outstandingList.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">No outstanding balances.</p>
                ) : (
                  <ul className="max-h-32 space-y-1 overflow-y-auto">
                    {cashStats.outstandingList.map((row) => (
                      <li
                        key={row.pid}
                        className="flex justify-between gap-2 border-b border-[var(--line-soft)] py-1 text-xs"
                      >
                        <Link
                          className="truncate font-medium text-[var(--brand-primary)] hover:underline"
                          href={`/patients/${row.pid}`}
                        >
                          {row.name}
                        </Link>
                        <span className="font-semibold tabular-nums text-[#c93b1d]">{formatMoney(row.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {!showCash && (
                <button
                  className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-lg bg-white/60 text-sm font-semibold text-[var(--text-primary)] hover:bg-white/80"
                  onClick={() => setShowCash(true)}
                  type="button"
                >
                  Click to reveal
                </button>
              )}
            </div>
          </article>
          </div>
          <article className="panel-card flex h-auto min-h-0 flex-col overflow-hidden p-3 xl:h-full">
            <h4 className="text-sm font-semibold">Cases By Month</h4>
            <div className="mt-2 max-h-80 min-h-0 flex-1 space-y-0.5 overflow-y-auto text-sm xl:max-h-none">
              {monthCounts.map((entry) => (
                <div key={entry.month} className="flex items-center justify-between">
                  <span>{entry.month}</span>
                  <span className="font-semibold tabular-nums">{entry.count}</span>
                </div>
              ))}
              <div className="my-2 border-t border-[var(--line-soft)]" />
              <div className="flex items-center justify-between">
                <span className="font-semibold">Average / Month</span>
                <span className="font-bold tabular-nums">{formatAverageCaseCount(averageCasesPerMonth)}</span>
              </div>
            </div>
          </article>

          <article className="panel-card flex h-auto min-h-0 flex-col overflow-hidden p-3 xl:h-full">
            <h4 className="text-sm font-semibold">Imaging Referrals</h4>
            <div className="mt-2 max-h-80 min-h-0 flex-1 overflow-y-auto text-xs xl:max-h-none">
              <div className="sticky top-0 grid grid-cols-[minmax(0,1fr)_2.75rem_2.6rem_2.4rem_2.5rem] gap-x-1 bg-white py-1 font-semibold text-[var(--text-muted)]">
                <span>Facility</span>
                <span className="text-right">Cases</span>
                <span className="text-right">Xrays</span>
                <span className="text-right">MRIs</span>
                <span className="text-right">Total</span>
              </div>
              {imagingFacilityStats.map((row) => (
                <button
                  key={row.facility}
                  className="grid w-full grid-cols-[minmax(0,1fr)_2.75rem_2.6rem_2.4rem_2.5rem] gap-x-1 border-t border-[var(--line-soft)] py-1 text-left hover:bg-[color-mix(in_srgb,var(--brand-primary)_4%,transparent)]"
                  onClick={() =>
                    setReferralDrill({
                      kind: "imaging",
                      title: row.facility,
                      subtitle: `${row.cases} case${row.cases === 1 ? "" : "s"} · ${row.xray} X-Ray · ${row.mri} MRI/CT`,
                      patients: row.patients,
                    })
                  }
                  type="button"
                >
                  <span className="truncate font-semibold">{row.facility}</span>
                  <span className="text-right tabular-nums">{row.cases}</span>
                  <span className="text-right tabular-nums">{row.xray}</span>
                  <span className="text-right tabular-nums">{row.mri}</span>
                  <span className="text-right tabular-nums">{row.total}</span>
                </button>
              ))}
              {imagingFacilityStats.length === 0 && (
                <p className="border-t border-[var(--line-soft)] py-3 text-[var(--text-muted)]">No imaging rows for selected filters.</p>
              )}
            </div>
          </article>

          <article className="panel-card flex h-auto min-h-0 flex-col overflow-hidden p-3 xl:h-full">
            <h4 className="text-sm font-semibold">Specialist Referrals</h4>
            <div className="mt-2 max-h-80 min-h-0 flex-1 overflow-y-auto text-xs xl:max-h-none">
              <div className="sticky top-0 grid grid-cols-[minmax(0,1fr)_3rem] gap-x-2 bg-white py-1 font-semibold text-[var(--text-muted)]">
                <span>Specialist</span>
                <span className="text-right">Cases</span>
              </div>
              {specialistReferralStats.map((row) => (
                <button
                  key={row.specialist}
                  className="grid w-full grid-cols-[minmax(0,1fr)_3rem] gap-x-2 border-t border-[var(--line-soft)] py-1 text-left hover:bg-[color-mix(in_srgb,var(--brand-primary)_4%,transparent)]"
                  onClick={() =>
                    setReferralDrill({
                      kind: "specialist",
                      title: row.specialist,
                      subtitle: `${row.cases} case${row.cases === 1 ? "" : "s"}`,
                      patients: row.patients,
                    })
                  }
                  type="button"
                >
                  <span className="truncate font-semibold">{row.specialist}</span>
                  <span className="text-right tabular-nums">{row.cases}</span>
                </button>
              ))}
              {specialistReferralStats.length === 0 && (
                <p className="border-t border-[var(--line-soft)] py-3 text-[var(--text-muted)]">No specialist rows for selected filters.</p>
              )}
            </div>
          </article>
        </section>

        <section>
          <article className="panel-card overflow-hidden">
          <div className={attorneyPerformance.open ? "border-b border-[var(--line-soft)] p-4" : "p-4"}>
            <h4 className="text-lg font-semibold">
              <button
                aria-expanded={attorneyPerformance.open}
                className="flex w-full items-center gap-2 text-left"
                onClick={attorneyPerformance.toggle}
                type="button"
              >
                <CollapseChevron open={attorneyPerformance.open} />
                <span>Attorney Performance</span>
              </button>
            </h4>
          </div>
          {attorneyPerformance.open && (
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr className="bg-[var(--bg-soft)] text-left text-sm">
                  {attorneyStatColumns.map((colId) => {
                    const sortIndex = attorneySortLevels.findIndex((l) => l.column === colId);
                    const sortLevel = sortIndex >= 0 ? attorneySortLevels[sortIndex] : null;
                    return (
                      <th key={colId} className="select-none px-4 py-3">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 font-semibold hover:text-[var(--brand-primary)]"
                          onClick={() => handleAttorneyColumnClick(colId)}
                          title="Click to sort by this column"
                        >
                          {attorneyStatLabels[colId]}
                          <span className="text-[10px] text-[var(--text-muted)]">
                            {sortLevel ? (sortLevel.asc ? "▲" : "▼") : "↕"}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedAttorneyStats.map((row) => (
                  <tr key={row.attorney} className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-3 font-semibold">{row.attorney}</td>
                    <td className="px-4 py-3">{row.received}</td>
                    <td className="px-4 py-3">{row.active}</td>
                    <td className="px-4 py-3">{row.discharged}</td>
                    <td className="px-4 py-3">{row.readyToSubmit}</td>
                    <td className="px-4 py-3">{row.submitted}</td>
                    <td className="px-4 py-3">{row.dropped}</td>
                    <td className="px-4 py-3">{row.paid}</td>
                    <td className="px-4 py-3">{formatMonthsFromDays(row.avgTimeToRb)}</td>
                    <td className="px-4 py-3">{formatMonthsFromDays(row.avgTimeToPaid)}</td>
                    <td className="px-4 py-3">
                      <div className="tabular-nums">{row.percentPaid === null ? "N/A" : `${row.percentPaid.toFixed(2)}%`}</div>
                      {row.paidMissingAmount > 0 && (
                        <div className="text-[11px] text-[var(--text-muted)]" title="These Paid cases have no paid amount, so they are left out of the percent.">
                          {paidCaseMissingLabel(row.paidMissingAmount)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {sortedAttorneyStats.length === 0 && (
                  <tr className="border-t border-[var(--line-soft)]">
                    <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={11}>
                      No attorney stats for selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}
          </article>
        </section>
      </div>
    </div>
      </DashboardSection>
      )}

      {visibleSections > 0 && (
        <PatientDemographicsSection
          patients={locationPatients}
          statuses={statusFilterOptions}
        />
      )}

      {referralDrill && (
        <div
          className="modal-overlay fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/45 px-4 py-8"
          onClick={() => setReferralDrill(null)}
        >
          <ScrollLock />
          {/* Stop the backdrop's close handler from firing on clicks inside. */}
          <div
            className="panel-card mx-auto w-full max-w-3xl p-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-xl font-semibold">{referralDrill.title}</h3>
                <p className="text-sm text-[var(--text-muted)]">{referralDrill.subtitle}</p>
              </div>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setReferralDrill(null)}
                type="button"
              >
                Close
              </button>
            </div>

            <div className="mt-3 max-h-[60vh] overflow-auto rounded-xl border border-[var(--line-soft)]">
              <table className="min-w-full border-collapse text-sm">
                <thead className="sticky top-0 bg-[var(--bg-soft)] text-left">
                  <tr>
                    {(["name", "attorney", "dol", "sent"] as const).map((k) => (
                      <th className={`whitespace-nowrap px-3 py-2 ${k === "attorney" ? "min-w-[9rem]" : ""}`} key={k}>
                        <button
                          className={`inline-flex items-center gap-1 hover:text-[var(--brand-primary)] ${drillSort.key === k ? "text-[var(--brand-primary)]" : ""}`}
                          onClick={() => changeDrillSort(k)}
                          title={`Sort by ${{ name: "patient name", attorney: "attorney", dol: "date of loss", sent: "sent date" }[k]}`}
                          type="button"
                        >
                          {{ name: "Patient", attorney: "Attorney", dol: "Date of Loss", sent: "Sent" }[k]}
                          <span aria-hidden className={`text-[10px] ${drillSort.key === k ? "" : "opacity-30"}`}>
                            {drillSort.key === k && drillSort.dir === "desc" ? "▼" : "▲"}
                          </span>
                        </button>
                      </th>
                    ))}
                    {referralDrill.kind === "imaging" && (
                      <>
                        <th className="px-3 py-2">XR</th>
                        <th className="px-3 py-2">MR</th>
                      </>
                    )}
                    <th className="whitespace-nowrap px-3 py-2">Case Status</th>
                    <th className="w-10 px-3 py-2 text-center" title="Tick off patients as you work the list">
                      ✓
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortDrillPatients(referralDrill.patients, drillSort).map((row) => {
                    const checkKey = `${referralDrill.title.toLowerCase()}::${row.id}`;
                    const ticked = referralChecked.has(checkKey);
                    return (
                      <tr
                        className="border-t border-[var(--line-soft)]"
                        key={row.id}
                        style={
                          ticked
                            ? {
                                backgroundColor: "var(--row-tint-complete)",
                                boxShadow: "inset 4px 0 0 var(--row-edge-complete)",
                              }
                            : undefined
                        }
                      >
                        <td className="whitespace-nowrap px-3 py-2 font-semibold">
                          <Link className="hover:underline" href={`/patients/${row.id}`}>
                            {row.name}
                          </Link>
                        </td>
                        <td className="max-w-[14rem] truncate px-3 py-2 text-[var(--text-muted)]" title={row.attorney || undefined}>
                          {row.attorney || "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-[var(--text-muted)]">
                          {row.dateOfLoss || "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-[var(--text-muted)]">
                          {row.sentDate || "—"}
                        </td>
                        {referralDrill.kind === "imaging" && (
                          <>
                            <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                              {row.xray || "—"}
                            </td>
                            <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                              {row.mri || "—"}
                            </td>
                          </>
                        )}
                        <td className="whitespace-nowrap px-3 py-2 text-[var(--text-muted)]">{statusLabel(row.caseStatus)}</td>
                        <td className="px-3 py-2 text-center">
                          <input
                            aria-label={`Mark ${row.name} as done`}
                            checked={ticked}
                            className="h-4 w-4"
                            onChange={() => toggleReferralCheck(checkKey)}
                            type="checkbox"
                          />
                        </td>
                      </tr>
                    );
                  })}
                  {referralDrill.patients.length === 0 && (
                    <tr>
                      <td className="px-3 py-4 text-[var(--text-muted)]" colSpan={8}>
                        No patients on this row for the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-[var(--text-muted)]">
              {referralDrill.patients.length} patient
              {referralDrill.patients.length === 1 ? "" : "s"} · follows the filters set above
              {year !== "ALL" ? ` (Year ${year}, by Date of Loss)` : ""}.
              {(() => {
                const all = referralDrill.kind === "specialist" ? specialistAllYears?.get(referralDrill.title.toLowerCase()) ?? 0 : 0;
                const hidden = all - referralDrill.patients.length;
                if (hidden <= 0) return null;
                return (
                  <>
                    {" "}
                    <button
                      className="font-semibold text-[var(--brand-primary)] hover:underline"
                      onClick={() => {
                        setYear("ALL");
                        const row = buildSpecialistStats(patients.filter((p) => !p.deleted && !p.isCashPatient && !isInNewPatientIntake(p, intakeVisitIndex) && (attorney === "ALL" || normalizeAttorneyKey(p.attorney) === normalizeAttorneyKey(attorney)) && (status === "ALL" || p.caseStatus === status))).find((r) => r.specialist.toLowerCase() === referralDrill.title.toLowerCase());
                        if (row) setReferralDrill({ ...referralDrill, subtitle: `${row.cases} case${row.cases === 1 ? "" : "s"}`, patients: row.patients });
                      }}
                      type="button"
                    >
                      +{hidden} from other years — show all
                    </button>
                  </>
                );
              })()}
              {" "}Ticks are yours alone — saved to your account (any computer you sign in on) and nobody else sees them.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
