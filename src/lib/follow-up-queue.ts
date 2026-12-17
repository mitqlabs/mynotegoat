import type {
  MriAppearMode,
  MriCtClearCondition,
  SpecialistAppearWhen,
  SpecialistClearCondition,
  XrayClearCondition,
} from "@/lib/dashboard-workspace-settings";
import type { PatientRecord } from "@/lib/mock-data";
import type { PatientFollowUpOverrideMap } from "@/lib/patient-follow-up-overrides";
import { renderCaseNumber } from "@/lib/case-number";
import { clearedIdSet, followUpClearId } from "@/lib/cleared-tasks";

export type FollowUpCategory =
  | "Initial Visit"
  | "X-Ray"
  | "MRI / CT"
  | "Specialist"
  | "Lien / LOP";

export type FollowUpItem = {
  id: string;
  patientId: string;
  patientName: string;
  caseNumber: string;
  attorney: string;
  caseStatus: string;
  category: FollowUpCategory;
  stage: string;
  anchorDate: string;
  daysFromAnchor: number | null;
  note: string;
  /** Who / where the referral went: the specialist's name (Specialist rows)
   *  or the imaging center (X-Ray, MRI / CT rows). "" when nothing has been
   *  sent yet (Needs Referral) and for Initial Visit / Lien rows. */
  sentTo?: string;
  /** "Clear task" id when it differs from fu:<patientId>|<category>:
   *  per-specialist rows use fu:<patientId>|Specialist|<entry key> so one
   *  specialist can be cleared without hiding the patient's other specialists. */
  clearId?: string;
};

export type FollowUpQueueOptions = {
  includeXray?: boolean;
  includeMriCt?: boolean;
  includeSpecialist?: boolean;
  includeLienLop?: boolean;
  /** "Schedule Initial Visit" — on until the patient has a visit booked.
   *  Only ever produced when patientIdsWithVisit is supplied: without the
   *  appointment list there is no way to tell a patient with no visits
   *  from a caller that didn't pass any, and guessing tells every patient
   *  to book an initial visit. */
  includeInitialVisit?: boolean;
  /** Patient ids that already have an appointment on the books. Omit when
   *  the caller has no appointment data — the row is then skipped. */
  patientIdsWithVisit?: Set<string>;
  /** The date in the patient's Patient Info → Initial Exam box (saved, else
   *  the earliest attended New Patient visit — lib/initial-exam-date). When
   *  given, the Initial Visit row is checked off by THIS date, not by the
   *  appointments: it stays until the patient has an Initial Exam date. */
  effectiveInitialExam?: (patient: PatientRecord) => string;
  xrayAppearAuto?: boolean;
  mriAppearMode?: MriAppearMode;
  mriAppearDays?: number;
  specialistAppearWhen?: SpecialistAppearWhen;
  xrayClearedBy?: XrayClearCondition[];
  mriCtClearedBy?: MriCtClearCondition[];
  specialistClearedBy?: SpecialistClearCondition[];
  lienLopClearStatuses?: string[];
  /** Case statuses that auto-clear the X-Ray category for a patient.
   *  Empty/undefined → falls back to the global closedCaseStatuses
   *  list, preserving the legacy behavior where Case Closed = no
   *  reminders. */
  xrayClearStatuses?: string[];
  mriCtClearStatuses?: string[];
  specialistClearStatuses?: string[];
  followUpOverrides?: PatientFollowUpOverrideMap;
  /** "Clear task" ids (lib/cleared-tasks). Default: this browser's saved set. Cleared rows are left out everywhere. */
  clearedIds?: Set<string>;
  /** Keep cleared rows (for the "Show cleared" list). */
  includeCleared?: boolean;
  maxItems?: number;
  closedCaseStatuses?: string[];
  xrayNoReportWarningDays?: number;
  mriNoReportWarningDays?: number;
  mriNoScheduleWarningDays?: number;
  specialistNoReportWarningDays?: number;
  specialistNoScheduleWarningDays?: number;
};

export function formatUsDateDisplay(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-") {
    return value;
  }

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[2]}/${isoMatch[3]}/${isoMatch[1]}`;
  }

  const usShortMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (usShortMatch) {
    const month = usShortMatch[1].padStart(2, "0");
    const day = usShortMatch[2].padStart(2, "0");
    const year = `20${usShortMatch[3]}`;
    return `${month}/${day}/${year}`;
  }

  const usLongMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usLongMatch) {
    const month = usLongMatch[1].padStart(2, "0");
    const day = usLongMatch[2].padStart(2, "0");
    return `${month}/${day}/${usLongMatch[3]}`;
  }

  return value;
}

export function formatLeadingDateDisplay(value: string) {
  const match = value.match(/^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})(.*)$/);
  if (!match) {
    return value;
  }
  return `${formatUsDateDisplay(match[1])}${match[2]}`;
}

export function hasMatrixValue(value: string | undefined) {
  const normalized = (value ?? "").trim();
  return normalized.length > 0 && normalized !== "-";
}

export function toUsDateCanonical(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return `${isoMatch[2]}/${isoMatch[3]}/${isoMatch[1]}`;
  }
  const usShortMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (usShortMatch) {
    return `${usShortMatch[1].padStart(2, "0")}/${usShortMatch[2].padStart(2, "0")}/20${usShortMatch[3]}`;
  }
  const usLongMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usLongMatch) {
    return `${usLongMatch[1].padStart(2, "0")}/${usLongMatch[2].padStart(2, "0")}/${usLongMatch[3]}`;
  }
  return "";
}

export function extractLeadingDatePart(value: string | undefined) {
  const normalized = (value ?? "").trim();
  const match = normalized.match(/^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/);
  if (!match) {
    return "";
  }
  return toUsDateCanonical(match[1]);
}

export function stripLeadingDatePart(value: string | undefined) {
  const normalized = (value ?? "").trim();
  const match = normalized.match(/^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\s*(.*)$/);
  if (!match) {
    return normalized;
  }
  return match[2].trim();
}

export function toDateStampFromUs(value: string) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    return 0;
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const stamp = new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}

export function getDaysFromToday(usDate: string) {
  const stamp = toDateStampFromUs(usDate);
  if (!stamp) {
    return null;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = today.getTime() - stamp;
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

export function buildCaseNumber(
  dateOfLoss: string,
  fullName: string,
  /** A patient's stamped format/counter (matrix). None = the original format. */
  stamp?: { caseNumberFormat?: string; caseSeq?: string },
) {
  const formattedDate = toUsDateCanonical(dateOfLoss);
  const dateMatch = formattedDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (stamp?.caseNumberFormat) {
    const [last = "", first = ""] = fullName.split(",").map((entry) => entry.trim());
    return renderCaseNumber(stamp.caseNumberFormat, {
      mm: dateMatch?.[1],
      dd: dateMatch?.[2],
      yyyy: dateMatch?.[3],
      lastName: last,
      firstName: first,
      seq: parseInt(stamp.caseSeq ?? "", 10) || undefined,
    });
  }
  if (!dateMatch) {
    return "";
  }
  const [lastName = "", firstName = ""] = fullName.split(",").map((entry) => entry.trim());
  const month = dateMatch[1];
  const day = dateMatch[2];
  const year = dateMatch[3].slice(-2);
  const cleanLast = lastName.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
  const cleanFirst = firstName.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
  return `${month}${day}${year}${cleanLast}${cleanFirst}`;
}

/** The case number for a patient: their stamped format if they have one, else the original. */
export function caseNumberOf(patient: Pick<PatientRecord, "dateOfLoss" | "fullName" | "matrix">) {
  return buildCaseNumber(patient.dateOfLoss, patient.fullName, patient.matrix);
}

function cleanAttorneyLabel(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function buildNormalizedStatusSet(statuses: string[]) {
  return new Set(statuses.map((status) => status.trim().toLowerCase()).filter(Boolean));
}

function matchesLienClearStatus(lienRaw: string, clearStatuses: Set<string>) {
  if (!clearStatuses.size) {
    return false;
  }
  const normalizedLien = lienRaw.trim().toLowerCase();
  if (!normalizedLien) {
    return false;
  }
  for (const status of clearStatuses) {
    if (normalizedLien === status || normalizedLien.includes(status)) {
      return true;
    }
  }
  return false;
}

function isXrayCleared(
  clearedBy: Set<string>,
  overrides: { patientRefused: boolean; completedPriorCare: boolean; notNeeded: boolean } | undefined,
  xrayReviewedHasValue: boolean,
) {
  if (clearedBy.has("patientRefused") && overrides?.patientRefused) return true;
  if (clearedBy.has("completedPriorCare") && overrides?.completedPriorCare) return true;
  if (clearedBy.has("reviewed") && xrayReviewedHasValue) return true;
  if (clearedBy.has("noXray") && overrides?.notNeeded) return true;
  return false;
}

function isMriCtCleared(
  clearedBy: Set<string>,
  overrides: { patientRefused: boolean; completedPriorCare: boolean; notNeeded: boolean } | undefined,
  mriReviewedHasValue: boolean,
) {
  if (clearedBy.has("patientRefused") && overrides?.patientRefused) return true;
  if (clearedBy.has("completedPriorCare") && overrides?.completedPriorCare) return true;
  if (clearedBy.has("reviewed") && mriReviewedHasValue) return true;
  if (clearedBy.has("noMri") && overrides?.notNeeded) return true;
  return false;
}

function isSpecialistCleared(
  clearedBy: Set<string>,
  overrides: { patientRefused: boolean; completedPriorCare: boolean; notNeeded: boolean } | undefined,
  specialistReportHasValue: boolean,
) {
  if (clearedBy.has("patientRefused") && overrides?.patientRefused) return true;
  if (clearedBy.has("completedPriorCare") && overrides?.completedPriorCare) return true;
  if (clearedBy.has("report") && specialistReportHasValue) return true;
  if (clearedBy.has("noPm") && overrides?.notNeeded) return true;
  return false;
}

/**
 * "Specialist / Location" names for a Case Flow row: unique non-empty
 * names from the open referral entries, joined by ", ". Refused and
 * prior/outside entries are already left out of "entries".
 */
function entryText(entry: unknown, key: string): string {
  const v = (entry as Record<string, unknown> | null)?.[key];
  return typeof v === "string" ? v : "";
}

/** One specialist referral's report is in (same "Received" idea as the
 *  matrix specialistReport, which is the latest reportReceivedDate). */
function specialistEntryHasReport(entry: unknown): boolean {
  return (
    hasMatrixValue(entryText(entry, "reportReceivedDate")) ||
    hasMatrixValue(entryText(entry, "reportReviewedDate"))
  );
}

/** Stable key for one specialist entry (its id, else its position). */
function specialistEntryKey(entry: unknown, index: number): string {
  const id = entryText(entry, "id").trim();
  return id || String(index);
}

/** "Clear task" id for a per-specialist Case Flow row. */
export function specialistRowClearId(patientId: string, entryKey: string): string {
  return "fu:" + patientId + "|Specialist|" + entryKey;
}

function referralSentTo(entries: unknown[], field: "center" | "specialist"): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const entry of entries) {
    const raw = (entry as Record<string, unknown> | null)?.[field];
    const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
    if (!name || name === "-" || name === "\u2014") continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names.join(", ");
}

export function buildFollowUpItems(
  patientRows: PatientRecord[],
  options: FollowUpQueueOptions = {},
) {
  const includeXray = options.includeXray ?? true;
  const includeMriCt = options.includeMriCt ?? true;
  const includeSpecialist = options.includeSpecialist ?? true;
  const includeLienLop = options.includeLienLop ?? true;
  const patientIdsWithVisit = options.patientIdsWithVisit;
  const effectiveInitialExam = options.effectiveInitialExam;
  const includeInitialVisit =
    (options.includeInitialVisit ?? true) && Boolean(patientIdsWithVisit || effectiveInitialExam);

  const xrayAppearAuto = options.xrayAppearAuto ?? true;
  const mriAppearMode: MriAppearMode = options.mriAppearMode ?? "auto";
  const mriAppearDays = options.mriAppearDays ?? 21;
  const specialistAppearWhen = options.specialistAppearWhen ?? "auto";

  // mriNoScheduleDays + specialistNoScheduleDays still drive a grace
  // window before the "Appt Not Scheduled" row pops up — keeps the row
  // from firing the second a referral leaves the office.
  //
  // The other warning settings (xrayNoReportWarningDays,
  // mriNoReportWarningDays, specialistNoReportWarningDays) are
  // intentionally NOT read here anymore: the case-flow stages are now
  // a strict 2- or 3-step progression (X-Ray: Needs Referral → Waiting
  // for Report; MRI/Specialist: Needs Referral → Appt Not Scheduled →
  // Report Not Received). The Age column on the Case Flow row tells
  // the user how long they've been waiting; we don't need a duplicate
  // "(N days since sent)" suffix-row on top of it. Settings are left
  // in dashboard-workspace-settings so persisted prefs still load.
  const mriNoScheduleDays = options.mriNoScheduleWarningDays ?? 3;
  const specialistNoScheduleDays = options.specialistNoScheduleWarningDays ?? 3;

  const xrayClearedBySet = new Set<string>(options.xrayClearedBy ?? ["patientRefused", "completedPriorCare", "reviewed", "noXray"]);
  const mriCtClearedBySet = new Set<string>(options.mriCtClearedBy ?? ["patientRefused", "completedPriorCare", "reviewed", "noMri"]);
  const specialistClearedBySet = new Set<string>(options.specialistClearedBy ?? ["patientRefused", "completedPriorCare", "report", "noPm"]);

  const lienLopClearStatuses = buildNormalizedStatusSet(options.lienLopClearStatuses ?? []);
  const followUpOverrides = options.followUpOverrides ?? {};
  const maxItems =
    typeof options.maxItems === "number" && Number.isFinite(options.maxItems)
      ? Math.max(1, Math.round(options.maxItems))
      : null;
  const closedStatuses = new Set(
    (options.closedCaseStatuses ?? []).map((statusName) => statusName.trim().toLowerCase()).filter(Boolean),
  );

  // Per-category clear-statuses sets. If the per-category list is empty,
  // fall back to the global "Case Closed" statuses so existing behavior
  // (Case Closed = no reminders for any category) is preserved for users
  // who haven't configured granular per-category control yet.
  const buildClearSet = (perCategory: string[] | undefined): Set<string> => {
    const list = perCategory && perCategory.length > 0 ? perCategory : Array.from(closedStatuses);
    return new Set(
      list
        .map((statusName) => statusName.trim().toLowerCase())
        .filter(Boolean),
    );
  };
  const xrayClearStatuses = buildClearSet(options.xrayClearStatuses);
  const mriCtClearStatuses = buildClearSet(options.mriCtClearStatuses);
  const specialistClearStatuses = buildClearSet(options.specialistClearStatuses);

  const rows: FollowUpItem[] = [];

  patientRows.forEach((patient) => {
    // Cash patients never have a lien/submission lifecycle — no attorney,
    // no R&B, no imaging follow-up queue. They're billed at the desk via
    // Cash Payments and should not generate Case Flow items.
    if (patient.isCashPatient) return;

    const patientStatusKey = patient.caseStatus.trim().toLowerCase();
    // Per-category status check — replaces the previous global early-return
    // on closedCaseStatuses. Each category checks its own clear set so
    // (e.g.) Discharged can clear X-Ray while still letting Lien fire.
    const xrayClearedByStatus = xrayClearStatuses.has(patientStatusKey);
    const mriCtClearedByStatus = mriCtClearStatuses.has(patientStatusKey);
    const specialistClearedByStatus = specialistClearStatuses.has(patientStatusKey);
    const lienClearedByStatus = closedStatuses.has(patientStatusKey);
    // (lienLopClearStatuses already gates Lien below — closedStatuses
    //  fallback for Lien preserves the historic "Case Closed hides Lien
    //  too" behavior. Users who want Lien to keep firing on a closed
    //  status simply don't mark that status as Case Closed.)

    const matrix = patient.matrix ?? {};
    const caseNumber = caseNumberOf(patient);

    // Stale-matrix heal: if the user has no X-Ray (or MRI) entries
    // in the patient file, the matrix still carries the last-sent
    // dates from a deleted entry, a legacy import, or a cloud sync
    // that lost the referrals array. Treat the matrix as empty in
    // that case so Case Flow doesn't report "Sent, waiting for done
    // date" on a patient whose imaging list is visibly empty.
    //
    // We treat empty array AND undefined the same way: if the patient
    // page shows zero entries but the matrix says "sent on date X",
    // the matrix is the stale one and the page is the truth. Earlier
    // versions of this guard kept undefined trusting the matrix for
    // legacy back-compat — but that left the case flow contradicting
    // the patient page, which is more confusing than missing the
    // legacy stage.
    // Per-referral "patientRefused" flag — set in the Edit Imaging /
    // Edit Specialist modals when a patient was sent but never went.
    // The case flow needs to treat refused referrals as closed so it
    // stops asking the user to chase a Done date that's never coming.
    const isRefused = (entry: unknown) =>
      Boolean((entry as { patientRefused?: boolean })?.patientRefused);
    // Prior / outside studies (isPrior) hold findings only; they are not
    // our referrals, so Case Flow ignores them entirely (X-ray and MRI).
    const isPriorStudy = (entry: unknown) =>
      Boolean((entry as { isPrior?: boolean })?.isPrior);
    const xrayAllEntries = Array.isArray(patient.xrayReferrals)
      ? patient.xrayReferrals.filter((entry) => !isPriorStudy(entry))
      : [];
    const mriAllEntries = Array.isArray(patient.mriReferrals)
      ? patient.mriReferrals.filter((entry) => !isPriorStudy(entry))
      : [];
    const xrayOpenEntries = xrayAllEntries.filter((entry) => !isRefused(entry));
    const mriOpenEntries = mriAllEntries.filter((entry) => !isRefused(entry));
    const xrayHasEntries = xrayOpenEntries.length > 0;
    const mriHasEntries = mriOpenEntries.length > 0;
    const xrayAllRefused = xrayAllEntries.length > 0 && xrayOpenEntries.length === 0;
    const mriAllRefused = mriAllEntries.length > 0 && mriOpenEntries.length === 0;
    const xrayMatrixStale = !xrayHasEntries;
    const mriMatrixStale = !mriHasEntries;

    const xraySentRaw = xrayMatrixStale ? "" : (matrix.xraySent ?? "");
    const xrayDoneRaw = xrayMatrixStale ? "" : (matrix.xrayDone ?? "");
    const xrayReceivedRaw = xrayMatrixStale ? "" : (matrix.xrayReceived ?? "");
    const xrayReviewedRaw = xrayMatrixStale ? "" : (matrix.xrayReviewed ?? "");

    const mriSentRaw = mriMatrixStale ? "" : (matrix.mriSent ?? "");
    const mriScheduledRaw = mriMatrixStale ? "" : (matrix.mriScheduled ?? "");
    const mriDoneRaw = mriMatrixStale ? "" : (matrix.mriDone ?? "");
    const mriReceivedRaw = mriMatrixStale ? "" : (matrix.mriReceived ?? "");
    const mriReviewedRaw = mriMatrixStale ? "" : (matrix.mriReviewed ?? "");

    const specialistSentRaw = matrix.specialistSent ?? "";
    const specialistScheduledRaw = matrix.specialistScheduled ?? "";
    const specialistReportRaw = matrix.specialistReport ?? "";
    const lienRaw = matrix.lien ?? "";
    const initialExamRaw = matrix.initialExam ?? "";

    const patientOverrides = followUpOverrides[patient.id];

    // --- Initial Visit ---
    // With effectiveInitialExam: checked off once Patient Info has an
    // Initial Exam date (saved, or the earliest attended New Patient visit).
    // A booked-but-not-yet-attended visit keeps the row, as "Initial Exam
    // Pending". Without it (legacy callers): clears the moment any visit is
    // booked (a canceled one doesn't count as booked).
    const hasBookedVisit = Boolean(patientIdsWithVisit?.has(patient.id));
    const initialVisitDone = effectiveInitialExam
      ? Boolean(effectiveInitialExam(patient).trim())
      : hasBookedVisit;
    if (includeInitialVisit && !lienClearedByStatus && !initialVisitDone) {
      const anchorDate = toUsDateCanonical(patient.dateOfLoss);
      rows.push({
        id: `${patient.id}-initial-visit`,
        patientId: patient.id,
        patientName: patient.fullName,
        caseNumber,
        attorney: cleanAttorneyLabel(patient.attorney),
        caseStatus: patient.caseStatus,
        category: "Initial Visit",
        stage: effectiveInitialExam && hasBookedVisit ? "Initial Exam Pending" : "Schedule Initial Visit",
        anchorDate,
        daysFromAnchor: getDaysFromToday(anchorDate),
        note: "",
        sentTo: "",
      });
    }

    // --- X-Ray ---
    if (includeXray && !xrayClearedByStatus) {
      const xrayCleared =
        isXrayCleared(xrayClearedBySet, patientOverrides?.xray, hasMatrixValue(xrayReviewedRaw)) ||
        // Every referral on file is patient-refused — nothing to chase.
        xrayAllRefused;

      if (!xrayCleared) {
        const hasSent = hasMatrixValue(xraySentRaw);
        const hasReceived = hasMatrixValue(xrayReceivedRaw);

        // Two-stage X-Ray flow, mutually exclusive. The intermediate
        // "Done, waiting for report" / "Report received, waiting for
        // review" rows are gone — once the report is received, the row
        // disappears entirely (review is tracked elsewhere, not here).
        // The duplicate "no report received (X days)" warning row is
        // also gone; if the user wants a chase reminder, leave the row
        // visible — its age in the Age column tells the same story.
        if (xrayAppearAuto && !hasSent) {
          // Stage 1: Needs Referral.
          const anchorDate = toUsDateCanonical(patient.dateOfLoss);
          rows.push({
            id: `${patient.id}-xray-needs-sent`,
            patientId: patient.id,
            patientName: patient.fullName,
            caseNumber,
            attorney: cleanAttorneyLabel(patient.attorney),
            caseStatus: patient.caseStatus,
            category: "X-Ray",
            stage: "Needs Referral",
            anchorDate,
            daysFromAnchor: getDaysFromToday(anchorDate),
            note: "",
            sentTo: "",
          });
        } else if (hasSent && !hasReceived) {
          // Stage 2: Waiting for Report.
          const sentDate = extractLeadingDatePart(xraySentRaw);
          rows.push({
            id: `${patient.id}-xray-report-received`,
            patientId: patient.id,
            patientName: patient.fullName,
            caseNumber,
            attorney: cleanAttorneyLabel(patient.attorney),
            caseStatus: patient.caseStatus,
            category: "X-Ray",
            stage: "Waiting for Report",
            anchorDate: sentDate,
            daysFromAnchor: getDaysFromToday(sentDate),
            note: stripLeadingDatePart(xraySentRaw),
            sentTo: referralSentTo(xrayOpenEntries, "center"),
          });
        }
      }
    }

    // --- MRI / CT ---
    if (includeMriCt && !mriCtClearedByStatus) {
      const mriCleared =
        isMriCtCleared(mriCtClearedBySet, patientOverrides?.mriCt, hasMatrixValue(mriReviewedRaw)) ||
        // Every MRI/CT referral on file is patient-refused — leave it alone.
        mriAllRefused;

      if (!mriCleared) {
        const hasSent = hasMatrixValue(mriSentRaw);
        const hasScheduled = hasMatrixValue(mriScheduledRaw);
        const hasReceived = hasMatrixValue(mriReceivedRaw);

        // Stage-1 appear rule. "auto" surfaces the row immediately on
        // case creation; "days_from_initial" waits N days from the
        // initial exam so chiros who only refer for MRI after a course
        // of conservative care don't get pinged on day one.
        let shouldAppear = hasSent;
        if (!hasSent) {
          if (mriAppearMode === "auto") {
            shouldAppear = true;
          } else if (mriAppearMode === "days_from_initial") {
            const initialDate = extractLeadingDatePart(initialExamRaw);
            if (initialDate) {
              const daysSinceInitial = getDaysFromToday(initialDate);
              if (daysSinceInitial !== null && daysSinceInitial >= mriAppearDays) {
                shouldAppear = true;
              }
            }
          }
        }

        // Three-stage MRI flow, mutually exclusive. The old
        // "Done waiting for received" / "Report received waiting for
        // review" stages and the duplicated "no report received (X
        // days)" / "appt not scheduled (X days)" warning rows are gone;
        // a single patient can only sit at one stage now, gated by the
        // next required date being filled.
        if (shouldAppear && !hasSent) {
          // Stage 1: Needs Referral.
          const anchorDate = extractLeadingDatePart(initialExamRaw) || toUsDateCanonical(patient.dateOfLoss);
          rows.push({
            id: `${patient.id}-mri-needs-sent`,
            patientId: patient.id,
            patientName: patient.fullName,
            caseNumber,
            attorney: cleanAttorneyLabel(patient.attorney),
            caseStatus: patient.caseStatus,
            category: "MRI / CT",
            stage: "Needs Referral",
            anchorDate,
            daysFromAnchor: getDaysFromToday(anchorDate),
            note: "",
            sentTo: "",
          });
        } else if (hasSent && !hasScheduled && !hasReceived) {
          // Stage 2: Appt Not Scheduled. Honors the existing
          // mriNoScheduleWarningDays grace (default 3) so the row
          // doesn't pop up the moment the referral leaves the office.
          //
          // The !hasReceived guard handles the real-world flow where
          // the office sometimes never bothers to record the scheduled
          // date — they just go straight from "sent" → "report in
          // hand". Without this guard, Case Flow would keep nagging
          // about a missing schedule date even though the MRI is
          // already done.
          const sentDate = extractLeadingDatePart(mriSentRaw);
          const daysSinceSent = getDaysFromToday(sentDate);
          const passedGrace =
            daysSinceSent === null
              ? true
              : daysSinceSent >= mriNoScheduleDays;
          if (passedGrace) {
            rows.push({
              id: `${patient.id}-mri-no-schedule`,
              patientId: patient.id,
              patientName: patient.fullName,
              caseNumber,
              attorney: cleanAttorneyLabel(patient.attorney),
              caseStatus: patient.caseStatus,
              category: "MRI / CT",
              stage: "Appt Not Scheduled",
              anchorDate: sentDate,
              daysFromAnchor: daysSinceSent,
              note: stripLeadingDatePart(mriSentRaw),
              sentTo: referralSentTo(mriOpenEntries, "center"),
            });
          }
        } else if (hasScheduled && !hasReceived) {
          // Stage 3: Report Not Received. Fires the day AFTER the
          // scheduled MRI date — the report rarely lands the same day
          // as the scan, and showing the row on the visit day itself
          // generates noise for cases that are still on track.
          const scheduledDate = extractLeadingDatePart(mriScheduledRaw);
          const daysSinceScheduled = getDaysFromToday(scheduledDate);
          const visitHasPassed =
            daysSinceScheduled === null ? true : daysSinceScheduled >= 1;
          if (visitHasPassed) {
            rows.push({
              id: `${patient.id}-mri-report-received`,
              patientId: patient.id,
              patientName: patient.fullName,
              caseNumber,
              attorney: cleanAttorneyLabel(patient.attorney),
              caseStatus: patient.caseStatus,
              category: "MRI / CT",
              stage: "Report Not Received",
              anchorDate: scheduledDate,
              daysFromAnchor: daysSinceScheduled,
              note: "",
              sentTo: referralSentTo(mriOpenEntries, "center"),
            });
          }
        }
      }
    }

    // --- Specialist ---
    if (includeSpecialist && !specialistClearedByStatus) {
      const specialistAllEntries = Array.isArray(patient.specialistReferrals)
        ? patient.specialistReferrals
        : [];
      const specialistOpenEntries = specialistAllEntries.filter((entry) => !isRefused(entry));
      const specialistAllRefused =
        specialistAllEntries.length > 0 && specialistOpenEntries.length === 0;
      // Patient-level clears that always apply (overrides + all refused).
      const specPatientCleared =
        isSpecialistCleared(
          specialistClearedBySet,
          patientOverrides?.specialist,
          // Report is handled below: with structured referrals it is judged
          // per specialist, so one specialist's report never hides another.
          false,
        ) ||
        // Every specialist referral on file is patient-refused.
        specialistAllRefused;
      const specHasStructured = specialistOpenEntries.length > 0;
      // Legacy (no structured specialist referrals): a received report clears
      // the patient, as before. With structured referrals, each entry is
      // judged on its own report instead.
      const specCleared =
        specPatientCleared ||
        (!specHasStructured && specialistClearedBySet.has("report") && hasMatrixValue(specialistReportRaw));

      if (!specCleared) {
        const hasSent = hasMatrixValue(specialistSentRaw);
        const hasScheduled = hasMatrixValue(specialistScheduledRaw);
        const hasMriDone = hasMatrixValue(mriDoneRaw);

        // "Appear gate" — when should the Needs Referral row become
        // eligible to fire? Setting-driven so practices that don't
        // gate on MRI can still ask for the row earlier in the flow.
        let appearGateMet = false;
        if (specialistAppearWhen === "auto") {
          appearGateMet = true;
        } else if (specialistAppearWhen === "mri_sent" && hasMatrixValue(mriSentRaw)) {
          appearGateMet = true;
        } else if (specialistAppearWhen === "mri_completed" && hasMriDone) {
          appearGateMet = true;
        } else if (specialistAppearWhen === "mri_reviewed" && hasMatrixValue(mriReviewedRaw)) {
          appearGateMet = true;
        }

        // Has any specialist been sent ON OR AFTER the MRI completion
        // date? If yes, the post-MRI referral has already happened and
        // Needs Referral stays quiet. If no, the row fires even when
        // there's an earlier pre-MRI specialist still in flight —
        // user workflow: "I send for therapy after the trauma, then
        // a month later MRI comes back and that's when I send for
        // Pain Management." The earlier therapy referral keeps
        // tracking through Stage 2 / 3 independently.
        let postMriSpecialistSent = false;
        const mriDoneStamp = hasMriDone
          ? toDateStampFromUs(extractLeadingDatePart(mriDoneRaw))
          : 0;
        if (mriDoneStamp > 0) {
          const matrixStamp = toDateStampFromUs(extractLeadingDatePart(specialistSentRaw));
          if (matrixStamp >= mriDoneStamp) {
            postMriSpecialistSent = true;
          }
          if (!postMriSpecialistSent) {
            for (const entry of specialistOpenEntries) {
              const sentRaw =
                typeof (entry as { sentDate?: unknown }).sentDate === "string"
                  ? (entry as { sentDate: string }).sentDate
                  : "";
              const stamp = toDateStampFromUs(extractLeadingDatePart(sentRaw));
              if (stamp > 0 && stamp >= mriDoneStamp) {
                postMriSpecialistSent = true;
                break;
              }
            }
          }
        }

        // Stage 1 decision:
        //  - Before MRI is done: legacy behavior — fire only if no
        //    specialist has been sent yet. (For "auto" / "mri_sent" /
        //    "mri_reviewed" gates that don't require mriDone.)
        //  - After MRI is done: fire if no specialist has been sent
        //    post-MRI, even if there's an earlier specialist in flight.
        const stage1NeedsReferral = (() => {
          if (!appearGateMet) return false;
          if (hasMriDone) return !postMriSpecialistSent;
          return !hasSent;
        })();

        // Stage 1 + (Stage 2 OR Stage 3) can fire together when an
        // earlier pre-MRI specialist is still being tracked AND a new
        // post-MRI specialist hasn't been sent yet. Two rows = two
        // distinct specialist activities; that's intentional and
        // matches the user's mental model ("I have a hand specialist
        // mid-flight AND I still need to send for Pain Management").
        if (stage1NeedsReferral) {
          // Anchor prefers MRI Completed (the trigger that revealed
          // the need), falling back to MRI Sent, then DOL.
          const anchorDate =
            extractLeadingDatePart(mriDoneRaw) ||
            extractLeadingDatePart(mriSentRaw) ||
            toUsDateCanonical(patient.dateOfLoss);
          rows.push({
            id: `${patient.id}-specialist-needs-sent`,
            patientId: patient.id,
            patientName: patient.fullName,
            caseNumber,
            attorney: cleanAttorneyLabel(patient.attorney),
            caseStatus: patient.caseStatus,
            category: "Specialist",
            stage: "Needs Referral",
            anchorDate,
            daysFromAnchor: getDaysFromToday(anchorDate),
            note: "",
            sentTo: "",
          });
        }

        if (specHasStructured) {
          // Structured referrals: each open specialist gets its own row, with
          // its own dates and name, so e.g. Neurology (sent, not scheduled)
          // and Pain Management (scheduled, waiting for report) both show.
          specialistOpenEntries.forEach((entry, index) => {
            if (specialistEntryHasReport(entry)) return;
            const entryKey = specialistEntryKey(entry, index);
            const entrySentRaw = entryText(entry, "sentDate");
            const entryScheduledRaw = entryText(entry, "scheduledDate");
            const clearId = specialistRowClearId(patient.id, entryKey);
            const sentTo = referralSentTo([entry], "specialist");
            if (!hasMatrixValue(entryScheduledRaw)) {
              // Stage 2: Appt Not Scheduled (after the grace window).
              // No sent date on the entry: fall back to the patient's latest sent date.
              const sentDate = extractLeadingDatePart(entrySentRaw) || extractLeadingDatePart(specialistSentRaw);
              const daysSinceSent = getDaysFromToday(sentDate);
              const passedGrace =
                daysSinceSent === null ? true : daysSinceSent >= specialistNoScheduleDays;
              if (passedGrace) {
                rows.push({
                  id: patient.id + "-specialist-" + entryKey + "-scheduled",
                  patientId: patient.id,
                  patientName: patient.fullName,
                  caseNumber,
                  attorney: cleanAttorneyLabel(patient.attorney),
                  caseStatus: patient.caseStatus,
                  category: "Specialist",
                  stage: "Appt Not Scheduled",
                  anchorDate: sentDate,
                  daysFromAnchor: daysSinceSent,
                  note: stripLeadingDatePart(entrySentRaw),
                  sentTo,
                  clearId,
                });
              }
            } else {
              // Stage 3: Report Not Received (from the day after the appointment).
              const scheduledDate = extractLeadingDatePart(entryScheduledRaw);
              const daysSinceScheduled = getDaysFromToday(scheduledDate);
              const visitHasPassed =
                daysSinceScheduled === null ? true : daysSinceScheduled >= 1;
              if (visitHasPassed) {
                rows.push({
                  id: patient.id + "-specialist-" + entryKey + "-report",
                  patientId: patient.id,
                  patientName: patient.fullName,
                  caseNumber,
                  attorney: cleanAttorneyLabel(patient.attorney),
                  caseStatus: patient.caseStatus,
                  category: "Specialist",
                  stage: "Report Not Received",
                  anchorDate: scheduledDate,
                  daysFromAnchor: daysSinceScheduled,
                  note: stripLeadingDatePart(entrySentRaw),
                  sentTo,
                  clearId,
                });
              }
            }
          });
        } else if (hasSent && !hasScheduled && !hasMatrixValue(specialistReportRaw)) {
          // Stage 2: Appt Not Scheduled. Honors the existing
          // specialistNoScheduleWarningDays grace (default 3) so the row
          // doesn't pop up the second the referral leaves the office.
          //
          // The !hasMatrixValue(specialistReportRaw) guard mirrors MRI
          // Stage 2: if the report is already in hand, the workflow
          // is effectively done — don't keep nagging about a missing
          // scheduled date that the office never bothered to record.
          const sentDate = extractLeadingDatePart(specialistSentRaw);
          const daysSinceSent = getDaysFromToday(sentDate);
          const passedGrace =
            daysSinceSent === null
              ? true // unparseable sent date → don't suppress
              : daysSinceSent >= specialistNoScheduleDays;
          if (passedGrace) {
            rows.push({
              id: patient.id + "-specialist-scheduled",
              patientId: patient.id,
              patientName: patient.fullName,
              caseNumber,
              attorney: cleanAttorneyLabel(patient.attorney),
              caseStatus: patient.caseStatus,
              category: "Specialist",
              stage: "Appt Not Scheduled",
              anchorDate: sentDate,
              daysFromAnchor: daysSinceSent,
              note: stripLeadingDatePart(specialistSentRaw),
              sentTo: "",
            });
          }
        } else if (hasScheduled && !hasMatrixValue(specialistReportRaw)) {
          // Stage 3: Report Not Received. Fires the day AFTER the
          // scheduled appointment — the report rarely lands the same
          // day as the visit, and showing the row on the visit day
          // itself generates noise for cases that are still on track.
          // Unparseable scheduled date falls back to showing the row.
          const scheduledDate = extractLeadingDatePart(specialistScheduledRaw);
          const daysSinceScheduled = getDaysFromToday(scheduledDate);
          const visitHasPassed =
            daysSinceScheduled === null ? true : daysSinceScheduled >= 1;
          if (visitHasPassed) {
            rows.push({
              id: patient.id + "-specialist-report",
              patientId: patient.id,
              patientName: patient.fullName,
              caseNumber,
              attorney: cleanAttorneyLabel(patient.attorney),
              caseStatus: patient.caseStatus,
              category: "Specialist",
              stage: "Report Not Received",
              anchorDate: scheduledDate,
              daysFromAnchor: daysSinceScheduled,
              note: stripLeadingDatePart(specialistSentRaw),
              sentTo: "",
            });
          }
        }
      }
    }

    // --- Lien / LOP ---
    if (includeLienLop && !lienClearedByStatus) {
      const normalizedLien = lienRaw.trim().toLowerCase();
      const lienHasValue = hasMatrixValue(lienRaw);
      const isSelectedClearStatus = matchesLienClearStatus(lienRaw, lienLopClearStatuses);
      const stage = lienFollowUpStage(lienRaw);
      const isNotSent = stage === "Not sent yet" || !lienHasValue;

      if (!isSelectedClearStatus && stage) {
        const anchorDate =
          extractLeadingDatePart(lienRaw) ||
          extractLeadingDatePart(initialExamRaw) ||
          toUsDateCanonical(patient.dateOfLoss);
        rows.push({
          id: `${patient.id}-lien-follow-up`,
          patientId: patient.id,
          patientName: patient.fullName,
          caseNumber,
          attorney: cleanAttorneyLabel(patient.attorney),
          caseStatus: patient.caseStatus,
          category: "Lien / LOP",
          stage,
          anchorDate,
          daysFromAnchor: getDaysFromToday(anchorDate),
          note: isNotSent ? "" : stripLeadingDatePart(lienRaw),
          sentTo: "",
        });
      }
    }
  });

  const cleared = options.includeCleared ? new Set<string>() : options.clearedIds ?? clearedIdSet();
  // A per-specialist row is hidden by its own clear id, or by the older
  // whole-patient "fu:<patientId>|Specialist" clear (clears made before).
  const kept = cleared.size
    ? rows.filter(
        (r) =>
          !cleared.has(followUpClearId(r.patientId, r.category)) &&
          !(r.clearId && cleared.has(r.clearId)),
      )
    : rows;
  const sorted = kept.sort((left, right) => {
    const leftDays = left.daysFromAnchor ?? -99999;
    const rightDays = right.daysFromAnchor ?? -99999;
    if (leftDays !== rightDays) {
      return rightDays - leftDays;
    }
    const leftDate = toDateStampFromUs(left.anchorDate);
    const rightDate = toDateStampFromUs(right.anchorDate);
    if (leftDate !== rightDate) {
      return leftDate - rightDate;
    }
    return left.patientName.localeCompare(right.patientName);
  });

  return maxItems ? sorted.slice(0, maxItems) : sorted;
}

/**
 * Case Flow step for a Lien / LOP value. "" = nothing to chase (received).
 * Pending (the default on a new case), Not Set, Not Sent or blank all mean
 * nobody has sent it yet, so they read "Not sent yet", never "Sent".
 */
export function lienFollowUpStage(lienRaw: string): "" | "Not sent yet" | "Requested, waiting for received" | "Sent, waiting for received" {
  const v = stripLeadingDatePart(lienRaw ?? "").trim().toLowerCase();
  if (!hasMatrixValue(lienRaw ?? "") || !v || v === "not set" || v === "not sent" || v === "pending" || v === "-" || v === "—") {
    return "Not sent yet";
  }
  if (v.includes("received") || v.includes("complete") || v.includes("resolved")) return "";
  if (v.includes("request")) return "Requested, waiting for received";
  return "Sent, waiting for received";
}
