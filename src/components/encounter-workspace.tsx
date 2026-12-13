"use client";

import { ageTokenOn } from "@/lib/age";
import { matchesSearchQuery } from "@/lib/search-match";
import { matchesPatientListQuery } from "@/lib/patient-name-match";
import { NumberInput } from "@/components/number-input";
import { NoteOpenTag, useCheckoutNoteGuard } from "@/components/checkout-note-guard";
import { toInlineMacroHtml } from "@/lib/macro-inline";
import { groupSoapMacros, orderComplaintMacros, soapMacroChipClass, soapNonRegionLabel, soapRegionLabel } from "@/lib/soap-macro-groups";
import { ResizableColumns } from "@/components/resizable-columns";
import { SplitPane } from "@/components/split-pane";
import { buildDischargeIndex, patientDischargeInfo, type DischargeIndex } from "@/lib/discharge-date";
import { resolveInitialExamDate } from "@/lib/initial-exam-date";
import { macroDatePrefills, type MacroDateContext } from "@/lib/macro-date-sources";
import { macroRegionPrefills } from "@/lib/macro-region-prefill";
import { loadPatientPagePrefs } from "@/lib/patient-page-prefs";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { ensureDeleteAllowed } from "@/lib/delete-guard";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PatientFilesPreviewPanel } from "@/components/patient-files-preview-panel";
import { CaseNotesBox } from "@/components/case-notes-box";
import {
  parseChirotouchData,
  buildImportPlan,
  listImportCandidateMacros,
  type ImportPlan,
} from "@/lib/chirotouch-import";
import { QuestionnaireInsertBanner } from "@/components/questionnaire-insert-banner";
import { logActivity, logNotePrinted } from "@/lib/activity-log";
import { refreshFormRequests } from "@/hooks/use-form-requests";
import { answersToMacroFills, answersToPatientInfo, customAnswersHtml, findMacroByName, findSectionMacro, patientInfoPatch, PATIENT_INFO_FIELDS } from "@/lib/patient-forms";
import { manageFormRequest, type FormRequestRow } from "@/lib/patient-forms-client";
import { RichTextTemplateEditor, type RichTextTemplateEditorHandle } from "@/components/rich-text-template-editor";
import { MacroPromptQuestion } from "@/components/macro-prompt-question";
import { getContrastTextColor, withAlpha } from "@/lib/color-utils";
import { getFormalTitle } from "@/lib/honorifics";
import { useBillingMacros } from "@/hooks/use-billing-macros";
import { useEncounterNotes } from "@/hooks/use-encounter-notes";
import { mergePatientCloudNotes } from "@/lib/encounter-merge";
import { encounterDisplayType } from "@/lib/encounter-link";
import { findAdjacentAppointment, listNavigableAppointments } from "@/lib/adjacent-encounter";
import { draftKeyFor } from "@/lib/draft-recovery";
import { normalizeEditorBlocks } from "@/lib/soap-html-normalize";
import {
  isDecompressionMacroName,
  computeDecompressionWeight,
  type TreatmentPlan,
  type WeekdayRegion,
  type DecompressionProgression,
} from "@/lib/treatment-plans";
import {
  maybePluralizeForLaterality,
  planRegionFillGroups,
  pluralizeRegionInHtml,
  removeEmptyPromptSpan,
} from "@/lib/plan-region-lines";
import { useMacroTemplates } from "@/hooks/use-macro-templates";
import { RecallFromLastCaseButton, RecallFromLastCasePanel } from "@/components/recall-from-last-case";
import {
  applyRecallToObjective,
  caseShortLabel,
  latestRecallItems,
  mostRecentOtherCase,
  type RecallItem,
  type RecallNoteInput,
  type RecallSource,
} from "@/lib/recall-from-last-case";
import { useOfficeSettings } from "@/hooks/use-office-settings";
import { useScheduleAppointments } from "@/hooks/use-schedule-appointments";
import { useScheduleAppointmentTypes } from "@/hooks/use-schedule-appointment-types";
import { filterAppointmentTypesForPatient } from "@/lib/schedule-appointment-types";
import {
  createEncounterMacroRunId,
  encounterSections,
  type EncounterMacroRunRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { applyDropBlankFindings, effectiveDropBlank, macroHasDropBlank, rebuildDropBlankInHtml } from "@/lib/macro-drop-blank";
import { isMacroQuestionVisible, questionsHaveShowIf } from "@/lib/macro-show-if";
import {
  formatMacroAnswerValue,
  groupMacrosByFolder,
  insertMissingVisibleMacroSpans,
  promptSpanInText,
  macroInsertParts,
  removeHiddenPromptSpan,
  renderMacroPromptSpan,
  renderMacroTemplateWithPromptSpans,
  type MacroAnswerMap,
  type MacroAnswerValue,
  type MacroTemplate,
} from "@/lib/macro-templates";
import { useContactDirectory } from "@/hooks/use-contact-directory";
import { DATE_SORT_KEYS, useDateSortPreference } from "@/hooks/use-date-sort-preference";
import { useTreatmentPlans } from "@/hooks/use-treatment-plans";
import { usePatientBilling } from "@/hooks/use-patient-billing";
import { QuickGlance } from "@/components/quick-glance";
import { usePatientFollowUpOverrides } from "@/hooks/use-patient-follow-up-overrides";
import { EncounterGoat } from "@/components/encounter-goat";
import { useTreatmentPlanSettings } from "@/hooks/use-treatment-plan-settings";
import { patients, updatePatientRecordById, type UpdatePatientRecordPatch } from "@/lib/mock-data";
import { livePatientName } from "@/lib/live-patient-name";
import { hasSoapContent, mergeNotesByNewest, pickSaltSource } from "@/lib/salt-source";
import { dropNpHistory, isNewPatientExamType, normalizeCarriedObjective, shouldTrimExamObjective, trimNpObjective } from "@/lib/np-objective-trim";
import { carryForwardNoteText, decideOpenNoteUpdate } from "@/lib/plan-carry-forward";
import { buildSoapPrintDocument } from "@/lib/print-soap";
import { decideFillVisit, fillDateSpan, fillPromptText } from "@/lib/fill-plan-rules";
import { useSimpleConfirm } from "@/components/fill-confirm-dialog";
import {
  applyCheckInIfCheckedOut,
  appointmentStatusOptions,
  formatAppointmentStatusLabel,
  formatTimeLabel,
  getStatusBadgeClass,
  isAppointmentStatusSelectable,
  confirmStatusChangeIfNeeded,
  type AppointmentStatus,
} from "@/lib/schedule-appointments";
import { appConfirm } from "@/components/app-dialog";
import { usePriceSchedules } from "@/hooks/use-price-schedules";
import { PriceListChip } from "@/components/price-list-chip";
import { priceFor, priceForCopiedCharge, priceListLabelFor } from "@/lib/price-schedules";
import { extraDoisFor } from "@/lib/additional-dois";

type EncounterWorkspaceProps = {
  initialPatientId?: string;
  initialEncounterId?: string;
  /** Appointment handed over from the patient page's "+ Encounter" button. */
  initialAppointmentId?: string;
  /** Patient file → "Insert into Objective" for this questionnaire. */
  initialQuestionnaireId?: string;
};

/**
 * Walk an HTML string and replace every `data-macro-run-id="X"` attribute
 * with a freshly generated id, returning the rewritten HTML and a map from
 * old ids to new ids. Used by SALT to copy macro snippets from one encounter
 * to another while keeping each macro run uniquely tied to its destination.
 */
function rewriteMacroRunIds(html: string): { html: string; idMap: Map<string, string> } {
  const idMap = new Map<string, string>();
  const next = html.replace(
    /data-macro-run-id=["']([^"']+)["']/g,
    (_match, oldId: string) => {
      let newId = idMap.get(oldId);
      if (!newId) {
        newId = createEncounterMacroRunId();
        idMap.set(oldId, newId);
      }
      return `data-macro-run-id="${newId}"`;
    },
  );
  return { html: next, idMap };
}

/**
 * Format the delta returned by reconcileLinkedCharges into a human-readable
 * status suffix. Returns an empty string when nothing changed so callers can
 * concatenate it unconditionally (e.g. `${base}${formatChargeDelta(...)}`).
 *
 * Examples:
 *   formatChargeDelta(["Massage"], []) === " Charges added: Massage."
 *   formatChargeDelta([], ["Hot Pack"]) === " Charges removed: Hot Pack."
 *   formatChargeDelta(["Laser"], ["Massage"]) === " Charges added: Laser. Charges removed: Massage."
 *   formatChargeDelta([], []) === ""
 */

/**
 * The regions a plan prescribes for one weekday: that weekday's regions plus
 * the plan-wide Spinal Decompression region (applies to every visit).
 */
function planRegionsForWeekday(plan: TreatmentPlan, weekday: number): WeekdayRegion[] {
  const decompRegion = plan.decompression?.region?.macroId ? plan.decompression.region : null;
  const weekdayRegions = (plan.days[weekday] ?? []).filter(
    (region) => region.macroId && region.macroId !== decompRegion?.macroId,
  );
  return decompRegion ? [...weekdayRegions, decompRegion] : weekdayRegions;
}

function formatChargeDelta(added: string[], removed: string[]): string {
  const parts: string[] = [];
  if (added.length > 0) {
    parts.push(`Charges added: ${added.join(", ")}.`);
  }
  if (removed.length > 0) {
    parts.push(`Charges removed: ${removed.join(", ")}.`);
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function getNames(fullName: string) {
  const [lastName = "", firstName = ""] = fullName.split(",").map((value) => value.trim());
  return { firstName, lastName };
}

function normalizeLookupText(value: string) {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function toUsDate(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${month}/${day}/${year}`;
  }

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    return trimmed;
  }

  if (/^\d{2}\/\d{2}\/\d{2}$/.test(trimmed)) {
    const [month, day, year2] = trimmed.split("/");
    return `${month}/${day}/20${year2}`;
  }

  return "";
}

function parseUsDate(value: string) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    return null;
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || !day || !year) {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (
    Number.isNaN(date.getTime()) ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getFullYear() !== year
  ) {
    return null;
  }
  return date;
}


function getPronouns(sex?: string) {
  const normalized = (sex ?? "").toLowerCase();
  if (normalized === "female") {
    return { heShe: "she", himHer: "her", hisHer: "her" };
  }
  if (normalized === "male") {
    return { heShe: "he", himHer: "him", hisHer: "his" };
  }
  return { heShe: "they", himHer: "them", hisHer: "their" };
}

function getHonorifics(sex?: string, maritalStatus?: string, lastName?: string, firstName?: string) {
  // Formal = marital-aware (Mr./Mrs./Ms.). Neutral = marital-blind
  // (Mr./Ms.) for tokens where the user wants the same string for
  // single + married women.
  const formal = getFormalTitle(sex, maritalStatus);
  const neutral = getFormalTitle(sex, "");
  const safeLastName = (lastName ?? "").trim();
  const safeFirstName = (firstName ?? "").trim();
  const fullNameWithoutTitle = [safeFirstName, safeLastName].filter(Boolean).join(" ");
  return {
    mrMrsMs: formal,
    mrMs: neutral,
    mrMrsMsLastName: safeLastName ? `${formal} ${safeLastName}` : formal,
    mrMsLastName: safeLastName ? `${neutral} ${safeLastName}` : neutral,
    mrMrsMsFullName: fullNameWithoutTitle ? `${formal} ${fullNameWithoutTitle}` : formal,
    mrMsFullName: fullNameWithoutTitle ? `${neutral} ${fullNameWithoutTitle}` : neutral,
  };
}

function toSortStamp(encounterDate: string) {
  const parsedDate = parseUsDate(encounterDate);
  if (!parsedDate) {
    return 0;
  }
  const stamp = new Date(
    parsedDate.getFullYear(),
    parsedDate.getMonth(),
    parsedDate.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}

type FillRowAction = "fill" | "optional" | "skip";
type FillRow = {
  appointmentId: string;
  dateIso: string;
  dateUs: string;
  weekday: string;
  time: string;
  appointmentType: string;
  statusLabel: string;
  action: FillRowAction;
  reason: string;
  selected: boolean;
  /** Set when the visit already has an OPEN note dated today or later — the
   *  note whose S/O/A can be refreshed from a newer source (a re-exam). */
  existingNoteId?: string;
  /** A "fill" row dated before today — only filled if the user says Yes. */
  past?: boolean;
  /** Why a skipped visit was skipped (for the confirm summary). */
  skipKind?: "done" | "past" | "inactive" | "notCheckedIn" | "other";
};

// Visit types that need their own exam, never a copy of a treatment note.
// Offered in the preview but unticked, so they are filled only on purpose.
const FILL_OPTIONAL_TYPE = /re-?\s?exam|discharge|new patient|evaluation/i;

const sectionLabels: Record<EncounterSection, string> = {
  subjective: "Subjective",
  objective: "Objective",
  assessment: "Assessment",
  plan: "Plan",
};

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildSoapPrintHtml(config: {
  officeName: string;
  officeAddress: string;
  officePhone: string;
  officeFax: string;
  officeEmail: string;
  logoDataUrl: string;
  patientName: string;
  documentTitle?: string;
  encounters: Array<{
    id: string;
    encounterDate: string;
    provider: string;
    appointmentType: string;
    signed: boolean;
    soap: Record<EncounterSection, string>;
  }>;
}) {
  return buildSoapPrintDocument(config);
}

function printHtmlWithIframeFallback(printableHtml: string) {
  const popup = window.open("", "_blank");
  if (popup) {
    popup.document.open();
    popup.document.write(printableHtml);
    popup.document.close();
    if (popup.document.readyState === "complete") {
      setTimeout(() => {
        popup.focus();
        popup.print();
      }, 80);
    } else {
      popup.onload = () => {
        setTimeout(() => {
          popup.focus();
          popup.print();
        }, 80);
      };
    }
    return true;
  }

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const frameDocument = iframe.contentDocument ?? iframe.contentWindow?.document;
  const frameWindow = iframe.contentWindow;
  if (!frameDocument || !frameWindow) {
    iframe.remove();
    return false;
  }

  frameDocument.open();
  frameDocument.write(printableHtml);
  frameDocument.close();

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    iframe.remove();
  };

  frameWindow.onafterprint = cleanup;
  setTimeout(cleanup, 6000);
  setTimeout(() => {
    try {
      frameWindow.focus();
      frameWindow.print();
    } catch {
      cleanup();
    }
  }, 120);
  return true;
}

function AppointmentsOverview({
  appointments,
  encounters,
  patients: patientList,
  onCreateEncounter,
  onOpenEncounter,
  onStatusChange,
  onCloseNote,
}: {
  appointments: Array<{ id: string; patientId: string; patientName: string; appointmentType: string; date: string; startTime: string; status: string }>;
  encounters: Array<{ id: string; patientId: string; encounterDate: string; signed: boolean; patientName: string; appointmentType: string }>;
  patients: Array<{ id: string; fullName: string }>;
  officeSettings: { doctorName: string };
  appointmentTypes: Array<{ name: string }>;
  onCreateEncounter: (appointmentId: string, patientId: string, patientName: string, appointmentType: string, date: string) => void;
  onOpenEncounter: (encounterId: string, patientName: string) => void;
  onStatusChange: (appointmentId: string, nextStatus: AppointmentStatus) => void;
  /** Close a Checked Out visit's open note (note only). */
  onCloseNote?: (encounterId: string, dateLabel: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);

  // Use local date, not UTC — toISOString() returns UTC which shifts
  // the date forward in US timezones during evening hours.
  const today = (() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  })();

  const todayAppointments = useMemo(() => {
    return appointments
      .filter((a) => a.date === today)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [appointments, today]);

  const getLinkedEncounter = (appointment: { patientId: string; date: string }) => {
    const dateUs = (() => {
      const [y, m, d] = appointment.date.split("-");
      return `${m}/${d}/${y}`;
    })();
    return encounters.find(
      (e) => e.patientId === appointment.patientId && e.encounterDate === dateUs,
    );
  };

  return (
    <section className="panel-card p-4">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left"
        onClick={() => setExpanded((v) => !v)}
      >
        <div>
          <h3 className="text-lg font-semibold">Today&apos;s Appointments</h3>
          <p className="text-sm text-[var(--text-muted)]">
            {todayAppointments.length} appointment{todayAppointments.length !== 1 ? "s" : ""} scheduled
          </p>
        </div>
        <span
          aria-hidden
          className={`inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--line-soft)] text-sm transition-transform ${expanded ? "rotate-180" : ""}`}
        >
          ⌄
        </span>
      </button>

      {expanded && (
        <div className="mt-3 overflow-x-auto rounded-xl border border-[var(--line-soft)]">
          <table className="min-w-full border-collapse text-sm">
            <thead>
              <tr className="bg-[var(--bg-soft)] text-left">
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Patient</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Encounter</th>
              </tr>
            </thead>
            <tbody>
              {todayAppointments.map((apt) => {
                const linked = getLinkedEncounter(apt);
                const canStart = apt.status === "Check In" || apt.status === "Check Out";
                return (
                  <tr key={apt.id} className="border-t border-[var(--line-soft)]">
                    <td className="px-3 py-2 tabular-nums">{formatTimeLabel(apt.startTime)}</td>
                    <td className="px-3 py-2 font-semibold">{livePatientName(apt.patientId, apt.patientName, patientList)}</td>
                    <td className="px-3 py-2">{apt.appointmentType}</td>
                    <td className="px-3 py-2">
                      <select
                        className={`rounded-full border border-[var(--line-soft)] px-2 py-1 text-xs font-semibold ${getStatusBadgeClass(apt.status as AppointmentStatus)}`}
                        onChange={async (event) => {
                          const nextStatus = event.target.value as AppointmentStatus;
                          if (nextStatus === apt.status) return;
                          if (!(await confirmStatusChangeIfNeeded(apt.status as AppointmentStatus, nextStatus))) return;
                          onStatusChange(apt.id, nextStatus);
                        }}
                        value={apt.status}
                      >
                        {appointmentStatusOptions.map((status) => {
                          const disabled = !isAppointmentStatusSelectable(status, apt.status as AppointmentStatus);
                          return (
                            <option
                              disabled={disabled}
                              key={`today-apt-status-${apt.id}-${status}`}
                              value={status}
                            >
                              {formatAppointmentStatusLabel(status)}
                            </option>
                          );
                        })}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      {linked ? (
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => onOpenEncounter(linked.id, apt.patientName)}
                          type="button"
                        >
                          {linked.signed ? "View Encounter" : "Open Encounter"}
                        </button>
                      ) : (
                        null
                      )}
                      {linked && !linked.signed && apt.status === "Check Out" && onCloseNote && (
                        <div>
                          <NoteOpenTag
                            dateLabel={linked.encounterDate}
                            onClose={() => onCloseNote(linked.id, linked.encounterDate)}
                          />
                        </div>
                      )}
                      {linked ? null : (
                        <button
                          className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                            canStart
                              ? "tone-ok border"
                              : "cursor-not-allowed border-[var(--line-soft)] bg-[var(--bg-soft)] text-[var(--text-muted)]"
                          }`}
                          disabled={!canStart}
                          onClick={() => {
                            const dateUs = (() => {
                              const [y, m, d] = apt.date.split("-");
                              return `${m}/${d}/${y}`;
                            })();
                            onCreateEncounter(apt.id, apt.patientId, apt.patientName, apt.appointmentType, dateUs);
                          }}
                          title={
                            canStart
                              ? "Start encounter"
                              : "Patient must be Checked In before starting an encounter"
                          }
                          type="button"
                        >
                          + Encounter
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {todayAppointments.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-[var(--text-muted)]" colSpan={5}>
                    No appointments scheduled for today.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function EncounterWorkspace({ initialPatientId, initialEncounterId, initialAppointmentId, initialQuestionnaireId }: EncounterWorkspaceProps) {
  const { macroLibrary, reorderMacroInSection } = useMacroTemplates();
  const { getPlansForPatient, updatePlan } = useTreatmentPlans();
  const { getRecord: getPatientBillingRecord } = usePatientBilling();
  const { settings: treatmentPlanSettings } = useTreatmentPlanSettings();

  // Indexed view of all macro templates for O(1) lookup during charge
  // reconciliation. Rebuilt whenever templates change.
  const macroLibraryById = useMemo(() => {
    const map = new Map<string, typeof macroLibrary.templates[number]>();
    for (const t of macroLibrary.templates) {
      map.set(t.id, t);
    }
    return map;
  }, [macroLibrary.templates]);
  // Tracks the macro id being dragged so the drop target knows what to
  // move. null outside an active drag. Per-chip drop handlers only accept
  // drops from within the same section + folder (enforced server-side in
  // reorderMacroInSection too).
  const [draggedMacroId, setDraggedMacroId] = useState<string | null>(null);
  const { billingMacros } = useBillingMacros();
  const { priceSchedules } = usePriceSchedules();
  // Copied charges (SALT / Auto-Salt / Copy Charges) keep their price unless
  // the new visit is on a different dated price list; then they're priced
  // for the NEW visit's date. No price lists = the old behavior.
  const copiedChargePrice = useCallback(
    (charge: { treatmentMacroId?: string; procedureCode: string; unitPrice: number }, sourceDate: string, targetDate: string) =>
      priceForCopiedCharge(charge, sourceDate, targetDate, billingMacros, priceSchedules),
    [billingMacros, priceSchedules],
  );
  const { officeSettings } = useOfficeSettings();
  const { appointmentTypes } = useScheduleAppointmentTypes();
  const { scheduleAppointments, updateAppointment } = useScheduleAppointments();
  // Discharge visits across the schedule — the Discharge box date (lib/discharge-date).
  const dischargeIndex = useMemo(() => buildDischargeIndex(scheduleAppointments), [scheduleAppointments]);
  const { sectionHidden: workspaceSectionHidden } = useWorkspaceAccess();
  const {
    encountersByNewest: hookEncountersByNewest,
    createEncounter,
    updateEncounter,
    setSoapSection,
    addMacroRun,
    updateMacroRun,
    removeMacroRun,
    appendSoapSection,
    addCharge,
    addChargesBulk,
    updateCharge,
    removeCharge,
    reconcileLinkedCharges,
    setSigned,
    setSignedAndConfirm,
    resaveEncountersToCloud,
    deleteEncounter,
    syncEncounterTypeForAppointment,
    forceSaveAll,
  } = useEncounterNotes();
  const { guardCheckout, checkoutNoteDialog } = useCheckoutNoteGuard();
  const { ask: askFillConfirm, confirmDialog: fillConfirmDialog } = useSimpleConfirm();
  const [closeBusy, setCloseBusy] = useState(false);

  /** Close a note only (appointment untouched), waiting for the cloud. */
  const closeNoteOnly = async (encounterId: string, dateLabel: string) => {
    const result = await setSignedAndConfirm(encounterId, true);
    setMessage(
      result.ok
        ? `Note for ${dateLabel} closed.`
        : `Couldn't confirm the note for ${dateLabel} closed in the cloud. ${result.error ?? ""} Try again in a moment.`,
    );
  };

  const { contacts: allContacts } = useContactDirectory();
  const specialistContactNames = useMemo(() => {
    // Every contact is one of three fixed top-level categories now; only
    // the Specialist category counts as a specialist referral target.
    return allContacts
      .filter((c) => c.category.toLowerCase() === "specialist")
      .map((c) => c.name)
      .sort((a, b) => a.localeCompare(b));
  }, [allContacts]);

  // The same list grouped by what each one actually does (the contact's
  // sub-category), so the picker reads as Pain Management / Neurologist /
  // … rather than one long alphabetical run. Groups A-Z, names A-Z inside,
  // and anything with no specialty set collects under "Other" at the end.
  const specialistContactsBySpecialty = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const contact of allContacts) {
      if (contact.category.toLowerCase() !== "specialist") continue;
      const specialty = (contact.subCategory ?? "").trim() || "Other";
      const list = groups.get(specialty) ?? [];
      list.push(contact.name);
      groups.set(specialty, list);
    }
    return [...groups.entries()]
      .map(([specialty, names]) => ({
        specialty,
        names: names.sort((a, b) => a.localeCompare(b)),
      }))
      .sort((a, b) =>
        a.specialty === "Other"
          ? 1
          : b.specialty === "Other"
            ? -1
            : a.specialty.localeCompare(b.specialty),
      );
  }, [allContacts]);

  const initialEncounterSearchValue = useMemo(() => {
    if (!initialPatientId) {
      return "";
    }
    return patients.find((entry) => entry.id === initialPatientId)?.fullName ?? "";
  }, [initialPatientId]);

  const soapEditorRef = useRef<RichTextTemplateEditorHandle>(null);
  const [activeSection, setActiveSection] = useState<EncounterSection>("subjective");
  const [selectedEncounterId, setSelectedEncounterId] = useState<string | null>(initialEncounterId ?? null);
  const [encounterSearch, setEncounterSearch] = useState(initialEncounterSearchValue);
  const [showPatientSuggestions, setShowPatientSuggestions] = useState(false);
  // The patient explicitly picked from the autocomplete dropdown (or
  // via Enter). The encounter list ONLY populates when this is set —
  // typing "smith" used to auto-load Smith's encounters just because
  // the filter text matched; the user now has to click the dropdown
  // row (or press Enter to pick the top result) so patients with
  // multiple cases (two DOLs, same name) don't get the wrong one
  // silently selected.
  const [selectedPatientIdForList, setSelectedPatientIdForList] = useState<string | null>(
    initialPatientId ?? null,
  );
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "closed">("all");

  // The page-wide notes list only holds a pruned slice of old notes, so an
  // older visit can be missing from it even though it exists. Same fix the
  // patient page uses: fetch the picked patient's notes straight from the
  // cloud (one small query) and combine them with the in-memory list. This
  // feeds the appointments table "+ Enc."/link column, the prior-encounter
  // dropdown, the encounter list and next-encounter. Display only: nothing
  // fetched here is written back anywhere; on failure we fall back to the
  // in-memory list exactly as before.
  const cloudPatientId = selectedPatientIdForList;
  const [cloudPatientNotes, setCloudPatientNotes] = useState<{
    patientId: string;
    notes: typeof hookEncountersByNewest;
  } | null>(null);
  useEffect(() => {
    if (!cloudPatientId) return;
    let cancelled = false;
    void import("@/lib/encounter-notes-cloud")
      .then(({ fetchEncounterNotesForPatient }) => fetchEncounterNotesForPatient(cloudPatientId))
      .then((rows) => {
        if (!cancelled && rows) setCloudPatientNotes({ patientId: cloudPatientId, notes: rows });
      })
      .catch(() => {
        // Fall back to the in-memory list.
      });
    return () => {
      cancelled = true;
    };
  }, [cloudPatientId]);
  const encountersByNewest = useMemo(
    () =>
      cloudPatientNotes && cloudPatientNotes.patientId === cloudPatientId && cloudPatientId
        ? mergePatientCloudNotes(hookEncountersByNewest, cloudPatientNotes.notes, cloudPatientId)
        : hookEncountersByNewest,
    [hookEncountersByNewest, cloudPatientNotes, cloudPatientId],
  );
  const [message, setMessage] = useState("");
  // "Recall From Last Case" (Objective): the most recent OTHER case of this patient.
  const [recallOpen, setRecallOpen] = useState(false);
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallSource, setRecallSource] = useState<RecallSource | null>(null);
  const [recallSourceNotes, setRecallSourceNotes] = useState<RecallNoteInput[]>([]);
  const [printSelectionByPatient, setPrintSelectionByPatient] = useState<Record<string, string[]>>({});
  const [openChargesPanel, setOpenChargesPanel] = useState(false);
  const [chargeSearch, setChargeSearch] = useState("");
  // Date order of the Appointments list. Saved per page (separately from the
  // patient page); defaults to oldest first (chronological).
  const { direction: aptDateSort, toggle: toggleAptDateSort } = useDateSortPreference(
    DATE_SORT_KEYS.encountersPage,
    "oldest",
  );
  const [hideCompleted, setHideCompleted] = useState(false);
  const [showPriorChargesPreview, setShowPriorChargesPreview] = useState(false);

  const [runMacroId, setRunMacroId] = useState<string | null>(null);
  const [editingMacroRunId, setEditingMacroRunId] = useState<string | null>(null);
  // Inline appointment-type editor in the left appointments table —
  // matches the patient page's quick-type-edit pattern (click the type
  // label, get a select, blur or pick to commit). Holds the appointment
  // id currently in edit mode, or null when nothing is being edited.
  const [aptTypeEditId, setAptTypeEditId] = useState<string | null>(null);
  const [runMacroAnswers, setRunMacroAnswers] = useState<MacroAnswerMap>({});
  // ChiroTouch import (temporary migration tool) — paste the Data tab, match to
  // Objective macros, preview, then apply into the Objective section.
  const [importOpen, setImportOpen] = useState(false);
  const [fillBusy, setFillBusy] = useState(false);
  const [importText, setImportText] = useState("");
  const [importPlan, setImportPlan] = useState<ImportPlan | null>(null);
  // Macro ids the user has toggled OFF for this import (e.g. Slip & Fall HX when
  // importing a car-accident chart). Their shared questions re-route to the
  // macro that's kept on.
  const [importExcludedMacroIds, setImportExcludedMacroIds] = useState<Set<string>>(new Set());
  // Macros the paste could touch (for the include/exclude toggles).
  const [importCandidates, setImportCandidates] = useState<Array<{ id: string; name: string }>>([]);
  // When set, the macro picker dialog is editing a single prompt only — used
  // when the user taps an inline prompt span in the SOAP editor and wants to
  // change just that one answer without re-running the whole macro.
  const [editingMacroPromptId, setEditingMacroPromptId] = useState<string | null>(null);
  const [saltSourceEncounterIdDraft, setSaltSourceEncounterIdDraft] = useState("");
  const [autoSalt, setAutoSalt] = useState(false);
  const [autoSaltCharges, setAutoSaltCharges] = useState(false);

  const selectedEncounterPatientId = useMemo(() => {
    if (!selectedEncounterId) {
      return null;
    }
    return encountersByNewest.find((entry) => entry.id === selectedEncounterId)?.patientId ?? null;
  }, [encountersByNewest, selectedEncounterId]);

  // Live autocomplete matches for the Patient search box. Uses the
  // same word-split logic as the Patients page so that
  //   "smith john"  matches stored "Smith, John"
  //   "john smith"  matches stored "Smith, John"
  //   "smi"         matches stored "Smith, John"
  // — order-insensitive and comma-insensitive.
  //
  // When the current search string already equals a single patient's
  // fullName exactly, the dropdown is suppressed so the encounter
  // list can take over without the menu obscuring it.
  const patientSearchMatches = useMemo(() => {
    const rawQuery = encounterSearch.trim().toLowerCase();
    if (!rawQuery) return [];
    const exactMatchedPatient = patients.find(
      (p) => p.fullName.toLowerCase() === rawQuery,
    );
    if (exactMatchedPatient) return [];
    return patients
      .filter((p) => !p.deleted && matchesPatientListQuery(encounterSearch, [p.fullName]))
      .slice(0, 12);
  }, [encounterSearch]);

  const filteredEncounterList = useMemo(() => {
    // Only populate the list once a SPECIFIC patient has been picked
    // from the autocomplete (click or Enter). Typing a name fragment
    // no longer auto-loads any patient's encounters — the user has to
    // commit to one. Disambiguates patients who share a name but have
    // different case files / dates of injury.
    if (!selectedPatientIdForList) return [];
    return encountersByNewest
      .filter((entry) => entry.patientId === selectedPatientIdForList)
      .filter((entry) => {
        if (statusFilter === "open") return !entry.signed;
        if (statusFilter === "closed") return entry.signed;
        return true;
      })
      .sort((left, right) => {
        const byDate = toSortStamp(right.encounterDate) - toSortStamp(left.encounterDate);
        if (byDate !== 0) return byDate;
        return right.updatedAt.localeCompare(left.updatedAt);
      });
  }, [encountersByNewest, selectedPatientIdForList, statusFilter]);

  /**
   * SALT: seed a brand-new encounter from the patient's most recent charted
   * visit — the configured SOAP sections plus that visit's charges.
   *
   * This used to live only on the patient page's create path. Moving it here
   * means BOTH ways of starting an encounter carry prior work forward; the
   * workspace's own "+ Encounter" button never did, which was an
   * inconsistency rather than a deliberate choice.
   *
   * Returns a human-readable suffix describing what it copied, or "".
   */
  const applySaltToNewEncounter = useCallback(
    (
      newEncounterId: string,
      patientId: string,
      encounterDateUs: string,
      pool?: readonly (typeof encountersByNewest)[number][],
      newAppointmentType?: string,
    ): string => {
      const selectedSections = encounterSections.filter(
        (section) => macroLibrary.saltDefaults.sections[section],
      );
      if (!macroLibrary.saltDefaults.enabled || selectedSections.length === 0) return "";

      // Newest prior VISIT DATE with content. Pass the cloud-merged list when
      // the in-memory table is still hydrating, or the salt copies an older visit
      // while Copy From later shows the Re-Exam.
      const sourceEncounter = pickSaltSource(
        pool ?? encountersByNewest,
        patientId,
        encounterDateUs,
        newEncounterId,
        selectedSections,
      );
      if (!sourceEncounter) return "";

      // Optional office setting: after an exam (New Patient or Re-Exam), a
      // regular visit's Objective starts with only the kept sections
      // (Musculature, or a region's Range of Motion). Falls back to the full
      // copy when nothing matches. Every other case is unchanged.
      const npTrim = macroLibrary.saltDefaults.npObjectiveTrim;
      const trimObjective =
        !!npTrim &&
        newAppointmentType !== undefined &&
        shouldTrimExamObjective(sourceEncounter.appointmentType ?? "", newAppointmentType, npTrim);

      let copiedCount = 0;
      selectedSections.forEach((section) => {
        let sourceText = sourceEncounter.soap[section].trim();
        if (section === "objective" && trimObjective) {
          const trimmed = trimNpObjective(sourceText, npTrim);
          if (trimmed) sourceText = trimmed;
        }
        if (!sourceText) return;
        // Re-key every data-macro-run-id in the source HTML, then carry the
        // underlying macro runs over so the copy stays editable as macros.
        const idMap = new Map<string, string>();
        let rewrittenText = sourceText.replace(
          /data-macro-run-id=["']([^"']+)["']/g,
          (_match, oldId: string) => {
            let newId = idMap.get(oldId);
            if (!newId) {
              newId = createEncounterMacroRunId();
              idMap.set(oldId, newId);
            }
            return `data-macro-run-id="${newId}"`;
          },
        );
        if (section === "objective" && trimObjective) {
          rewrittenText = normalizeCarriedObjective(rewrittenText);
        }
        setSoapSection(newEncounterId, section, rewrittenText);
        idMap.forEach((newId, oldId) => {
          const sourceRun = sourceEncounter.macroRuns.find((entry) => entry.id === oldId);
          if (!sourceRun) return;
          addMacroRun(newEncounterId, {
            id: newId,
            section,
            macroId: sourceRun.macroId,
            macroName: sourceRun.macroName,
            body: sourceRun.body,
            answers: { ...sourceRun.answers },
            generatedText: sourceRun.generatedText.replace(
              new RegExp(`data-macro-run-id=["']${oldId}["']`, "g"),
              `data-macro-run-id="${newId}"`,
            ),
          });
        });
        copiedCount += 1;
      });

      let copiedChargeCount = 0;
      sourceEncounter.charges.forEach((charge) => {
        const added = addCharge(newEncounterId, {
          treatmentMacroId: charge.treatmentMacroId,
          name: charge.name,
          procedureCode: charge.procedureCode,
          unitPrice: copiedChargePrice(charge, sourceEncounter.encounterDate, encounterDateUs),
          units: charge.units,
        });
        if (added) copiedChargeCount += 1;
      });

      if (copiedCount === 0 && copiedChargeCount === 0) return "";
      const chargeSuffix =
        copiedChargeCount > 0
          ? ` and ${copiedChargeCount} charge${copiedChargeCount === 1 ? "" : "s"}`
          : "";
      return ` SALT copied ${copiedCount} section(s)${chargeSuffix} from ${sourceEncounter.encounterDate}.`;
    },
    [addCharge, addMacroRun, copiedChargePrice, encountersByNewest, macroLibrary, setSoapSection],
  );

  // ── Handoff from the patient page's "+ Encounter" ──
  //
  // Mirrors the on-page green button (onCreateEncounter below): find or create
  // the encounter for this appointment and select it, all inside THIS
  // component's state. Nothing has to survive a navigation, which is exactly
  // why the on-page button works and creating-then-navigating did not.
  const handledAppointmentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialAppointmentId) return;
    // Run at most once per appointment. React StrictMode double-invokes
    // effects in development; without this guard that means two encounters.
    if (handledAppointmentRef.current === initialAppointmentId) return;

    const appointment = scheduleAppointments.find((entry) => entry.id === initialAppointmentId);
    // Appointments may not have loaded yet — bail without marking handled so
    // this retries on the render that brings them in.
    if (!appointment) return;

    handledAppointmentRef.current = initialAppointmentId;

    // Ask the cloud for this patient's notes before deciding "no note yet".
    // The in-memory table can still be hydrating when this page opens, and
    // deciding from it alone is how a quick click made duplicate encounters.
    void (async () => {
      let known = encountersByNewest.filter((e) => e.patientId === appointment.patientId);
      try {
        const { fetchEncounterNotesForPatient } = await import("@/lib/encounter-notes-cloud");
        const cloud = await fetchEncounterNotesForPatient(appointment.patientId);
        if (!cloud) {
          setMessage("Couldn't reach the cloud to check for an existing note. Nothing was created — try again.");
          handledAppointmentRef.current = null;
          return;
        }
        known = mergeNotesByNewest(known, cloud);
      } catch {
        setMessage("Couldn't reach the cloud to check for an existing note. Nothing was created — try again.");
        handledAppointmentRef.current = null;
        return;
      }

      const dateUs = toUsDate(appointment.date);
      // Prefer an encounter already linked to this appointment, then same
      // date + type, then same date. Same precedence the rest of the app uses.
      const existing =
        known.find((e) => e.appointmentId === appointment.id) ??
        known.find(
          (e) =>
            e.patientId === appointment.patientId &&
            e.encounterDate === dateUs &&
            e.appointmentType.toLowerCase() === appointment.appointmentType.toLowerCase(),
        ) ??
        known.find(
          (e) => e.patientId === appointment.patientId && e.encounterDate === dateUs,
        );
      if (existing) {
        if (!existing.signed) applyCheckInIfCheckedOut(appointment.id);
        setEncounterSearch(livePatientName(appointment.patientId, appointment.patientName, patients));
        setSelectedEncounterId(existing.id);
        setMessage(`Opened ${dateUs} — ${appointment.appointmentType || "visit"}.`);
        return;
      }

      // Same gate as the on-page button: only chart a visit the patient
      // actually showed up for.
      if (appointment.status !== "Check In" && appointment.status !== "Check Out") {
        setMessage(
          `Cannot start encounter — patient must be Checked In first (current status: ${formatAppointmentStatusLabel(appointment.status)}).`,
        );
        return;
      }

      const newId = createEncounter({
        patientId: appointment.patientId,
        patientName: appointment.patientName,
        provider: appointment.provider || officeSettings.doctorName || "Provider",
        appointmentType: appointment.appointmentType || "Follow-Up",
        encounterDate: dateUs,
        // Durable link so a later date/type edit can't orphan this encounter.
        appointmentId: appointment.id,
      });
      if (!newId) {
        setMessage("Could not start the encounter. Check the appointment details and try again.");
        return;
      }
      const createdNow = !known.some((entry) => entry.id === newId);
      const saltNote = createdNow ? applySaltToNewEncounter(newId, appointment.patientId, dateUs, known, appointment.appointmentType || "Follow-Up") : "";
      setEncounterSearch(livePatientName(appointment.patientId, appointment.patientName, patients));
      setSelectedEncounterId(newId);
      setMessage(
        createdNow
          ? `Started ${dateUs} — ${appointment.appointmentType || "visit"}.${saltNote}`
          : `Opened ${dateUs} — ${appointment.appointmentType || "visit"}.`,
      );
    })();
  }, [
    applySaltToNewEncounter,
    createEncounter,
    encountersByNewest,
    initialAppointmentId,
    officeSettings.doctorName,
    scheduleAppointments,
  ]);

  const initialPatientEncounterId = useMemo(() => {
    if (!initialPatientId) {
      return null;
    }
    return encountersByNewest.find((entry) => entry.patientId === initialPatientId)?.id ?? null;
  }, [encountersByNewest, initialPatientId]);

  const resolvedEncounterId =
    selectedEncounterId && encountersByNewest.some((entry) => entry.id === selectedEncounterId)
      ? selectedEncounterId
      : initialPatientEncounterId && filteredEncounterList.some((entry) => entry.id === initialPatientEncounterId)
        ? initialPatientEncounterId
        : filteredEncounterList[0]?.id ?? null;

  // Reset the salt-source dropdown whenever the selected encounter changes so
  // auto-salt always defaults to the most-recent prior encounter instead of
  // carrying over a stale selection from the encounter the user was just on.
  const prevEncounterIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (resolvedEncounterId !== prevEncounterIdRef.current) {
      prevEncounterIdRef.current = resolvedEncounterId;
      setSaltSourceEncounterIdDraft("");
    }
  }, [resolvedEncounterId]);

  const selectedEncounter = useMemo(
    () => encountersByNewest.find((entry) => entry.id === resolvedEncounterId) ?? null,
    [encountersByNewest, resolvedEncounterId],
  );

  const recallLastCase = useMemo(() => {
    const patientId = selectedEncounter?.patientId;
    if (!patientId) return null;
    return mostRecentOtherCase(patientId, patients);
    // patients is the shared in-memory list; re-check when the open note changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEncounter?.patientId, patients.length]);
  const showRecallFromLastCase =
    activeSection === "objective" && Boolean(selectedEncounter) && !selectedEncounter?.signed && Boolean(recallLastCase);

  const openRecallFromLastCase = async () => {
    if (!selectedEncounter || !recallLastCase) return;
    setRecallOpen(true);
    setRecallLoading(true);
    setRecallSource(null);
    try {
      let notes: RecallNoteInput[] = hookEncountersByNewest.filter((note) => note.patientId === recallLastCase.id);
      try {
        const { fetchEncounterNotesForPatient } = await import("@/lib/encounter-notes-cloud");
        const cloud = await fetchEncounterNotesForPatient(recallLastCase.id);
        if (cloud) notes = mergeNotesByNewest(notes, cloud) as RecallNoteInput[];
      } catch {
        // Read the in-memory notes instead.
      }
      setRecallSourceNotes(notes);
      setRecallSource({
        caseId: recallLastCase.id,
        caseLabel: caseShortLabel(recallLastCase),
        items: latestRecallItems(notes, recallLastCase.id),
      });
    } finally {
      setRecallLoading(false);
    }
  };

  const applyRecallFromLastCase = (items: RecallItem[]) => {
    if (!selectedEncounter || selectedEncounter.signed || items.length === 0) {
      setRecallOpen(false);
      return;
    }
    const result = applyRecallToObjective(
      selectedEncounter as RecallNoteInput,
      recallSourceNotes,
      items,
      buildMacroContext(selectedEncounter.patientId, selectedEncounter.encounterDate),
      createEncounterMacroRunId,
    );
    setSoapSection(selectedEncounter.id, "objective", result.objective);
    result.updatedRuns.forEach((run) =>
      updateMacroRun(selectedEncounter.id, run.id, { answers: run.answers, generatedText: run.generatedText }),
    );
    result.newRuns.forEach((run) =>
      addMacroRun(selectedEncounter.id, {
        id: run.id,
        section: "objective",
        macroId: run.macroId,
        macroName: run.macroName,
        body: run.body,
        answers: run.answers,
        generatedText: run.generatedText ?? "",
      }),
    );
    setRecallOpen(false);
    setMessage(`Recalled ${result.applied.length} item${result.applied.length === 1 ? "" : "s"} from the last case into Objective.`);
  };

  const selectedPatient = useMemo(
    () =>
      (selectedEncounter
        ? patients.find((entry) => entry.id === selectedEncounter.patientId)
        : null) ?? null,
    [selectedEncounter],
  );
  // Opening an encounter from Today's Appointments fills the Patient box with
  // the name passed along; show the live patient-file name, not an old copy.
  const liveNameForEncounter = (encounterId: string, fallbackName: string) => {
    const note = encountersByNewest.find((entry) => entry.id === encounterId);
    return note ? livePatientName(note.patientId, fallbackName, patients) : fallbackName;
  };

  const priorPatientEncounters = useMemo(() => {
    if (!selectedEncounter) {
      return [];
    }
    // Only include encounters dated strictly BEFORE the current encounter so
    // the user can never accidentally SALT-copy from a future visit into a
    // back-dated note.
    const currentStamp = toSortStamp(selectedEncounter.encounterDate);
    return encountersByNewest
      .filter(
        (entry) =>
          entry.patientId === selectedEncounter.patientId &&
          entry.id !== selectedEncounter.id &&
          toSortStamp(entry.encounterDate) < currentStamp,
      )
      .sort((left, right) => {
        const byDate = toSortStamp(right.encounterDate) - toSortStamp(left.encounterDate);
        if (byDate !== 0) {
          return byDate;
        }
        return right.updatedAt.localeCompare(left.updatedAt);
      });
  }, [encountersByNewest, selectedEncounter]);
  const filteredEncounterListByOldest = useMemo(
    () =>
      [...filteredEncounterList].sort((left, right) => {
        const byDate = toSortStamp(left.encounterDate) - toSortStamp(right.encounterDate);
        if (byDate !== 0) {
          return byDate;
        }
        return left.updatedAt.localeCompare(right.updatedAt);
      }),
    [filteredEncounterList],
  );
  const filteredEncounterPatientId = filteredEncounterList[0]?.patientId ?? null;
  const filteredEncounterPatientName = filteredEncounterList[0]?.patientName ?? "";
  const allPatientAppointments = useMemo(() => {
    if (!filteredEncounterPatientId) return [];
    return scheduleAppointments.filter((a) => a.patientId === filteredEncounterPatientId);
  }, [filteredEncounterPatientId, scheduleAppointments]);

  const patientAppointments = useMemo(() => {
    const dir = aptDateSort === "newest" ? -1 : 1;
    return allPatientAppointments
      .filter((apt) => {
        if (!hideCompleted) return true;
        // "Completed" = Check Out AND encounter is closed (signed)
        if (apt.status === "Check Out") {
          const dateUs = (() => {
            const [y, m, d] = apt.date.split("-");
            return `${m}/${d}/${y}`;
          })();
          const linked = encountersByNewest.find(
            (e) => e.patientId === apt.patientId && e.encounterDate === dateUs,
          );
          // Only hide if encounter exists AND is signed (fully done)
          if (linked?.signed) return false;
        }
        // Also hide cancelled / no-shows if hiding completed
        if (apt.status === "Canceled" || apt.status === "No Show") return false;
        return true;
      })
      .sort((a, b) => dir * a.date.localeCompare(b.date) || dir * a.startTime.localeCompare(b.startTime));
  }, [allPatientAppointments, aptDateSort, hideCompleted, encountersByNewest]);
  const linkedAppointmentsForEncounter = useMemo(() => {
    if (!selectedEncounter) {
      return [];
    }
    return scheduleAppointments
      .filter(
        (entry) =>
          entry.patientId === selectedEncounter.patientId &&
          toUsDate(entry.date) === selectedEncounter.encounterDate,
      )
      .sort((left, right) => left.startTime.localeCompare(right.startTime));
  }, [scheduleAppointments, selectedEncounter]);
  const linkedAppointmentForStatus = useMemo(() => {
    if (!selectedEncounter) {
      return null;
    }
    return (
      linkedAppointmentsForEncounter.find(
        (entry) => entry.appointmentType.toLowerCase() === selectedEncounter.appointmentType.toLowerCase(),
      ) ??
      linkedAppointmentsForEncounter[0] ??
      null
    );
  }, [linkedAppointmentsForEncounter, selectedEncounter]);
  const selectedSoapPrintEncounterIds = useMemo(() => {
    if (!filteredEncounterPatientId) {
      return [];
    }
    const explicit = printSelectionByPatient[filteredEncounterPatientId];
    if (explicit) {
      const allowedIds = new Set(filteredEncounterListByOldest.map((entry) => entry.id));
      return explicit.filter((entryId) => allowedIds.has(entryId));
    }
    return [];
  }, [filteredEncounterListByOldest, filteredEncounterPatientId, printSelectionByPatient]);
  const resolvedSaltSourceEncounterId = priorPatientEncounters.some(
    (entry) => entry.id === saltSourceEncounterIdDraft,
  )
    ? saltSourceEncounterIdDraft
    : (priorPatientEncounters.find((entry) => hasSoapContent(entry, encounterSections)) ??
        priorPatientEncounters[0])?.id ?? "";
  const saltSourceEncounter = useMemo(
    () =>
      priorPatientEncounters.find(
        (entry) => entry.id === resolvedSaltSourceEncounterId,
      ) ?? null,
    [priorPatientEncounters, resolvedSaltSourceEncounterId],
  );

  // Treatment Plan coverage for the selected encounter. If an active plan
  // covers this encounter's date AND that weekday has configured regions,
  // the plan is the source of truth for the Plan SOAP section (text +
  // charges). Null when no plan applies — everything then behaves as normal.
  const resolvePlanCoverage = useCallback((patientId: string, encounterDateUs: string) => {
    const encDate = parseUsDate(encounterDateUs);
    if (!encDate) return null;
    const plans = getPlansForPatient(patientId).filter(
      (plan) => plan.active,
    );
    if (!plans.length) return null;
    const encTime = encDate.getTime();
    const weekday = encDate.getDay();
    for (const plan of plans) {
      const start = parseUsDate(plan.startDate);
      const end = parseUsDate(plan.endDate);
      if (!start || !end) continue;
      // Inclusive range; all three dates are local-midnight so a direct
      // getTime() compare is exact.
      if (encTime < start.getTime() || encTime > end.getTime()) continue;
      // Spinal Decompression is configured once per plan and applies to EVERY
      // encounter in the date range (not weekday-bound). Everything else comes
      // from the weekday config (planRegionsForWeekday).
      const regions = planRegionsForWeekday(plan, weekday);
      if (!regions.length) continue;
      return { plan, weekday, regions };
    }
    return null;
  }, [getPlansForPatient]);

  // The active plan whose date range contains this date, whether or not that
  // weekday has regions configured. The fill feature needs the plan itself
  // (for its end date) even when the source note falls on an unconfigured day.
  const findActivePlanForDate = useCallback(
    (patientId: string, dateUs: string): TreatmentPlan | null => {
      const t = parseUsDate(dateUs)?.getTime();
      if (t == null) return null;
      for (const plan of getPlansForPatient(patientId)) {
        if (!plan.active) continue;
        const start = parseUsDate(plan.startDate)?.getTime();
        const end = parseUsDate(plan.endDate)?.getTime();
        if (start == null || end == null) continue;
        if (t >= start && t <= end) return plan;
      }
      return null;
    },
    [getPlansForPatient],
  );

  const treatmentPlanCoverage = useMemo(
    () =>
      selectedEncounter
        ? resolvePlanCoverage(selectedEncounter.patientId, selectedEncounter.encounterDate)
        : null,
    [selectedEncounter, resolvePlanCoverage],
  );

  // Count this patient's prior encounters inside a plan's date range (strictly
  // before the given US date) — the 0-based decompression progression index.
  const decompressionVisitIndexFor = (
    plan: TreatmentPlan,
    patientId: string,
    encounterDateUs: string,
  ): number => {
    const startT = parseUsDate(plan.startDate)?.getTime() ?? -Infinity;
    const endT = parseUsDate(plan.endDate)?.getTime() ?? Infinity;
    const curT = parseUsDate(encounterDateUs)?.getTime() ?? 0;
    return encountersByNewest.filter((e) => {
      if (e.patientId !== patientId) return false;
      const d = parseUsDate(e.encounterDate);
      if (!d) return false;
      const t = d.getTime();
      return t >= startT && t <= endT && t < curT;
    }).length;
  };

  // "Plan wins": an active plan covers this encounter AND the setting says the
  // plan should override the prior-encounter auto-salt for the Plan section.
  // When true, the prior-encounter salt skips the Plan section + its charges
  // so the plan is the sole author of both.
  const planWins =
    Boolean(treatmentPlanCoverage) && treatmentPlanSettings.planOverridesSalt;

  // Track which encounter we last auto-salted into so we don't repeat
  const autoSaltedRef = useRef<string | null>(null);
  const autoSaltedChargesRef = useRef<string | null>(null);
  // Track which encounter we last auto-applied the treatment plan into.
  const autoAppliedPlanRef = useRef<string | null>(null);

  // Picking a prior visit only changes which note is shown underneath.
  // Copy Subjective / Copy SOAP are the actions that write into this note.
  const selectPriorEncounter = (nextId: string) => {
    if (!nextId || !selectedEncounter || selectedEncounter.signed) return;
    setSaltSourceEncounterIdDraft(nextId);
  };

  // Auto-Salt Charges: when enabled and a new encounter is selected that has no charges,
  // automatically copy charges from the most recent prior encounter.
  useEffect(() => {
    if (!autoSaltCharges) return;
    if (!selectedEncounter) return;
    if (selectedEncounter.signed) return;
    if (!saltSourceEncounter) return;
    if (autoSaltedChargesRef.current === selectedEncounter.id) return;

    // When a treatment plan owns this encounter's Plan section, the plan
    // reconciles its own charges — skip the prior-encounter charge salt so
    // we don't double-bill on top of the plan's treatments.
    if (planWins) {
      autoSaltedChargesRef.current = selectedEncounter.id;
      return;
    }

    // Only auto-salt charges if encounter has no charges yet
    if (selectedEncounter.charges.length > 0) {
      autoSaltedChargesRef.current = selectedEncounter.id;
      return;
    }

    autoSaltedChargesRef.current = selectedEncounter.id;
    if (saltSourceEncounter.charges.length === 0) return;

    const copiedCount = addChargesBulk(
      selectedEncounter.id,
      saltSourceEncounter.charges.map((charge) => ({
        treatmentMacroId: charge.treatmentMacroId,
        name: charge.name,
        procedureCode: charge.procedureCode,
        unitPrice: copiedChargePrice(charge, saltSourceEncounter.encounterDate, selectedEncounter.encounterDate),
        units: charge.units,
      })),
    );
    // Adopt any CPT-matching salted charges into the linked state so later
    // option edits can remove them. Safe to call with zero macro runs — it's
    // a no-op when nothing is expected.
    reconcileLinkedCharges(selectedEncounter.id, macroLibraryById);
    if (copiedCount > 0) {
      setMessage(
        `Auto-Salted ${copiedCount} charge${copiedCount === 1 ? "" : "s"} from ${saltSourceEncounter.encounterDate}.`,
      );
    }
  }, [
    autoSaltCharges,
    selectedEncounter,
    saltSourceEncounter,
    addChargesBulk,
    copiedChargePrice,
    reconcileLinkedCharges,
    macroLibraryById,
    planWins,
  ]);

  const sectionMacros = useMemo(
    () =>
      macroLibrary.templates.filter(
        (entry) => entry.section === activeSection && entry.active,
      ),
    [activeSection, macroLibrary.templates],
  );

  const sectionMacroFolderGroups = useMemo(
    () => groupMacrosByFolder(sectionMacros),
    [sectionMacros],
  );

  const [macroFoldersCollapsed, setMacroFoldersCollapsed] = useState<Set<string>>(new Set());
  const toggleMacroFolder = (folder: string) => {
    setMacroFoldersCollapsed((current) => {
      const next = new Set(current);
      if (next.has(folder)) next.delete(folder); else next.add(folder);
      return next;
    });
  };

  const activeTreatments = useMemo(
    () => billingMacros.treatments.filter((entry) => entry.active),
    [billingMacros.treatments],
  );

  const filteredActiveTreatments = useMemo(() => {
    if (!chargeSearch.trim()) {
      return activeTreatments;
    }
    return activeTreatments.filter((entry) =>
      matchesSearchQuery(chargeSearch, [entry.name, entry.procedureCode]),
    );
  }, [activeTreatments, chargeSearch]);

  const runMacro = useMemo(
    () => macroLibrary.templates.find((entry) => entry.id === runMacroId) ?? null,
    [macroLibrary.templates, runMacroId],
  );
  const sectionMacroRuns = useMemo(() => {
    if (!selectedEncounter) {
      return [];
    }
    return selectedEncounter.macroRuns
      .filter((entry) => entry.section === activeSection)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }, [activeSection, selectedEncounter]);
  const editingMacroRun = useMemo(() => {
    if (!editingMacroRunId) {
      return null;
    }
    return sectionMacroRuns.find((entry) => entry.id === editingMacroRunId) ?? null;
  }, [editingMacroRunId, sectionMacroRuns]);

  // asOfDate: the note's date of service, so {{AGE}} is the age on the visit
  // date (notes are often written later). Today only when no date is known.
  const buildMacroContext = (patientId: string, asOfDate?: string): Record<string, string> => {
    const patient = patients.find((entry) => entry.id === patientId);
    const names = getNames(patient?.fullName ?? "");
    const pronouns = getPronouns(patient?.sex);
    const honorifics = getHonorifics(patient?.sex, patient?.maritalStatus, names.lastName, names.firstName);
    return {
      FIRST_NAME: names.firstName,
      LAST_NAME: names.lastName,
      FULL_NAME: `${names.firstName} ${names.lastName}`.trim(),
      AGE: ageTokenOn(patient?.dob ?? "", asOfDate),
      SEX: patient?.sex ?? "",
      MARITAL_STATUS: patient?.maritalStatus ?? "",
      DOB: toUsDate(patient?.dob ?? ""),
      INJURY_DATE: toUsDate(patient?.dateOfLoss ?? ""),
      ATTORNEY: patient?.attorney ?? "",
      HE_SHE: pronouns.heShe,
      HIM_HER: pronouns.himHer,
      HIS_HER: pronouns.hisHer,
      MR_MRS_MS_LAST_NAME: honorifics.mrMrsMsLastName,
      MR_MRS_MS_FULL_NAME: honorifics.mrMrsMsFullName,
    };
  };

  const applyMacroTemplate = (
    macro: MacroTemplate,
    answers: MacroAnswerMap,
    existingRun?: EncounterMacroRunRecord | null,
  ) => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to add SOAP macro text.");
      return;
    }
    const context = buildMacroContext(selectedEncounter.patientId, selectedEncounter.encounterDate);
    // Inject specialist picker selection into context if present
    const specialistAnswer = answers.__specialist_referred__;
    if (typeof specialistAnswer === "string" && specialistAnswer.trim()) {
      context.SPECIALIST_REFERRED = specialistAnswer.trim();
    }
    const snippetId = existingRun?.id ?? createEncounterMacroRunId();
    // Render the full macro body with each prompt answer wrapped in an inline
    // atomic span. The static parts of the macro stay editable; only the
    // answer pills are read-only and re-tappable. A hidden show-if question
    // is left out of the text. Macros with no rules use the body and answers
    // unchanged.
    const rulesOn = questionsHaveShowIf(macro.questions);
    const dropBlank = macroLibrary.saltDefaults.dropBlankFindings === true;
    // "Remove blank findings": blank findings are left out of their sentences,
    // so a re-edit rebuilds the saved block the same way show-if does.
    const dropOn = dropBlank && macroHasDropBlank(macro.body, macro.questions);
    const insertParts = macroInsertParts(macro.body, macro.questions, answers, { dropBlank });
    let generatedText = renderMacroTemplateWithPromptSpans(
      insertParts.template,
      insertParts.answers,
      context,
      snippetId,
    );
    // A Bilateral side pick must read "Bilateral Shoulders", not
    // "Bilateral Shoulder" or a leftover "Right Shoulders".
    generatedText = maybePluralizeForLaterality(
      generatedText,
      insertParts.answers,
      macro.questions,
      macro.buttonName,
    );
    if (!generatedText && !(existingRun && (rulesOn || dropOn))) {
      setMessage("Generated macro output was empty.");
      return;
    }

    // Reconciliation is run AFTER the macro run is added/updated below.
    // It looks at every macro run's current picked answers and adds /
    // removes linked charges so the billing list always matches what is
    // actually selected in the SOAP notes. Removing an option (e.g.
    // replacing Massage with Intersegmental Traction on Lumbar) will
    // drop the Massage charge if no other run still picks it.

    if (existingRun) {
      const currentSectionText = selectedEncounter.soap[activeSection];
      let nextSectionText = currentSectionText;

      // 1) New format — surgical per-prompt-span replacement so the user's
      //    edits to the static text are preserved.
      const hasPromptSpans = new RegExp(
        `data-macro-run-id=["']${snippetId}["'][^>]*data-prompt-id=`,
        "i",
      ).test(currentSectionText);

      // 2) Legacy format — old single wrapper around the entire macro output.
      const legacyWrapperPattern = new RegExp(
        `<(?:div|span)[^>]*data-macro-run-id=["']${snippetId}["'](?![^>]*data-prompt-id)[^>]*>[\\s\\S]*?</(?:div|span)>`,
        "i",
      );

      const onlyPrompt =
        editingMacroPromptId && editingMacroPromptId !== "__specialist_referred__"
          ? editingMacroPromptId
          : null;
      // Full edit of a macro that has show-if rules: swap the previous
      // inserted block for a fresh render so questions that just appeared
      // or disappeared land in the right place. A single-pill edit stays
      // surgical so the other pills are not rewritten.
      const canReplaceSavedBlock =
        rulesOn &&
        !onlyPrompt &&
        Boolean(existingRun.generatedText) &&
        currentSectionText.includes(existingRun.generatedText);

      if (canReplaceSavedBlock) {
        nextSectionText = currentSectionText.replace(existingRun.generatedText, generatedText);
      } else if (hasPromptSpans) {
        // When the user tapped a SINGLE prompt pill, only that pill may change.
        // Re-rendering every question's span from `answers` would overwrite the
        // other pills with their initial (possibly defaulted-to-first-option)
        // values — e.g. editing Weight would silently reset a blank-in-answers
        // Segment to option[0]. So restrict replacement to the edited prompt.
        const questionsToReplace = onlyPrompt
          ? macro.questions.filter((question) => question.id === onlyPrompt)
          : macro.questions;
        questionsToReplace.forEach((question) => {
          const hidden =
            rulesOn && !onlyPrompt && !isMacroQuestionVisible(question, macro.questions, answers);
          if (hidden) {
            nextSectionText = removeHiddenPromptSpan(nextSectionText, snippetId, question.id);
            return;
          }
          const replacement = renderMacroPromptSpan(
            snippetId,
            question.id,
            formatMacroAnswerValue(answers[question.id]),
          );
          const promptPattern = new RegExp(
            `<span[^>]*data-macro-run-id=["']${snippetId}["'][^>]*data-prompt-id=["']${question.id}["'][^>]*>[\\s\\S]*?</span>`,
            "gi",
          );
          nextSectionText = nextSectionText.replace(promptPattern, replacement);
        });
        if (rulesOn && !onlyPrompt) {
          // A finding left out because it was blank has no pill to restore.
          const pillQuestions = dropOn
            ? macro.questions.filter((question) => !effectiveDropBlank(question, macro.body).drop)
            : macro.questions;
          nextSectionText = insertMissingVisibleMacroSpans(
            nextSectionText,
            snippetId,
            pillQuestions,
            answers,
          );
        }
        // "Remove blank findings": rebuild each finding sentence in place from
        // the macro and the answers. Works on copied notes and notes saved
        // before the setting, where the saved block no longer matches byte
        // for byte. A single-pill edit only rebuilds when that pill is a finding.
        if (dropOn && (!onlyPrompt || effectiveDropBlank(
          macro.questions.find((question) => question.id === onlyPrompt) ?? { id: onlyPrompt },
          macro.body,
        ).drop)) {
          const rebuildAnswers: MacroAnswerMap = onlyPrompt
            ? { ...existingRun.answers, [onlyPrompt]: answers[onlyPrompt] }
            : answers;
          nextSectionText = rebuildDropBlankInHtml(
            nextSectionText,
            snippetId,
            macro.body,
            macro.questions,
            rebuildAnswers,
            (questionId) =>
              renderMacroPromptSpan(snippetId, questionId, formatMacroAnswerValue(rebuildAnswers[questionId])),
          );
        }
      } else if (legacyWrapperPattern.test(currentSectionText)) {
        nextSectionText = currentSectionText.replace(legacyWrapperPattern, generatedText);
      } else {
        // Couldn't locate the original macro output — append fresh.
        nextSectionText = currentSectionText.trim()
          ? `${currentSectionText.trim()}\n${generatedText}`
          : generatedText;
      }

      setSoapSection(selectedEncounter.id, activeSection, nextSectionText);
      // Persist only the edited prompt's answer on a single-pill edit; keep the
      // run's other saved answers untouched so a defaulted value can't overwrite
      // them (matches the surgical span replacement above).
      const onlyPromptAnswer =
        editingMacroPromptId && editingMacroPromptId !== "__specialist_referred__"
          ? editingMacroPromptId
          : null;
      const nextRunAnswers = onlyPromptAnswer
        ? { ...existingRun.answers, [onlyPromptAnswer]: answers[onlyPromptAnswer] }
        : { ...answers };
      updateMacroRun(selectedEncounter.id, existingRun.id, {
        answers: nextRunAnswers,
        generatedText,
      });
      const { added, removed } = reconcileLinkedCharges(
        selectedEncounter.id,
        macroLibraryById,
      );
      // A hand-edited line cannot be rebuilt, so a finding that was left out
      // earlier and now has a value cannot be placed back into it.
      const notPlaced =
        dropOn && !canReplaceSavedBlock && !onlyPrompt
          ? macro.questions.filter(
              (question) =>
                effectiveDropBlank(question, macro.body).drop &&
                formatMacroAnswerValue(answers[question.id]).trim() !== "" &&
                !promptSpanInText(nextSectionText, snippetId, question.id),
            )
          : [];
      setMessage(
        `${sectionLabels[activeSection]} macro updated: ${macro.buttonName}.${formatChargeDelta(added, removed)}${
          notPlaced.length
            ? ` Not added (the line was edited by hand): ${notPlaced.map((question) => question.label).join(", ")}.`
            : ""
        }`,
      );
      return;
    }

    // Prefer cursor-position insertion via the editor's imperative
    // handle so the macro lands wherever the user was typing — not at
    // the end of the section. Strip leading/trailing empty-paragraph
    // wrappers from the macro snippet so insertion at cursor doesn't
    // produce 2–3 blank lines below the macro (the editor's own block
    // boundaries already give us the natural paragraph break).
    const cleanedSnippet = generatedText
      .replace(
        /^(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+/gi,
        "",
      )
      .replace(
        /(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+$/gi,
        "",
      );
    // Insert the macro AT THE CARET (where the user's cursor is in the
    // note), via the editor's insertHtml — captureSelection only ever
    // saves a range that's inside the editor, so this drops the macro at
    // the user's last position in the note and preserves any blank line
    // they made with Enter. Falls back to appending if the editor ref
    // isn't mounted (e.g. a programmatic path). insertHtml emits its own
    // onChange, so the model stays in sync.
    const editor = soapEditorRef.current;
    // Plan macros chain: "Begin Decompression" then a second-region macro
    // should read as one paragraph. A one-paragraph Plan macro is inserted
    // inline (its <p>/<div> wrapper dropped) so it continues the sentence
    // the caret is on, one space after it.
    const inlinePlanSnippet = activeSection === "plan" ? toInlineMacroHtml(cleanedSnippet) : null;
    if (editor && inlinePlanSnippet !== null) {
      editor.insertInlineHtml(inlinePlanSnippet);
    } else if (editor) {
      editor.insertHtml(cleanedSnippet);
    } else {
      appendSoapSection(selectedEncounter.id, activeSection, cleanedSnippet);
    }
    addMacroRun(selectedEncounter.id, {
      id: snippetId,
      section: activeSection,
      macroId: macro.id,
      macroName: macro.buttonName,
      body: macro.body,
      answers: { ...answers },
      generatedText,
    });

    const { added, removed } = reconcileLinkedCharges(
      selectedEncounter.id,
      macroLibraryById,
    );
    setMessage(
      `${sectionLabels[activeSection]} updated from macro: ${macro.buttonName}.${formatChargeDelta(added, removed)}`,
    );
  };

  // Apply the covering treatment plan's regions for this encounter's weekday
  // into the Plan SOAP section (text + charges). Each region is its own
  // Plan-section macro; its "Treatments Performed" answer is pre-filled from
  // the plan, so this reuses the exact macro-run + charge-reconciliation path
  // a manual macro tap would. `replace` clears the Plan section + drops its
  // old macro runs first (used by the SALT button); the auto-apply appends
  // into an empty section.
  // Parse the pasted ChiroTouch Data text and match it to the Objective macros.
  const handleImportPreview = () => {
    const objectiveMacros = macroLibrary.templates.filter(
      (t) => t.section === "objective" && t.active,
    );
    const records = parseChirotouchData(importText);
    setImportCandidates(
      listImportCandidateMacros(records, objectiveMacros).map((m) => ({
        id: m.id,
        name: m.buttonName,
      })),
    );
    setImportPlan(buildImportPlan(records, objectiveMacros, importExcludedMacroIds));
  };

  // Toggle a macro in/out of the import and re-plan (shared questions re-route).
  const toggleImportMacro = (macroId: string) => {
    const next = new Set(importExcludedMacroIds);
    if (next.has(macroId)) next.delete(macroId);
    else next.add(macroId);
    setImportExcludedMacroIds(next);
    const objectiveMacros = macroLibrary.templates.filter(
      (t) => t.section === "objective" && t.active,
    );
    const records = parseChirotouchData(importText);
    setImportPlan(buildImportPlan(records, objectiveMacros, next));
  };

  // Apply the matched import into the Objective section as native macro runs.
  const applyChirotouchImport = () => {
    if (!selectedEncounter || !importPlan) return;
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to import.");
      return;
    }
    const context = buildMacroContext(selectedEncounter.patientId, selectedEncounter.encounterDate);
    const stripBlankWrappers = (html: string) =>
      html
        .replace(
          /^(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+/gi,
          "",
        )
        .replace(
          /(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+$/gi,
          "",
        );
    let applied = 0;
    for (const fill of importPlan.fills) {
      const snippetId = createEncounterMacroRunId();
      const rendered = renderMacroTemplateWithPromptSpans(
        macroLibrary.saltDefaults.dropBlankFindings
          ? applyDropBlankFindings(fill.macro.body, fill.macro.questions, fill.answers)
          : fill.macro.body,
        fill.answers,
        context,
        snippetId,
      );
      const html = stripBlankWrappers(rendered);
      if (!html) continue;
      appendSoapSection(selectedEncounter.id, "objective", html);
      addMacroRun(selectedEncounter.id, {
        id: snippetId,
        section: "objective",
        macroId: fill.macro.id,
        macroName: fill.macro.buttonName,
        body: fill.macro.body,
        answers: { ...fill.answers },
        generatedText: html,
      });
      applied += 1;
    }
    // Anything we couldn't match is appended as labeled text so it's never lost.
    if (importPlan.unmatched.length) {
      const list = importPlan.unmatched
        .map((u) => `${escapeHtml(u.question)} — ${escapeHtml(u.answer)}`)
        .join("<br>");
      appendSoapSection(
        selectedEncounter.id,
        "objective",
        `<p><strong>Unmatched imports (place manually):</strong><br>${list}</p>`,
      );
    }
    const { added, removed } = reconcileLinkedCharges(selectedEncounter.id, macroLibraryById);
    setMessage(
      `Imported ${applied} macro${applied === 1 ? "" : "s"} into Objective` +
        (importPlan.unmatched.length
          ? ` (${importPlan.unmatched.length} unmatched added as text)`
          : "") +
        `.${formatChargeDelta(added, removed)}`,
    );
    setImportOpen(false);
    setImportText("");
    setImportPlan(null);
    setImportCandidates([]);
    setImportExcludedMacroIds(new Set());
  };

  // Patient questionnaire → Objective, through the same macro-run path as a
  // click: each section's answers render its own Objective macro. Only ever
  // appends; asks first when Objective already has text.
  const applyQuestionnaire = async (row: FormRequestRow) => {
    if (!selectedEncounter) return;
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to insert the questionnaire.");
      return;
    }
    const snapshot = row.raw_submission?.snapshot ?? row.snapshot;
    const answers = row.raw_submission?.answers ?? row.answers ?? {};
    const fills = answersToMacroFills(snapshot, answers);
    // The practice's own questions (not from a macro) go in as plain "Question: answer" lines.
    const customHtml = customAnswersHtml(snapshot, answers);
    // Answers connected to the patient file fill only BLANK fields.
    const infoPatient = patients.find((p) => p.id === selectedEncounter.patientId);
    const info = infoPatient ? patientInfoPatch(infoPatient, answersToPatientInfo(snapshot, answers)) : { patch: {}, skipped: [] };
    const infoCount = Object.keys(info.patch).length;
    if (!fills.length && !customHtml && !infoCount) {
      setMessage("That questionnaire has no answers to insert.");
      return;
    }
    const resolved = fills.map((fill) => ({
      fill,
      macro:
        macroLibraryById.get(fill.macroId) ??
        (fill.section === "subjective" ? findMacroByName(fill.macroName, macroLibrary.templates, "subjective") : findSectionMacro({ macroName: fill.macroName }, macroLibrary.templates)),
    }));
    const lost = resolved.filter((r) => !r.macro).map((r) => r.fill.macroName);
    const existingText = (selectedEncounter.soap.objective ?? "").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
    const repeats = resolved
      .filter((r) => r.macro && selectedEncounter.macroRuns.some((run) => run.section === (r.fill.section ?? "objective") && run.macroId === r.macro!.id))
      .map((r) => r.macro!.buttonName);
    if (existingText || repeats.length) {
      const ok = (await appConfirm(`Objective already has text${repeats.length ? ` (including ${repeats.join(", ")})` : ""}.\n\n` +
                "Add the questionnaire answers BELOW it? Nothing already in the note is changed or removed."));
      if (!ok) return;
    }
    const context = buildMacroContext(selectedEncounter.patientId, selectedEncounter.encounterDate);
    let applied = 0;
    for (const { fill, macro } of resolved) {
      if (!macro) continue;
      const snippetId = createEncounterMacroRunId();
      const html = macroLibrary.saltDefaults.dropBlankFindings
        ? renderMacroTemplateWithPromptSpans(
            applyDropBlankFindings(macro.body, macro.questions, fill.answers),
            fill.answers,
            context,
            snippetId,
          )
        : renderMacroTemplateWithPromptSpans(macro.body, fill.answers, context, snippetId);
      if (!html.trim()) continue;
      const soapSection = fill.section ?? "objective";
      appendSoapSection(selectedEncounter.id, soapSection, html);
      addMacroRun(selectedEncounter.id, {
        id: snippetId,
        section: soapSection,
        macroId: macro.id,
        macroName: macro.buttonName,
        body: macro.body,
        answers: { ...fill.answers },
        generatedText: html,
      });
      applied += 1;
    }
    if (customHtml) appendSoapSection(selectedEncounter.id, "objective", customHtml);
    if (infoCount) updatePatientRecordById(selectedEncounter.patientId, info.patch as UpdatePatientRecordPatch);
    const fieldName = (f: string) => PATIENT_INFO_FIELDS.find((x) => x.value === f)?.label ?? f;
    const { added, removed } = reconcileLinkedCharges(selectedEncounter.id, macroLibraryById);
    setActiveSection("objective");
    const res = await manageFormRequest(row.id, "inserted", selectedEncounter.id);
    refreshFormRequests();
    logActivity({
      category: "notes",
      action: "form.inserted",
      summary: `Inserted ${row.form_name} into Objective (${selectedEncounter.encounterDate})`,
      patientId: selectedEncounter.patientId,
      patientName: selectedEncounter.patientName,
    });
    setMessage(
      `Questionnaire inserted into Objective: ${applied} macro${applied === 1 ? "" : "s"}${customHtml ? " + your own questions" : ""}.` +
        (infoCount ? ` Patient file: filled ${Object.keys(info.patch).map(fieldName).join(", ")}.` : "") +
        (info.skipped.length ? ` Not changed (already on file or unreadable): ${info.skipped.map(fieldName).join(", ")}.` : "") +
        (lost.length ? ` Not found in your Objective macros: ${lost.join(", ")}.` : "") +
        (res.ok ? "" : " (Couldn't mark it reviewed — it may show again; dismiss it from the patient file.)") +
        formatChargeDelta(added, removed),
    );
  };

  /**
   * Render a treatment plan's Plan-section snippets for one encounter date:
   * macro HTML plus the answers that drive its linked charges, in Plan macro
   * order, with the decompression weight stepped for this visit. Shared by
   * applyTreatmentPlan (the open note) and the bulk fill, so both produce
   * exactly the same P section and charges.
   */
  const buildPlanSnippets = (
    coverage: NonNullable<ReturnType<typeof resolvePlanCoverage>>,
    patientId: string,
    decompVisitIndex: number,
    encounterDate?: string,
  ): Array<{ snippetId: string; macro: MacroTemplate; answers: MacroAnswerMap; html: string }> => {
    const context = buildMacroContext(patientId, encounterDate);
    const stripBlankWrappers = (html: string) =>
      html
        .replace(
          /^(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+/gi,
          "",
        )
        .replace(
          /(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+$/gi,
          "",
        );
    const prepared: Array<{
      snippetId: string;
      macro: MacroTemplate;
      answers: MacroAnswerMap;
      html: string;
    }> = [];
    // Fill in the order the Plan macros are listed (Head, Cervical, …,
    // Exercises, Spinal Decompression) — the same order shown in the Treatment
    // Plan Settings box — regardless of the order regions were checked. Uses the
    // folder-grouped macro order so it matches what the user sees. Anything not
    // found sorts to the end.
    const planMacroOrder = new Map(
      groupMacrosByFolder(macroLibrary.templates.filter((t) => t.section === "plan"))
        .flatMap((group) => group.macros)
        .map((macro, index) => [macro.id, index]),
    );
    const orderedRegions = [...coverage.regions].sort((a, b) => {
      const ai = planMacroOrder.has(a.macroId)
        ? (planMacroOrder.get(a.macroId) as number)
        : Number.MAX_SAFE_INTEGER;
      const bi = planMacroOrder.has(b.macroId)
        ? (planMacroOrder.get(b.macroId) as number)
        : Number.MAX_SAFE_INTEGER;
      return ai - bi;
    });
    // Spinal Decompression weight progression: compute this encounter's stepped
    // weight from how many prior covered decompression visits the patient has,
    // so it pre-fills the note (editable there). One config per plan.
    const decompConfig = coverage.plan.decompression;
    const decompRegion = orderedRegions.find((r) => {
      const m = macroLibraryById.get(r.macroId);
      return m ? isDecompressionMacroName(m.buttonName) : false;
    });
    let decompWeight: number | null = null;
    if (decompConfig && decompRegion) {
      // Decompression applies to every encounter in range, so this visit's
      // 0-based progression index is how many of the patient's prior encounters
      // fall inside the plan range before this one.
      decompWeight = computeDecompressionWeight(decompConfig, decompVisitIndex);
    }
    for (const region of orderedRegions) {
      const macro = macroLibraryById.get(region.macroId);
      if (!macro || !macro.active) continue;
      // Same treatments on both sides → one Bilateral (plural) line.
      // Different left/right lists → two singular lines. A leftover
      // Left/Right pick from single-list mode is never written onto a
      // both-sides or plural line.
      const fillGroups = planRegionFillGroups(region, macro.questions);
      for (const group of fillGroups) {
      const answers: MacroAnswerMap = { ...group.answers };
      // Fill the decompression macro's OWN Weight / Cycles input fields (the
      // pills in its body) rather than appending a separate line: set the
      // computed stepped weight and the configured cycles as answers so they
      // render into the [[weight]] / [[cycles]] prompt spans, still editable.
      if (decompRegion && region.macroId === decompRegion.macroId) {
        const weightQ = macro.questions.find((q) => /weight/i.test(q.label));
        const cyclesQ = macro.questions.find((q) => /cycle/i.test(q.label));
        if (weightQ && decompWeight != null) {
          answers[weightQ.id] = [String(Math.round(decompWeight * 100) / 100)];
        }
        if (cyclesQ && decompConfig?.cycles?.trim()) {
          answers[cyclesQ.id] = [decompConfig.cycles.trim()];
        }
      }
      const snippetId = createEncounterMacroRunId();
      const rendered = renderMacroTemplateWithPromptSpans(
        macro.body,
        answers,
        context,
        snippetId,
      );
      const html = stripBlankWrappers(
        group.isBilateral
          ? group.writeBilateralWord
            ? pluralizeRegionInHtml(rendered, macro.buttonName)
            : removeEmptyPromptSpan(
                pluralizeRegionInHtml(rendered, macro.buttonName),
                group.lateralityQuestionId ?? "",
              )
          : rendered,
      );
      if (!html) continue;
      prepared.push({ snippetId, macro, answers, html });
      }
    }
    return prepared;
  };

  const applyTreatmentPlan = (options?: { silent?: boolean }) => {
    if (!selectedEncounter) return 0;
    if (selectedEncounter.signed) {
      if (!options?.silent) {
        setMessage("Encounter is closed. Reopen it to apply the treatment plan.");
      }
      return 0;
    }
    const coverage = treatmentPlanCoverage;
    if (!coverage) return 0;
    const prepared = buildPlanSnippets(
      coverage,
      selectedEncounter.patientId,
      decompressionVisitIndexFor(
        coverage.plan,
        selectedEncounter.patientId,
        selectedEncounter.encounterDate,
      ),
      selectedEncounter.encounterDate,
    );
    if (!prepared.length) {
      if (!options?.silent) {
        setMessage("No treatment regions are configured for this day.");
      }
      return 0;
    }
    prepared.forEach(({ snippetId, macro, answers, html }, index) => {
      appendSoapSection(selectedEncounter.id, "plan", html, {
        inlineWithPrevious: index > 0 && isDecompressionMacroName(macro.buttonName) && isDecompressionMacroName(prepared[index - 1].macro.buttonName),
      });
      addMacroRun(selectedEncounter.id, {
        id: snippetId,
        section: "plan",
        macroId: macro.id,
        macroName: macro.buttonName,
        body: macro.body,
        answers: { ...answers },
        generatedText: html,
      });
    });
    const { added, removed } = reconcileLinkedCharges(
      selectedEncounter.id,
      macroLibraryById,
    );
    if (!options?.silent) {
      setMessage(
        `Applied ${WEEKDAY_NAMES[coverage.weekday]} treatment plan: ${prepared.length} region${prepared.length === 1 ? "" : "s"}.${formatChargeDelta(added, removed)}`,
      );
    }
    return prepared.length;
  };

  // Manual SALT button for the Plan section. Confirms before replacing when
  // the Plan section already has content and the setting requires it.
  // ── Fill rest of treatment plan ───────────────────────────────────────
  //
  // From a finished treatment note (the SOURCE), create notes for the rest of
  // the patient's treatment plan in one go:
  //   • only appointments that are Checked In (the patient came, note not done;
  //     Checked Out means the note was already finished, Canceled never happened)
  //   • after the source date, up to the plan's end date
  //   • never where a note already exists
  //   • S, O, A copied from the source note
  //   • P and its charges from the treatment plan for that weekday — the same
  //     builder applyTreatmentPlan uses. Charges are never copied from the source.
  // Notes are left open for review. Nothing existing is changed or deleted.
  type KnownNote = (typeof encountersByNewest)[number];

  const usDateToIso = (us: string): string => {
    const m = us.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? `${m[3]}-${m[1]}-${m[2]}` : "";
  };

  // Merge in-memory notes with the cloud's copy for this patient, so "already
  // has a note" never depends on how far the full table has hydrated.
  const loadKnownNotesForPatient = async (patientId: string): Promise<KnownNote[] | null> => {
    const { fetchEncounterNotesForPatient } = await import("@/lib/encounter-notes-cloud");
    const cloud = await fetchEncounterNotesForPatient(patientId);
    if (!cloud) return null;
    const byId = new Map<string, KnownNote>();
    for (const note of cloud) byId.set(note.id, note);
    for (const note of encountersByNewest) {
      if (note.patientId === patientId) byId.set(note.id, note);
    }
    return Array.from(byId.values());
  };

  const findNoteForAppointment = (
    notes: KnownNote[],
    appointment: { id: string; appointmentType: string },
    dateUs: string,
  ): KnownNote | undefined =>
    notes.find((n) => n.appointmentId === appointment.id) ??
    notes.find(
      (n) =>
        n.encounterDate === dateUs &&
        n.appointmentType.toLowerCase() === appointment.appointmentType.toLowerCase(),
    ) ??
    notes.find((n) => n.encounterDate === dateUs);

  const buildFillRows = (
    source: KnownNote,
    plan: TreatmentPlan,
    knownNotes: KnownNote[],
  ): FillRow[] => {
    const sourceIso = usDateToIso(source.encounterDate);
    const endIso = usDateToIso(plan.endDate);
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const claimedDayType = new Set<string>();
    return scheduleAppointments
      .filter((a) => a.patientId === source.patientId && a.date > sourceIso && a.date <= endIso)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
      .map((a): FillRow => {
        const dateUs = toUsDate(a.date);
        const weekdayIndex = parseUsDate(dateUs)?.getDay() ?? 0;
        const base = {
          appointmentId: a.id,
          dateIso: a.date,
          dateUs,
          weekday: WEEKDAY_NAMES[weekdayIndex],
          time: formatTimeLabel(a.startTime),
          appointmentType: a.appointmentType,
          statusLabel: formatAppointmentStatusLabel(a.status),
        };
        const skip = (reason: string, skipKind: FillRow["skipKind"] = "other"): FillRow => ({
          ...base,
          action: "skip",
          reason,
          selected: false,
          skipKind,
        });
        // Closed notes, Checked Out visits that still have a note, and anything
        // on/before the open note are never touched (src/lib/fill-plan-rules.ts).
        const existing = findNoteForAppointment(knownNotes, a, dateUs);
        const decision = decideFillVisit({
          dateIso: a.date,
          sourceIso,
          todayIso,
          status: a.status,
          note: existing ? { signed: Boolean(existing.signed) } : null,
        });
        if (!decision) return skip("On or before this note", "other");
        if (decision.action === "skip") return skip(decision.reason, decision.kind);
        if (decision.action === "refresh" && existing) {
          return { ...skip("Already has an open note", "other"), existingNoteId: existing.id };
        }
        const dayTypeKey = `${a.date}|${a.appointmentType.toLowerCase()}`;
        if (claimedDayType.has(dayTypeKey)) return skip("Second visit of this type the same day");
        claimedDayType.add(dayTypeKey);
        if (!resolvePlanCoverage(source.patientId, dateUs)) {
          return skip(`No treatment plan set for ${base.weekday}s`);
        }
        if (FILL_OPTIONAL_TYPE.test(a.appointmentType)) {
          return { ...base, action: "optional", reason: "Exam visit — tick to fill anyway", selected: false };
        }
        // Past checked-in visit with no note: asked about separately.
        const past = decision.action === "fillPast";
        return { ...base, action: "fill", reason: past ? "Past visit — asked separately" : "Will fill", selected: !past, past };
      });
  };

  // Mirrors the charge reconciler: a snippet yields a charge when a picked
  // answer on a charge-linked question maps to a procedure code. Checked
  // up front because reconcileLinkedCharges applies on the next render.
  const snippetsProduceCharges = (
    snippets: Array<{ macro: MacroTemplate; answers: MacroAnswerMap }>,
  ): boolean =>
    snippets.some(({ macro, answers }) =>
      macro.questions.some((q) => {
        if (!q.linksCharges || !q.optionCharges) return false;
        const answer = answers[q.id];
        const picks = Array.isArray(answer) ? answer : answer ? [answer] : [];
        return picks.some((pick) => {
          const link = q.optionCharges?.[pick];
          return Boolean(link?.procedureCode && link?.name);
        });
      }),
    );

  // After filling, ask the cloud whether every new note landed — and for the
  // ones closed, that the note is closed and its appointment is Checked Out.
  // If an appointment status didn't make it (its local save path can fail
  // when browser storage is full), push that one row straight to the cloud.
  const confirmFillSaved = async (
    createdIds: string[],
    closed: Array<{ encounterId: string; appointmentId: string }>,
    summary: string,
  ) => {
    const { fetchEncounterNotesByIds } = await import("@/lib/encounter-notes-cloud");
    const { fetchAppointmentsByIds, upsertAppointmentToTable } = await import("@/lib/appointments-cloud");
    const closedIds = new Set(closed.map((c) => c.encounterId));
    let notesOk = 0;
    let apptsOk = 0;
    let retriedAppts = false;
    let retriedNotes = false;
    for (const waitMs of [4000, 6000, 10000, 20000]) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      const notes = await fetchEncounterNotesByIds(createdIds);
      const appts = closed.length ? await fetchAppointmentsByIds(closed.map((c) => c.appointmentId)) : [];
      if (!notes || !appts) continue;
      notesOk = notes.filter((n) => !closedIds.has(n.id) || n.signed).length;
      const checkedOut = new Set(appts.filter((a) => a.status === "Check Out").map((a) => a.id));
      apptsOk = closed.filter((c) => checkedOut.has(c.appointmentId)).length;
      if (notesOk >= createdIds.length && apptsOk >= closed.length) {
        setMessage(`${summary} All saved to the cloud ✓`);
        return;
      }
      // A note that's missing in the cloud, or there but not closed, is
      // re-sent from this page's copy once (the close can be lost by a failed
      // or superseded autosave, which is how Checked Out visits kept an open
      // note).
      if (!retriedNotes && notesOk < createdIds.length) {
        retriedNotes = true;
        const okIds = new Set(notes.filter((n) => !closedIds.has(n.id) || n.signed).map((n) => n.id));
        const missing = createdIds.filter((id) => !okIds.has(id));
        if (missing.length) await resaveEncountersToCloud(missing);
      }
      if (!retriedAppts && notesOk >= createdIds.length && apptsOk < closed.length) {
        retriedAppts = true;
        for (const c of closed) {
          if (checkedOut.has(c.appointmentId)) continue;
          const local = scheduleAppointments.find((a) => a.id === c.appointmentId);
          if (!local) continue;
          try {
            await upsertAppointmentToTable({ ...local, status: "Check Out" });
          } catch {
            // Reported by the upsert itself; the final message below says so.
          }
        }
      }
    }
    setMessage(
      `${summary} Only ${notesOk} of ${createdIds.length} notes${closed.length ? ` and ${apptsOk} of ${closed.length} check-outs` : ""} confirmed in the cloud so far. Keep this page open and press Save Encounters.`,
    );
  };

  // One tap: fill every remaining Checked In visit in the plan from the open
  // note, then Close + Check Out each one. No preview by design — the user
  // reopens any note that needs an edit. All the safety checks still run.
  const fillTreatmentPlan = async () => {
    if (!selectedEncounter || fillBusy) return;
    const source = selectedEncounter;
    const plan = findActivePlanForDate(source.patientId, source.encounterDate);
    if (!plan) {
      setMessage("No active treatment plan covers this note's date, so there's nothing to fill.");
      return;
    }
    const hasSoa = (["subjective", "objective", "assessment"] as const).some(
      (section) => source.soap[section].trim().length > 0,
    );
    if (!hasSoa) {
      setMessage("This note has no Subjective, Objective or Assessment to copy yet.");
      return;
    }
    setFillBusy(true);
    setMessage("Checking for existing notes…");
    try {
      // Decide "already has a note" against the cloud, never the half-loaded
      // in-memory table. Refuse if the cloud can't be asked.
      const known = await loadKnownNotesForPatient(source.patientId);
      if (!known) {
        setMessage("Couldn't reach the cloud to check for existing notes. Nothing was changed — try again in a moment.");
        return;
      }
      const rows = buildFillRows(source, plan, known);
      const upcoming = rows.filter((row) => row.action === "fill" && !row.past);
      const pastRows = rows.filter((row) => row.action === "fill" && row.past);
      const examSkipped = rows.filter((row) => row.action === "optional").map((row) => row.dateUs);
      const hadNote = rows.filter((row) => row.skipKind === "past").length;
      const doneCount = rows.filter((row) => row.skipKind === "done").length;
      const refreshable = rows.filter((row) => row.existingNoteId);
      // ONE prompt that lists exactly what will be filled (upcoming and past
      // checked-in visits with no note). Cancel changes nothing.
      const prompt = fillPromptText({
        upcomingDatesUs: upcoming.map((row) => row.dateUs),
        pastDatesUs: pastRows.map((row) => row.dateUs),
      });
      if (prompt.kind === "nothing" && !refreshable.length) {
        setMessage(
          `Nothing to fill — no Checked In visits without a note after ${source.encounterDate} in this plan` +
            `${doneCount ? ` (skipped ${doneCount} already checked out/closed)` : ""}.`,
        );
        await askFillConfirm({ title: prompt.title });
        return;
      }
      const toFill = [...pastRows, ...upcoming].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
      if (
        prompt.kind === "confirm" &&
        !(await askFillConfirm({
          title: prompt.title,
          lines: prompt.lines,
          confirmLabel: "Fill",
          cancelLabel: "Cancel",
        }))
      ) {
        setMessage("Fill Treatment Plan canceled. Nothing was changed.");
        return;
      }

      const planStartT = parseUsDate(plan.startDate)?.getTime() ?? -Infinity;
      const planEndT = parseUsDate(plan.endDate)?.getTime() ?? Infinity;
      const createdIds: string[] = [];
      const closedPairs: Array<{ encounterId: string; appointmentId: string }> = [];
      const leftOpenNoCharges: string[] = [];

      for (const row of toFill) {
        const appointment = scheduleAppointments.find((a) => a.id === row.appointmentId);
        if (!appointment) continue;
        if (appointment.status === "Canceled" || appointment.status === "No Show") continue;
        if (findNoteForAppointment(known, appointment, row.dateUs)) continue;
        const coverage = resolvePlanCoverage(source.patientId, row.dateUs);
        if (!coverage) continue;

        const newId = createEncounter({
          patientId: source.patientId,
          patientName: source.patientName,
          provider: appointment.provider || source.provider || officeSettings.doctorName || "Provider",
          appointmentType: appointment.appointmentType,
          encounterDate: row.dateUs,
          appointmentId: appointment.id,
        });
        if (!newId) continue;

        // S, O, A from the source, macro runs re-keyed so each copy stays editable.
        for (const section of ["subjective", "objective", "assessment"] as const) {
          const sourceText = source.soap[section].trim();
          if (!sourceText) continue;
          const { html, idMap } = rewriteMacroRunIds(sourceText);
          setSoapSection(newId, section, html);
          idMap.forEach((newRunId, oldRunId) => {
            const run = source.macroRuns.find((entry) => entry.id === oldRunId);
            if (!run) return;
            addMacroRun(newId, {
              id: newRunId,
              section,
              macroId: run.macroId,
              macroName: run.macroName,
              body: run.body,
              answers: { ...run.answers },
              generatedText: run.generatedText.replace(
                new RegExp(`data-macro-run-id=["']${oldRunId}["']`, "g"),
                `data-macro-run-id="${newRunId}"`,
              ),
            });
          });
        }

        // P and charges from the plan; decompression steps per visit, counting
        // the notes this fill has already created.
        const targetT = parseUsDate(row.dateUs)?.getTime() ?? 0;
        const priorInRange = known.filter((n) => {
          const t = parseUsDate(n.encounterDate)?.getTime();
          return t != null && t >= planStartT && t <= planEndT && t < targetT;
        }).length;
        const snippets = buildPlanSnippets(coverage, source.patientId, priorInRange + createdIds.length, row.dateUs);
        for (const [index, { snippetId, macro, answers, html }] of snippets.entries()) {
          appendSoapSection(newId, "plan", html, {
            inlineWithPrevious: index > 0 && isDecompressionMacroName(macro.buttonName) && isDecompressionMacroName(snippets[index - 1].macro.buttonName),
          });
          addMacroRun(newId, {
            id: snippetId,
            section: "plan",
            macroId: macro.id,
            macroName: macro.buttonName,
            body: macro.body,
            answers: { ...answers },
            generatedText: html,
          });
        }
        reconcileLinkedCharges(newId, macroLibraryById);
        createdIds.push(newId);

        // Same rule as the Close + Check Out button, which asks before closing
        // a note with no charges: never close those silently.
        if (snippetsProduceCharges(snippets)) {
          setSigned(newId, true);
          updateAppointment(appointment.id, (current) => ({ ...current, status: "Check Out" }));
          closedPairs.push({ encounterId: newId, appointmentId: appointment.id });
        } else {
          leftOpenNoCharges.push(row.dateUs);
        }
      }

      // A three-month plan is usually filled once from the first visit, and
      // then the findings change at a re-exam. Re-running the fill from that
      // re-exam has to be able to bring the later notes up to date — they all
      // "already have a note", so without this the new findings stop at the
      // re-exam and every later visit still reads like the old one.
      let refreshed = 0;
      let refreshBlocked = 0;
      if (refreshable.length > 0) {
        // Only OPEN notes, dated today or later, on Checked In visits after this
        // note — closed notes and checked-out days are never offered.
        const proceed = (await appConfirm(`${refreshable.length} upcoming visit${refreshable.length === 1 ? "" : "s"} (${fillDateSpan(refreshable.map((row) => row.dateUs))}) already ${
                    refreshable.length === 1 ? "has an open note" : "have open notes"
                  }.\n\n` +
                    "Replace their Subjective, Objective and Assessment with this note's, so they read like today's findings?\n\n" +
                    "Their Plan and charges are left exactly as they are. Closed notes and checked-out visits are not changed."));
        if (proceed) {
          for (const row of refreshable) {
            const target = encountersByNewest.find((entry) => entry.id === row.existingNoteId);
            // Re-check at write time: a note closed since the check is left alone.
            if (target?.signed) continue;
            if (!target) {
              // Only in the cloud, not on this device — editing it here would
              // silently do nothing, so say so instead.
              refreshBlocked += 1;
              continue;
            }
            for (const section of ["subjective", "objective", "assessment"] as const) {
              // Drop the old runs for this section first, or the Inserted
              // Macro Inputs list keeps pills that no longer exist in the text.
              target.macroRuns
                .filter((run) => run.section === section)
                .forEach((run) => removeMacroRun(target.id, run.id));
              const sourceText = source.soap[section].trim();
              if (!sourceText) {
                setSoapSection(target.id, section, "");
                continue;
              }
              const { html, idMap } = rewriteMacroRunIds(sourceText);
              setSoapSection(target.id, section, html);
              idMap.forEach((newRunId, oldRunId) => {
                const run = source.macroRuns.find((entry) => entry.id === oldRunId);
                if (!run) return;
                addMacroRun(target.id, {
                  id: newRunId,
                  section,
                  macroId: run.macroId,
                  macroName: run.macroName,
                  body: run.body,
                  answers: { ...run.answers },
                  generatedText: run.generatedText.replace(
                    new RegExp(`data-macro-run-id=["']${oldRunId}["']`, "g"),
                    `data-macro-run-id="${newRunId}"`,
                  ),
                });
              });
            }
            refreshed += 1;
          }
        }
      }

      const extras = [
        examSkipped.length ? `skipped exam visits ${examSkipped.join(", ")}` : "",
        refreshed ? `updated ${refreshed} existing note${refreshed === 1 ? "" : "s"}` : "",
        refreshBlocked
          ? `couldn't update ${refreshBlocked} not loaded on this device — open the patient's encounters and run it again`
          : "",
        doneCount ? `skipped ${doneCount} already checked out/closed` : "",
        hadNote ? `left ${hadNote} past visit${hadNote === 1 ? "" : "s"} with a note alone` : "",
        leftOpenNoCharges.length
          ? `left ${leftOpenNoCharges.join(", ")} open (no plan charges)`
          : "",
      ].filter(Boolean);
      const extraText = extras.length ? ` (${extras.join("; ")})` : "";

      if (!createdIds.length) {
        setMessage(
          refreshed
            ? `Updated ${refreshed} existing note${refreshed === 1 ? "" : "s"} from ${source.encounterDate}${extraText}.`
            : `Nothing to fill — no Checked In visits without a note after ${source.encounterDate} in this plan${extraText}.`,
        );
        return;
      }
      const n = createdIds.length;
      const summary = `Filled ${n} note${n === 1 ? "" : "s"} from ${source.encounterDate} and closed + checked out ${closedPairs.length}${extraText}.`;
      setMessage(`${summary} Saving to the cloud…`);
      void confirmFillSaved(createdIds, closedPairs, summary);
    } finally {
      setFillBusy(false);
    }
  };

  // Auto-apply the treatment plan into the Plan section when a fresh encounter
  // is opened whose date falls inside an active plan. Only fills an EMPTY Plan
  // section (never clobbers existing notes). When prior-encounter auto-salt is
  // on and the plan is not set to win, the salt owns the Plan section instead.
  useEffect(() => {
    if (!selectedEncounter) return;
    if (selectedEncounter.signed) return;
    if (!treatmentPlanCoverage) return;
    if (autoAppliedPlanRef.current === selectedEncounter.id) return;
    // Never overwrite existing Plan text.
    if (selectedEncounter.soap.plan.trim().length > 0) {
      autoAppliedPlanRef.current = selectedEncounter.id;
      return;
    }
    // Prior-encounter salt owns the Plan section only when it's enabled AND
    // the plan is not configured to override it.
    if (autoSalt && !treatmentPlanSettings.planOverridesSalt) {
      autoAppliedPlanRef.current = selectedEncounter.id;
      return;
    }
    autoAppliedPlanRef.current = selectedEncounter.id;
    applyTreatmentPlan();
    // applyTreatmentPlan is a stable-enough inline closure; re-running only
    // when the encounter/coverage/toggle identity changes is intentional.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedEncounter,
    treatmentPlanCoverage,
    autoSalt,
    treatmentPlanSettings.planOverridesSalt,
  ]);

  // The case's dates, read the way Quick Glance reads them, for a macro Date
  // prompt's Fill From. Read-only: nothing here is saved.
  const buildMacroDateContext = (): MacroDateContext => {
    const patient = selectedPatient;
    const matrix = patient?.matrix as Record<string, unknown> | undefined;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const patientAppointments = patient
      ? scheduleAppointments.filter((a) => a.patientId === patient.id)
      : [];
    return {
      visitDate: selectedEncounter?.encounterDate ?? "",
      dateOfInjury: patient?.dateOfLoss ?? "",
      initialExam: patient
        ? resolveInitialExamDate(
            text(matrix?.initialExam),
            patientAppointments,
            encountersByNewest.filter((e) => e.patientId === patient.id),
          ).date
        : "",
      // Same rule as Quick Glance: a role that cannot see Additional Details gets no Discharge date.
      discharge:
        patient && !workspaceSectionHidden("additionalDetails")
          ? patientDischargeInfo(
              { id: patient.id, fullName: patient.fullName, matrix: { discharge: text(matrix?.discharge) } },
              dischargeIndex,
            ).date
          : "",
      rbSent: text(matrix?.rbSent),
      redReqSigned: text(matrix?.redReqSigned),
      xrayReferrals: patient?.xrayReferrals,
      mriReferrals: patient?.mriReferrals,
      specialistReferrals: patient?.specialistReferrals,
      legacyReviewed: { xray: text(matrix?.xrayReviewed), mri: text(matrix?.mriReviewed) },
    };
  };

  const handleRunMacroClick = (macro: MacroTemplate) => {
    if (!selectedEncounter) {
      setMessage("Select an encounter first.");
      return;
    }
    const needsSpecialistPicker = /\{\{\s*SPECIALIST_REFERRED\s*\}\}/.test(macro.body);
    if (!macro.questions.length && !needsSpecialistPicker) {
      applyMacroTemplate(macro, {});
      return;
    }
    const initialAnswers: MacroAnswerMap = {};
    macro.questions.forEach((question) => {
      if (question.multiSelect) {
        initialAnswers[question.id] = [];
        return;
      }
      initialAnswers[question.id] = question.options[0] ?? "";
    });
    // Date prompts with a Fill From start with that case date (still editable).
    Object.assign(initialAnswers, macroDatePrefills(macro.questions, buildMacroDateContext()));
    // Region checkboxes start from the same X-Ray / MRI referral as the date.
    Object.assign(initialAnswers, macroRegionPrefills(macro.questions, buildMacroDateContext()));
    if (needsSpecialistPicker) {
      initialAnswers.__specialist_referred__ = specialistContactNames[0] ?? "";
    }
    setEditingMacroRunId(null);
    setRunMacroAnswers(initialAnswers);
    setRunMacroId(macro.id);
  };

  const handleEditExistingMacroRun = (
    run: EncounterMacroRunRecord,
    onlyPromptId: string | null = null,
  ) => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to edit macro answers.");
      return;
    }
    const macro = macroLibrary.templates.find((entry) => entry.id === run.macroId);
    if (!macro || !macro.active) {
      setMessage("This macro is unavailable. It may have been removed or deactivated.");
      return;
    }
    const initialAnswers: MacroAnswerMap = {};
    macro.questions.forEach((question) => {
      const savedValue = run.answers[question.id];
      if (question.multiSelect) {
        if (Array.isArray(savedValue)) {
          initialAnswers[question.id] = savedValue;
        } else if (typeof savedValue === "string" && savedValue.trim()) {
          initialAnswers[question.id] = [savedValue.trim()];
        } else {
          initialAnswers[question.id] = [];
        }
        return;
      }
      if (Array.isArray(savedValue)) {
        initialAnswers[question.id] = savedValue[0] ?? question.options[0] ?? "";
        return;
      }
      initialAnswers[question.id] = savedValue ?? question.options[0] ?? "";
    });
    if (/\{\{\s*SPECIALIST_REFERRED\s*\}\}/.test(macro.body)) {
      const saved = run.answers.__specialist_referred__;
      initialAnswers.__specialist_referred__ = (typeof saved === "string" ? saved : "") || specialistContactNames[0] || "";
    }
    setEditingMacroRunId(run.id);
    setEditingMacroPromptId(onlyPromptId);
    setRunMacroAnswers(initialAnswers);
    setRunMacroId(macro.id);
  };

  const handleSoapEditorElementClick = (target: HTMLElement) => {
    if (!selectedEncounter) {
      return;
    }
    const wrapper = target.closest("[data-macro-run-id]") as HTMLElement | null;
    if (!wrapper) {
      return;
    }
    const runId = wrapper.getAttribute("data-macro-run-id");
    if (!runId) {
      return;
    }
    const matchingRun = selectedEncounter.macroRuns.find((entry) => entry.id === runId);
    if (!matchingRun) {
      return;
    }
    // New format: tapping a single prompt span opens an inline edit for just
    // that question. Legacy wrappers (no data-prompt-id) fall back to the
    // full-macro picker.
    const promptId = wrapper.getAttribute("data-prompt-id");
    handleEditExistingMacroRun(matchingRun, promptId);
  };

  // When the user edits the decompression macro in a note (weight, cycles, or
  // program), offer to carry that change forward to the rest of the plan by
  // updating the plan's decompression defaults — so they don't have to spin up
  // a new treatment plan. Weight only prompts when LOWERED (sets the new cap).
  // Saying Yes changes the plan's decompression settings AND rebuilds the Plan
  // of already-open later notes that still read exactly what the plan
  // prefilled (src/lib/plan-carry-forward.ts). Notes edited by hand, closed
  // notes, checked-out visits and anything on/before this note never change.
  const maybeCarryForwardDecompression = async (
    macro: MacroTemplate,
    newAnswers: MacroAnswerMap,
    editingRun: EncounterMacroRunRecord | null,
  ) => {
    if (!editingRun || !selectedEncounter) return;
    if (!isDecompressionMacroName(macro.buttonName)) return;
    const coverage = treatmentPlanCoverage;
    const dc = coverage?.plan.decompression;
    if (!coverage || !dc) return;

    // Only consider the field the user actually edited. On a single-pill edit
    // the OTHER answers in `newAnswers` are just the run's initial values (some
    // defaulted), so checking them would fire spurious prompts (e.g. a Weight
    // edit asking to change the Segment). null = full-macro edit → check all.
    const onlyPrompt =
      editingMacroPromptId && editingMacroPromptId !== "__specialist_referred__"
        ? editingMacroPromptId
        : null;
    const edited = (questionId: string | undefined) =>
      Boolean(questionId) && (!onlyPrompt || onlyPrompt === questionId);

    const weightQ = macro.questions.find((q) => /weight/i.test(q.label));
    const cyclesQ = macro.questions.find((q) => /cycle/i.test(q.label));
    const treatmentsQ =
      macro.questions.find((q) => q.linksCharges) ??
      macro.questions.find((q) => (q.options?.length ?? 0) > 0);
    const optionQs = macro.questions.filter(
      (q) => (q.options?.length ?? 0) > 0 && q.id !== treatmentsQ?.id,
    );
    const programQ = optionQs.find((q) => /program/i.test(q.label)) ?? optionQs[0];

    // Open later notes in this plan whose Plan the change may rebuild.
    const patientId = selectedEncounter.patientId;
    const currentIso = usDateToIso(selectedEncounter.encounterDate);
    const openCandidates = encountersByNewest
      .filter((note) => note.patientId === patientId && note.id !== selectedEncounter.id && !note.signed)
      .flatMap((note) => {
        const noteCoverage = resolvePlanCoverage(patientId, note.encounterDate);
        if (!noteCoverage || noteCoverage.plan.id !== coverage.plan.id) return [];
        const appointment =
          (note.appointmentId ? scheduleAppointments.find((a) => a.id === note.appointmentId) : undefined) ??
          scheduleAppointments.find(
            (a) =>
              a.patientId === patientId &&
              toUsDate(a.date) === note.encounterDate &&
              a.appointmentType === note.appointmentType,
          );
        const decompIndex = decompressionVisitIndexFor(noteCoverage.plan, patientId, note.encounterDate);
        const decision = decideOpenNoteUpdate({
          dateIso: usDateToIso(note.encounterDate),
          currentIso,
          signed: Boolean(note.signed),
          appointmentStatus: appointment?.status ?? null,
          planHtml: note.soap.plan,
          prefilledPlanHtml: buildPlanSnippets(noteCoverage, patientId, decompIndex, note.encounterDate)
            .map((snippet) => snippet.html)
            .join(""),
        });
        return decision ? [{ note, weekday: noteCoverage.weekday, decompIndex, decision }] : [];
      })
      .sort((a, b) => usDateToIso(a.note.encounterDate).localeCompare(usDateToIso(b.note.encounterDate)));
    const toUpdate = openCandidates.filter((c) => c.decision === "update");
    const CARRY_FORWARD_NOTE = carryForwardNoteText(
      toUpdate.map((c) => c.note.encounterDate),
      openCandidates.filter((c) => c.decision === "edited").map((c) => c.note.encounterDate),
    );

    const nextUpdates: Partial<DecompressionProgression> = {};
    let regionUpdate: WeekdayRegion | undefined;

    // Weight — when changed from this visit's computed value (raised OR
    // lowered), offer to hold/set it as the plan's cap going forward.
    if (weightQ && edited(weightQ.id)) {
      const newWeightStr = formatMacroAnswerValue(newAnswers[weightQ.id]).trim();
      const newWeight = Number(newWeightStr);
      if (newWeightStr && Number.isFinite(newWeight)) {
        const idx = decompressionVisitIndexFor(
          coverage.plan,
          selectedEncounter.patientId,
          selectedEncounter.encounterDate,
        );
        const formulaWeight = computeDecompressionWeight(dc, idx);
        if (
          formulaWeight != null &&
          newWeight !== formulaWeight &&
          (await appConfirm(`Hold the decompression weight at ${newWeightStr} lbs for the rest of this plan?${CARRY_FORWARD_NOTE}`))
        ) {
          nextUpdates.maxWeight = newWeightStr;
        }
      }
    }
    // Cycles — carry forward when changed.
    if (cyclesQ && edited(cyclesQ.id)) {
      const newCycles = formatMacroAnswerValue(newAnswers[cyclesQ.id]).trim();
      if (
        newCycles &&
        newCycles !== (dc.cycles ?? "").trim() &&
        (await appConfirm(`Use ${newCycles} cycles for the rest of this plan?${CARRY_FORWARD_NOTE}`))
      ) {
        nextUpdates.cycles = newCycles;
      }
    }
    // Segment (Disc Level) + Program — carry forward when changed. Both live on
    // the decompression region; build one combined region update.
    const baseRegion: WeekdayRegion = dc.region ?? { macroId: macro.id, treatments: [] };
    let nextRegion: WeekdayRegion = { ...baseRegion, macroId: macro.id };
    let regionChanged = false;
    const asArray = (raw: MacroAnswerValue | undefined): string[] =>
      Array.isArray(raw) ? raw : typeof raw === "string" && raw ? [raw] : [];

    if (treatmentsQ && edited(treatmentsQ.id)) {
      const newSeg = asArray(newAnswers[treatmentsQ.id]);
      const curSeg = baseRegion.treatments ?? [];
      if (
        newSeg.length &&
        newSeg.join("|") !== curSeg.join("|") &&
        (await appConfirm(`Set ${treatmentsQ.label} to ${newSeg.join(", ")} for the rest of this plan?${CARRY_FORWARD_NOTE}`))
      ) {
        nextRegion = { ...nextRegion, treatments: newSeg };
        regionChanged = true;
      }
    }
    if (programQ && edited(programQ.id)) {
      const newProgram = asArray(newAnswers[programQ.id]);
      const curProgram = baseRegion.answers?.[programQ.id] ?? [];
      if (
        newProgram.length &&
        newProgram.join("|") !== curProgram.join("|") &&
        (await appConfirm(`Set ${programQ.label} to ${newProgram.join(", ")} for the rest of this plan?${CARRY_FORWARD_NOTE}`))
      ) {
        nextRegion = {
          ...nextRegion,
          answers: { ...(nextRegion.answers ?? {}), [programQ.id]: newProgram },
        };
        regionChanged = true;
      }
    }
    if (regionChanged) regionUpdate = nextRegion;

    if (Object.keys(nextUpdates).length || regionUpdate) {
      const nextDecompression = {
        ...dc,
        ...nextUpdates,
        ...(regionUpdate ? { region: regionUpdate } : {}),
      };
      updatePlan(patientId, coverage.plan.id, { decompression: nextDecompression });
      // Rebuild the untouched open notes' Plan from the UPDATED plan (the
      // plan state above applies on the next render, so use it directly).
      const nextPlan: TreatmentPlan = { ...coverage.plan, decompression: nextDecompression };
      let updated = 0;
      for (const { note, weekday, decompIndex } of toUpdate) {
        const snippets = buildPlanSnippets(
          { plan: nextPlan, weekday, regions: planRegionsForWeekday(nextPlan, weekday) },
          patientId,
          decompIndex,
          note.encounterDate,
        );
        if (!snippets.length) continue;
        note.macroRuns
          .filter((run) => run.section === "plan")
          .forEach((run) => removeMacroRun(note.id, run.id));
        setSoapSection(note.id, "plan", "");
        for (const [index, { snippetId, macro, answers, html }] of snippets.entries()) {
          appendSoapSection(note.id, "plan", html, {
            inlineWithPrevious: index > 0 && isDecompressionMacroName(macro.buttonName) && isDecompressionMacroName(snippets[index - 1].macro.buttonName),
          });
          addMacroRun(note.id, {
            id: snippetId,
            section: "plan",
            macroId: macro.id,
            macroName: macro.buttonName,
            body: macro.body,
            answers: { ...answers },
            generatedText: html,
          });
        }
        reconcileLinkedCharges(note.id, macroLibraryById);
        updated += 1;
      }
      if (updated) {
        setMessage(
          `Updated the treatment plan and ${updated} open note${updated === 1 ? "" : "s"} (${toUpdate
            .map((c) => c.note.encounterDate.slice(0, 5))
            .join(", ")}).`,
        );
      }
    }
  };

  const handleConfirmMacroRun = () => {
    if (!runMacro) {
      return;
    }
    applyMacroTemplate(runMacro, runMacroAnswers, editingMacroRun);
    maybeCarryForwardDecompression(runMacro, runMacroAnswers, editingMacroRun);
    setRunMacroId(null);
    setEditingMacroRunId(null);
    setEditingMacroPromptId(null);
    setRunMacroAnswers({});
  };

  const handleCopyActiveSectionFromSelected = async () => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to copy prior SOAP text.");
      return;
    }
    if (!saltSourceEncounter) {
      setMessage("Select a prior encounter first.");
      return;
    }
    let sourceText = saltSourceEncounter.soap[activeSection].trim();
    if (!sourceText) {
      setMessage(`No ${sectionLabels[activeSection]} text found in selected prior encounter.`);
      return;
    }
    // Optional office setting: when the target is a regular visit and the
    // source is an exam (NP or Re-Exam), trim Objective to the kept sections
    // and normalize that trimmed HTML. A Re-Exam or New Patient target is a
    // plain copy — no trim, no spacing normalizer, no blockquote unwrap.
    // Copy Objective from an NP onto a Re-Exam can still leave out History.
    const npTrimSetting = macroLibrary.saltDefaults.npObjectiveTrim;
    const sourceType = saltSourceEncounter.appointmentType ?? "";
    const targetType = selectedEncounter.appointmentType ?? "";
    const trimObjective =
      activeSection === "objective" &&
      !!npTrimSetting &&
      shouldTrimExamObjective(sourceType, targetType, npTrimSetting);
    if (trimObjective) {
      const trimmed = trimNpObjective(sourceText, npTrimSetting);
      if (trimmed) sourceText = trimmed;
    } else if (
      activeSection === "objective" &&
      npTrimSetting?.enabled &&
      npTrimSetting.copyLeavesOutHistory &&
      isNewPatientExamType(sourceType)
    ) {
      const withoutHistory = dropNpHistory(sourceText);
      if (withoutHistory) sourceText = withoutHistory;
    }
    const currentText = selectedEncounter.soap[activeSection].trim();
    if (currentText && currentText !== sourceText) {
      const confirmed = (await appConfirm(`Replace current ${sectionLabels[activeSection]} text with the selected prior encounter note?`));
      if (!confirmed) {
        return;
      }
    }
    // Clear this section's existing macro runs FIRST. Copying only
    // replaced the section text, leaving the old runs behind in
    // macroRuns — so the charge reconciler saw a stale mix of old + new
    // macros and their linked charges reconciled unpredictably (the
    // "sometimes charges disappear" bug). Removing them means reconcile
    // below sees exactly the copied section's macros, so the charges end
    // up matching the copied note.
    for (const oldRun of selectedEncounter.macroRuns) {
      if (oldRun.section === activeSection) {
        removeMacroRun(selectedEncounter.id, oldRun.id);
      }
    }
    // Re-key every macro-run id reference in the source HTML (covers both
    // the new per-prompt span format and the legacy single-wrapper format),
    // then carry the underlying macro runs over so taps still re-open the
    // picker on the destination encounter.
    const rewritten = rewriteMacroRunIds(sourceText);
    // Only rewrite spacing when this copy was trimmed (exam → regular visit).
    // Re-exam → re-exam (and any other full copy) must stay byte-for-byte
    // the source, aside from re-keyed macro ids.
    const rewrittenText =
      trimObjective ? normalizeCarriedObjective(rewritten.html) : rewritten.html;
    const idMap = rewritten.idMap;
    setSoapSection(selectedEncounter.id, activeSection, rewrittenText);
    let copiedRunCount = 0;
    idMap.forEach((newId, oldId) => {
      const sourceRun = saltSourceEncounter.macroRuns.find((entry) => entry.id === oldId);
      if (!sourceRun) {
        return;
      }
      addMacroRun(selectedEncounter.id, {
        id: newId,
        section: activeSection,
        macroId: sourceRun.macroId,
        macroName: sourceRun.macroName,
        body: sourceRun.body,
        answers: { ...sourceRun.answers },
        generatedText: sourceRun.generatedText.replace(
          new RegExp(`data-macro-run-id=["']${oldId}["']`, "g"),
          `data-macro-run-id="${newId}"`,
        ),
      });
      copiedRunCount += 1;
    });
    const macroSuffix = copiedRunCount > 0 ? ` (with ${copiedRunCount} editable macro${copiedRunCount === 1 ? "" : "s"})` : "";
    // Reconcile charges after copying macro runs so linked-charge options on
    // the copied runs get their encounter charges adopted (from salted charges
    // matching the same CPT) or added fresh.
    const { added, removed } = reconcileLinkedCharges(
      selectedEncounter.id,
      macroLibraryById,
    );
    setMessage(
      `Copied ${sectionLabels[activeSection]} from ${saltSourceEncounter.encounterDate}${macroSuffix}.${formatChargeDelta(added, removed)}`,
    );
  };

  const handleCopyAllSoapFromSelected = async () => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to copy prior SOAP text.");
      return;
    }
    if (!saltSourceEncounter) {
      setMessage("Select a prior encounter first.");
      return;
    }
    // When a treatment plan owns this encounter's Plan section, salt the
    // S/O/A over but keep the P as the established plan.
    const protectPlan = planWins;
    const targetSections = protectPlan
      ? encounterSections.filter((section) => section !== "plan")
      : encounterSections;
    const sectionsWithText = targetSections.filter(
      (section) => saltSourceEncounter.soap[section].trim().length > 0,
    );
    if (sectionsWithText.length === 0) {
      setMessage(`No SOAP text found on ${saltSourceEncounter.encounterDate}.`);
      return;
    }
    const hasExistingText = sectionsWithText.some(
      (section) => selectedEncounter.soap[section].trim().length > 0,
    );
    if (hasExistingText) {
      const confirmed = (await appConfirm(protectPlan
                ? `Replace the Subjective / Objective / Assessment sections with the notes from ${saltSourceEncounter.encounterDate}? The Plan section stays as this patient's treatment plan.`
                : `Replace ALL current SOAP sections with the notes from ${saltSourceEncounter.encounterDate}?`));
      if (!confirmed) {
        return;
      }
    }
    let totalSections = 0;
    let totalMacros = 0;
    const npTrimSetting = macroLibrary.saltDefaults.npObjectiveTrim;
    const sourceType = saltSourceEncounter.appointmentType ?? "";
    const targetType = selectedEncounter.appointmentType ?? "";
    const trimObjective =
      !!npTrimSetting && shouldTrimExamObjective(sourceType, targetType, npTrimSetting);
    // Same tick as Copy Objective: from a New Patient exam, leave out History
    // and start at the first body-region exam. Do not run the spacing
    // normalizer — a Re-Exam target must not get bold/spacing rewrites.
    const leaveOutHistory =
      !trimObjective &&
      !!npTrimSetting?.enabled &&
      npTrimSetting.copyLeavesOutHistory &&
      isNewPatientExamType(sourceType);
    sectionsWithText.forEach((section) => {
      let sourceText = saltSourceEncounter.soap[section].trim();
      if (section === "objective" && trimObjective) {
        const trimmed = trimNpObjective(sourceText, npTrimSetting);
        if (trimmed) sourceText = trimmed;
      } else if (section === "objective" && leaveOutHistory) {
        const withoutHistory = dropNpHistory(sourceText);
        if (withoutHistory) sourceText = withoutHistory;
      }
      const rewritten = rewriteMacroRunIds(sourceText);
      const rewrittenText =
        section === "objective" && trimObjective
          ? normalizeCarriedObjective(rewritten.html)
          : rewritten.html;
      const idMap = rewritten.idMap;
      setSoapSection(selectedEncounter.id, section, rewrittenText);
      idMap.forEach((newId, oldId) => {
        const sourceRun = saltSourceEncounter.macroRuns.find((entry) => entry.id === oldId);
        if (!sourceRun) {
          return;
        }
        addMacroRun(selectedEncounter.id, {
          id: newId,
          section,
          macroId: sourceRun.macroId,
          macroName: sourceRun.macroName,
          body: sourceRun.body,
          answers: { ...sourceRun.answers },
          generatedText: sourceRun.generatedText.replace(
            new RegExp(`data-macro-run-id=["']${oldId}["']`, "g"),
            `data-macro-run-id="${newId}"`,
          ),
        });
        totalMacros += 1;
      });
      totalSections += 1;
    });
    const macroSuffix = totalMacros > 0 ? ` (with ${totalMacros} editable macro${totalMacros === 1 ? "" : "s"})` : "";
    const { added, removed } = reconcileLinkedCharges(
      selectedEncounter.id,
      macroLibraryById,
    );
    // Make sure the protected Plan section actually holds the treatment plan:
    // if it's still empty, establish it now (charges reconcile inside).
    if (protectPlan && selectedEncounter.soap.plan.trim().length === 0) {
      applyTreatmentPlan({ silent: true });
    }
    setMessage(
      protectPlan
        ? `Copied ${totalSections} S/O/A section${totalSections === 1 ? "" : "s"} from ${saltSourceEncounter.encounterDate}${macroSuffix}; kept the Plan as the treatment plan.${formatChargeDelta(added, removed)}`
        : `Copied ${totalSections} SOAP section${totalSections === 1 ? "" : "s"} from ${saltSourceEncounter.encounterDate}${macroSuffix}.${formatChargeDelta(added, removed)}`,
    );
  };

  const handleCopyChargesFromSelected = async () => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to copy prior charges.");
      return;
    }
    if (!saltSourceEncounter) {
      setMessage("Select a prior encounter first.");
      return;
    }
    if (saltSourceEncounter.charges.length === 0) {
      setMessage(`No charges found on ${saltSourceEncounter.encounterDate}.`);
      return;
    }
    if (selectedEncounter.charges.length > 0) {
      const confirmed = (await appConfirm(`Append ${saltSourceEncounter.charges.length} charge(s) from ${saltSourceEncounter.encounterDate} to this encounter? Existing charges will be kept.`));
      if (!confirmed) {
        return;
      }
    }
    const copiedCount = addChargesBulk(
      selectedEncounter.id,
      saltSourceEncounter.charges.map((charge) => ({
        treatmentMacroId: charge.treatmentMacroId,
        name: charge.name,
        procedureCode: charge.procedureCode,
        unitPrice: copiedChargePrice(charge, saltSourceEncounter.encounterDate, selectedEncounter.encounterDate),
        units: charge.units,
      })),
    );
    // After bulk-copying charges, reconcile so any of them whose CPT matches
    // a picked macro-option get tagged with linkedMacroRunId (adopted).
    // Without this, later option removals wouldn't clean them up.
    reconcileLinkedCharges(selectedEncounter.id, macroLibraryById);
    setMessage(
      `Copied ${copiedCount} charge${copiedCount === 1 ? "" : "s"} from ${saltSourceEncounter.encounterDate}.`,
    );
  };

  const handleDeleteEncounter = async () => {
    if (!selectedEncounter) {
      return;
    }
    const chargeCount = selectedEncounter.charges.length;
    const chargeWarning =
      chargeCount > 0
        ? `\n\nThis will also remove ${chargeCount} charge${chargeCount === 1 ? "" : ""} attached to this encounter so billing stays in sync.`
        : "";
    const confirmed = (await appConfirm(`Delete encounter for ${livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients)} on ${selectedEncounter.encounterDate}?${chargeWarning}`));
    if (!confirmed) {
      return;
    }
    // deleteEncounter also reverts Check Out → Check In (and syncs to the
    // cloud). This local call updates the list immediately; it will not
    // touch Canceled or No Show.
    if (linkedAppointmentForStatus) {
      applyCheckInIfCheckedOut(linkedAppointmentForStatus.id);
    }
    // Charges live inside EncounterNoteRecord.charges[], so deleting the
    // encounter naturally removes all attached charges in one shot.
    deleteEncounter(selectedEncounter.id);
    setMessage(
      chargeCount > 0
        ? `Encounter deleted (${chargeCount} charge${chargeCount === 1 ? "" : "s"} removed). Appointment set back to Check In.`
        : "Encounter deleted. Appointment set back to Check In.",
    );
  };

  // Jump to the patient's previous or next non-cancelled appointment
  // (same chronological list for both directions). Opens its encounter
  // if one exists, otherwise starts one — so the user can tap through
  // visits without hunting the "+ Enc." row in the appointments list.
  const previousAppointment = selectedEncounter
    ? findAdjacentAppointment(allPatientAppointments, selectedEncounter, "prev", toUsDate)
    : null;
  const nextAppointment = selectedEncounter
    ? findAdjacentAppointment(allPatientAppointments, selectedEncounter, "next", toUsDate)
    : null;
  const handleGoToAdjacentEncounter = (direction: "next" | "prev") => {
    if (!selectedEncounter) return;
    const target = findAdjacentAppointment(
      allPatientAppointments,
      selectedEncounter,
      direction,
      toUsDate,
    );
    if (!target) {
      const navigable = listNavigableAppointments(allPatientAppointments);
      setMessage(
        navigable.length === 0
          ? "No appointments found for this patient."
          : direction === "next"
            ? "No later appointment for this patient."
            : "No earlier appointment for this patient.",
      );
      return;
    }
    const dateUs = toUsDate(target.date);
    // Open an existing encounter for that appointment if there is one.
    const existing =
      encountersByNewest.find(
        (e) =>
          e.patientId === target.patientId &&
          e.encounterDate === dateUs &&
          e.appointmentType.toLowerCase() === target.appointmentType.toLowerCase(),
      ) ??
      encountersByNewest.find(
        (e) => e.patientId === target.patientId && e.encounterDate === dateUs,
      );
    if (existing) {
      // Heal the durable link if this encounter never got an appointmentId
      // (e.g. an older encounter), so it can't orphan into "Encounter Only".
      if (!existing.appointmentId) {
        updateEncounter(existing.id, { appointmentId: target.id });
      }
      if (!existing.signed) applyCheckInIfCheckedOut(target.id);
      setSelectedEncounterId(existing.id);
      setMessage(`Opened ${dateUs} — ${target.appointmentType || "visit"}.`);
      return;
    }
    const newId = createEncounter({
      patientId: target.patientId,
      patientName: target.patientName,
      provider: officeSettings.doctorName || "Provider",
      appointmentType: target.appointmentType || "Follow-Up",
      encounterDate: dateUs,
      // Durable link to the appointment so date/type edits never orphan it.
      appointmentId: target.id,
    });
    if (newId) {
      setSelectedEncounterId(newId);
      setMessage(`Started ${dateUs} — ${target.appointmentType || "visit"}.`);
    }
  };

  const addChargeFromTreatment = async (treatmentMacroId: string) => {
    if (!selectedEncounter) {
      return;
    }
    if (selectedEncounter.signed) {
      setMessage("Encounter is closed. Reopen it to add charges.");
      return;
    }
    const treatment = activeTreatments.find((entry) => entry.id === treatmentMacroId);
    if (!treatment) {
      setMessage("Treatment not found.");
      return;
    }
    const chargeInput = {
      treatmentMacroId: treatment.id,
      name: treatment.name,
      procedureCode: treatment.procedureCode,
      // Priced by this visit's date of service (Price Schedules), not today.
      unitPrice: priceFor(treatment.id, selectedEncounter.encounterDate, billingMacros, priceSchedules) ?? treatment.unitPrice,
      units: treatment.defaultUnits,
    };
    // First attempt without bumping — detect duplicate
    const result = addCharge(selectedEncounter.id, chargeInput);
    if (result === "duplicate") {
      if ((await appConfirm(`"${treatment.name}" is already added. Add another unit?`))) {
        addCharge(selectedEncounter.id, chargeInput, { bumpIfDuplicate: true });
        setMessage(`Added unit to "${treatment.name}".`);
      }
      return;
    }
    setMessage(result === "added" ? "Treatment added to encounter charges." : "Unable to add treatment.");
  };

  const encounterChargeTotal = useMemo(() => {
    if (!selectedEncounter) {
      return 0;
    }
    return selectedEncounter.charges.reduce((sum, entry) => sum + entry.unitPrice * entry.units, 0);
  }, [selectedEncounter]);

  /**
   * Charges sorted by unit price descending so the most expensive codes
   * always surface at the top. Stable tiebreaker on name so equally-priced
   * entries keep a predictable order across renders. The underlying
   * `selectedEncounter.charges` array itself is left alone — sort happens
   * at display time only, so reconciliation / addCharge append logic
   * stays simple.
   */
  const sortedSelectedCharges = useMemo(() => {
    if (!selectedEncounter) return [];
    return [...selectedEncounter.charges].sort(
      (a, b) => b.unitPrice - a.unitPrice || a.name.localeCompare(b.name),
    );
  }, [selectedEncounter]);

  const sortedSaltSourceCharges = useMemo(() => {
    if (!saltSourceEncounter) return [];
    return [...saltSourceEncounter.charges].sort(
      (a, b) => b.unitPrice - a.unitPrice || a.name.localeCompare(b.name),
    );
  }, [saltSourceEncounter]);

  const setSoapPrintSelectionForCurrentPatient = (encounterIds: string[]) => {
    if (!filteredEncounterPatientId) {
      return;
    }
    setPrintSelectionByPatient((current) => ({
      ...current,
      [filteredEncounterPatientId]: encounterIds,
    }));
  };

  const toggleSoapPrintEncounter = (encounterId: string) => {
    if (!filteredEncounterPatientId) {
      return;
    }
    const currentSelection = selectedSoapPrintEncounterIds;
    const nextSelection = currentSelection.includes(encounterId)
      ? currentSelection.filter((entry) => entry !== encounterId)
      : [...currentSelection, encounterId];
    setSoapPrintSelectionForCurrentPatient(nextSelection);
  };

  const handlePrintSelectedSoapNotes = () => {
    if (!filteredEncounterPatientId || !filteredEncounterListByOldest.length) {
      setMessage("Type a patient name and select at least one encounter first.");
      return;
    }
    if (!selectedSoapPrintEncounterIds.length) {
      setMessage("Select at least one encounter to print.");
      return;
    }
    const selectedSet = new Set(selectedSoapPrintEncounterIds);
    const patientRecord = patients.find((p) => p.id === filteredEncounterPatientId);
    const { firstName: pFirst, lastName: pLast } = getNames(patientRecord?.fullName ?? filteredEncounterPatientName);
    const dol = toUsDate(patientRecord?.dateOfLoss ?? "");
    const dolMatch = dol.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const caseNum = dolMatch
      ? `${dolMatch[1]}${dolMatch[2]}${dolMatch[3].slice(-2)}${pLast.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2)}${pFirst.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2)}`
      : "";
    const nameStr = [pLast, pFirst].filter(Boolean).join(", ");
    const soapTitle = [caseNum, nameStr].filter(Boolean).join(" ");
    const printableHtml = buildSoapPrintHtml({
      officeName: officeSettings.officeName,
      officeAddress: officeSettings.address,
      officePhone: officeSettings.phone,
      officeFax: officeSettings.fax,
      officeEmail: officeSettings.email,
      logoDataUrl: officeSettings.logoDataUrl,
      patientName: livePatientName(filteredEncounterPatientId, filteredEncounterPatientName, patients),
      documentTitle: soapTitle ? `${soapTitle} - SOAP Notes` : undefined,
      encounters: filteredEncounterListByOldest
        .filter((entry) => selectedSet.has(entry.id))
        .map((entry) => ({
          id: entry.id,
          encounterDate: entry.encounterDate,
          provider: entry.provider,
          appointmentType: entry.appointmentType,
          signed: entry.signed,
          soap: entry.soap,
        })),
    });
    const opened = printHtmlWithIframeFallback(printableHtml);
    if (opened) logNotePrinted(filteredEncounterPatientId);
    if (!opened) {
      setMessage("Could not open print view. Check popup/browser settings and try again.");
      return;
    }
    setMessage("SOAP print view opened in oldest-to-newest order. Use Save as PDF in the print dialog.");
  };

  return (
    <div className="space-y-5">
      {checkoutNoteDialog}
      {fillConfirmDialog}
      {message && <p className="text-sm font-semibold text-[var(--brand-primary)]">{message}</p>}

      <AppointmentsOverview
        appointments={scheduleAppointments}
        encounters={encountersByNewest}
        patients={patients}
        officeSettings={officeSettings}
        appointmentTypes={appointmentTypes}
        onCreateEncounter={(appointmentId, patientId, patientName, appointmentType, date) => {
          // Gate: only allow encounter creation when the source appointment is
          // currently Checked In (or already Checked Out, which means the
          // encounter was started earlier and we're re-opening). This keeps
          // No Show / Canceled / Reschedule appointments from accidentally
          // getting paired with a chartable visit.
          const sourceAppointment = scheduleAppointments.find((entry) => entry.id === appointmentId);
          if (sourceAppointment && sourceAppointment.status !== "Check In" && sourceAppointment.status !== "Check Out") {
            setMessage(
              `Cannot start encounter — patient must be Checked In first (current status: ${formatAppointmentStatusLabel(sourceAppointment.status)}).`,
            );
            return;
          }
          const provider = officeSettings.doctorName || "Provider";
          const newId = createEncounter({
            patientId,
            patientName,
            provider,
            appointmentType,
            encounterDate: date,
            appointmentId,
          });
          if (!newId) return;
          const createdNow = !encountersByNewest.some((entry) => entry.id === newId);
          const saltNote = createdNow ? applySaltToNewEncounter(newId, patientId, date, undefined, appointmentType) : "";
          setEncounterSearch(livePatientName(patientId, patientName, patients));
          setSelectedEncounterId(newId);
          setMessage(createdNow ? `Encounter created for ${date}.${saltNote}` : `Opened ${date}.`);
        }}
        onOpenEncounter={(encounterId, patientName) => {
          setEncounterSearch(liveNameForEncounter(encounterId, patientName));
          setSelectedEncounterId(encounterId);
          const note = encountersByNewest.find((entry) => entry.id === encounterId);
          if (note && !note.signed && note.appointmentId) {
            applyCheckInIfCheckedOut(note.appointmentId);
          }
        }}
        onStatusChange={(appointmentId, nextStatus) => {
          const apply = () => {
            updateAppointment(appointmentId, (current) => ({ ...current, status: nextStatus }));
            setMessage(`Appointment status updated to ${formatAppointmentStatusLabel(nextStatus)}.`);
          };
          const target = scheduleAppointments.find((entry) => entry.id === appointmentId);
          if (target && nextStatus === "Check Out") {
            void guardCheckout({
              appointment: target,
              notes: encountersByNewest,
              checkOut: apply,
              closeNote: (noteId) => setSignedAndConfirm(noteId, true),
              onMessage: setMessage,
            });
            return;
          }
          apply();
        }}
        onCloseNote={closeNoteOnly}
      />

      <section className="grid gap-4 xl:grid-cols-[minmax(360px,420px)_1fr]">
        <aside className="space-y-4">
          <article className="panel-card p-4">
            <div className="flex flex-wrap items-end gap-2">
              <label className="relative grid flex-1 gap-1">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Patient</span>
                <input
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onBlur={() => {
                    // Small delay so a click on a suggestion registers
                    // before the dropdown disappears.
                    window.setTimeout(() => setShowPatientSuggestions(false), 150);
                  }}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setEncounterSearch(nextValue);
                    setShowPatientSuggestions(true);
                    // Editing the text clears the "committed" patient
                    // selection — otherwise the encounter list would
                    // stick to the previously picked patient while
                    // the user retyped a different name.
                    if (selectedPatientIdForList) {
                      const lockedName =
                        patients.find((p) => p.id === selectedPatientIdForList)?.fullName ?? "";
                      if (nextValue.trim().toLowerCase() !== lockedName.trim().toLowerCase()) {
                        setSelectedPatientIdForList(null);
                        setSelectedEncounterId(null);
                      }
                    }
                  }}
                  onFocus={() => setShowPatientSuggestions(true)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    // Enter commits the top match (if any). If the
                    // search field already exactly matches a patient's
                    // fullName, commit that one directly.
                    const typed = encounterSearch.trim().toLowerCase();
                    const exact = patients.find(
                      (p) => !p.deleted && p.fullName.toLowerCase() === typed,
                    );
                    const target = exact ?? patientSearchMatches[0] ?? null;
                    if (!target) return;
                    setEncounterSearch(target.fullName);
                    setSelectedPatientIdForList(target.id);
                    setSelectedEncounterId(null);
                    setShowPatientSuggestions(false);
                  }}
                  placeholder="Type patient name, then click or press Enter..."
                  value={encounterSearch}
                />
                {showPatientSuggestions && patientSearchMatches.length > 0 && (
                  <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 overflow-auto rounded-xl border border-[var(--line-soft)] bg-white shadow-lg">
                    {patientSearchMatches.map((candidate) => (
                      <li key={`encounter-patient-suggestion-${candidate.id}`}>
                        <button
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--bg-soft)]"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            setEncounterSearch(candidate.fullName);
                            setSelectedPatientIdForList(candidate.id);
                            setSelectedEncounterId(null);
                            setShowPatientSuggestions(false);
                          }}
                          type="button"
                        >
                          <span className="font-semibold">{candidate.fullName}</span>
                          {candidate.dateOfLoss && (
                            <span className="text-xs text-[var(--text-muted)]">
                              DOI {toUsDate(candidate.dateOfLoss)}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </label>
              <label className="grid gap-1">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Status</span>
                <select
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onChange={(event) => setStatusFilter(event.target.value as "all" | "open" | "closed")}
                  value={statusFilter}
                >
                  <option value="all">All</option>
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                  </select>
              </label>
            </div>

            {!normalizeLookupText(encounterSearch) ? (
              <p className="mt-3 text-sm text-[var(--text-muted)]">Type a patient name to load encounters.</p>
            ) : !selectedPatientIdForList ? (
              <p className="mt-3 text-sm text-[var(--text-muted)]">
                Click a patient from the dropdown (or press Enter) to load their encounters.
              </p>
            ) : filteredEncounterList.length === 0 && allPatientAppointments.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--text-muted)]">No encounters or appointments found.</p>
            ) : (
              <>
                {/* ── Unified Appointments + Encounters ── */}
                {filteredEncounterPatientId && allPatientAppointments.length > 0 && (
                  <div className="mt-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Appointments
                      </h4>
                      <div className="flex items-center gap-2">
                        <label className="flex cursor-pointer items-center gap-1 text-[10px] font-semibold select-none text-[var(--text-muted)]">
                          <input
                            type="checkbox"
                            className="accent-[var(--brand-primary)]"
                            checked={hideCompleted}
                            onChange={(e) => setHideCompleted(e.target.checked)}
                          />
                          Hide completed
                        </label>
                      </div>
                    </div>
                    <div className="mt-1.5 overflow-x-auto rounded-xl border border-[var(--line-soft)]">
                      <table className="min-w-full border-collapse text-sm">
                        <thead>
                          <tr className="bg-[var(--bg-soft)] text-left">
                            <th className="w-6 px-1 py-1"></th>
                            <th className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                              {/* One tap flips date order; the choice is saved for this page. */}
                              <button
                                type="button"
                                onClick={toggleAptDateSort}
                                className="inline-flex items-center gap-0.5 uppercase tracking-wide hover:text-[var(--text-main)]"
                                title={`Date: ${aptDateSort === "newest" ? "newest first" : "oldest first"}. Tap to flip.`}
                                aria-label={`Sort by date, currently ${aptDateSort === "newest" ? "newest first" : "oldest first"}. Tap to flip.`}
                              >
                                Date
                                <span aria-hidden className="text-[11px] leading-none">{aptDateSort === "newest" ? "↓" : "↑"}</span>
                              </button>
                            </th>
                            <th className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Type</th>
                            <th className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Status</th>
                            <th className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Enc.</th>
                            <th className="w-6 px-1 py-1"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {patientAppointments.map((apt) => {
                            const dateUs = (() => {
                              const [y, m, d] = apt.date.split("-");
                              return `${m}/${d}/${y}`;
                            })();
                            // Weekday label under the date — uses Date in
                            // local time. Constructed from numeric parts to
                            // avoid the UTC parse drift that can shift the
                            // displayed weekday by one day in early-morning
                            // timezones.
                            const weekdayLabel = (() => {
                              const [y, m, d] = apt.date.split("-").map(Number);
                              if (!y || !m || !d) return "";
                              const dt = new Date(y, m - 1, d);
                              return Number.isNaN(dt.getTime())
                                ? ""
                                : dt.toLocaleDateString("en-US", { weekday: "short" });
                            })();
                            // Status badge color follows the appointment
                            // type so a Re-Exam Checked In looks visually
                            // different from an Office Visit Checked In.
                            // Falls back to a neutral grey if the type
                            // isn't in the library.
                            const aptTypeConfig = appointmentTypes.find(
                              (t) => t.name.toLowerCase() === apt.appointmentType.toLowerCase(),
                            );
                            const aptTypeColor = aptTypeConfig?.color ?? "#94a6b8";
                            const statusFgColor = getContrastTextColor(aptTypeColor);
                            const statusBgColor = withAlpha(aptTypeColor, 0.85);
                            // Match encounter by patient + date + type first; fall back
                            // to date-only if this is the only appointment on that day.
                            const linkedByType = encountersByNewest.find(
                              (e) =>
                                e.patientId === apt.patientId &&
                                e.encounterDate === dateUs &&
                                e.appointmentType.toLowerCase() === apt.appointmentType.toLowerCase(),
                            );
                            const linkedByDate = encountersByNewest.find(
                              (e) => e.patientId === apt.patientId && e.encounterDate === dateUs,
                            );
                            const sameDayAptCount = patientAppointments.filter((a) => a.date === apt.date).length;
                            const linked = linkedByType ?? (sameDayAptCount === 1 ? linkedByDate : null);
                            const canStart = apt.status !== "Canceled" && apt.status !== "No Show";
                            const isLinkedToSelected = linkedAppointmentForStatus?.id === apt.id;
                            const printChecked = linked ? selectedSoapPrintEncounterIds.includes(linked.id) : false;
                            // Smart word-wrap: break long type names at the midpoint
                            const typeWords = apt.appointmentType.split(" ");
                            const typeLine1 = typeWords.length >= 4
                              ? typeWords.slice(0, Math.ceil(typeWords.length / 2)).join(" ")
                              : apt.appointmentType;
                            const typeLine2 = typeWords.length >= 4
                              ? typeWords.slice(Math.ceil(typeWords.length / 2)).join(" ")
                              : null;
                            return (
                              <tr
                                key={apt.id}
                                className={`border-t border-[var(--line-soft)] ${
                                  isLinkedToSelected
                                    ? "bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)]"
                                    : ""
                                }`}
                              >
                                <td className="px-1 py-1.5 text-center">
                                  {linked && (
                                    <input
                                      checked={printChecked}
                                      className="accent-[var(--brand-primary)]"
                                      onChange={() => toggleSoapPrintEncounter(linked.id)}
                                      onClick={(e) => e.stopPropagation()}
                                      type="checkbox"
                                    />
                                  )}
                                </td>
                                <td className="px-2 py-1.5 text-xs leading-tight tabular-nums">
                                  <div>{dateUs}</div>
                                  {weekdayLabel && (
                                    <div className="text-[10px] font-normal text-[var(--text-muted)]">
                                      {weekdayLabel}
                                    </div>
                                  )}
                                </td>
                                <td className="px-2 py-1.5 text-xs leading-tight">
                                  {aptTypeEditId === apt.id ? (
                                    (() => {
                                      // Look up the patient on this row so the
                                      // type list filters out cash-only / PI-
                                      // only types appropriately. Falls back to
                                      // showing all types if we can't find a
                                      // matching record (defensive — shouldn't
                                      // happen since the row came from this
                                      // patient's appointments).
                                      const rowPatient = patients.find((p) => p.id === apt.patientId);
                                      const filtered = filterAppointmentTypesForPatient(
                                        appointmentTypes,
                                        Boolean(rowPatient?.isCashPatient),
                                      );
                                      const hasCurrent = filtered.some(
                                        (t) => t.name.toLowerCase() === apt.appointmentType.toLowerCase(),
                                      );
                                      return (
                                        <select
                                          autoFocus
                                          className="rounded-md border border-[var(--line-soft)] bg-white px-1 py-0.5 text-xs"
                                          onBlur={() => setAptTypeEditId(null)}
                                          onChange={(event) => {
                                            const nextType = event.target.value;
                                            if (nextType && nextType !== apt.appointmentType) {
                                              const matched = appointmentTypes.find(
                                                (t) => t.name.toLowerCase() === nextType.toLowerCase(),
                                              );
                                              updateAppointment(apt.id, (current) => ({
                                                ...current,
                                                appointmentType: nextType,
                                                durationMin: matched?.durationMin ?? current.durationMin,
                                              }));
                                              // Also make the linked encounter follow, so
                                              // its stored type never drifts from the
                                              // appointment's (also finds older notes
                                              // that aren't in the page list).
                                              void syncEncounterTypeForAppointment(
                                                apt,
                                                apt.appointmentType,
                                                nextType,
                                              );
                                            }
                                            setAptTypeEditId(null);
                                          }}
                                          onKeyDown={(event) => {
                                            if (event.key === "Escape") setAptTypeEditId(null);
                                          }}
                                          value={apt.appointmentType}
                                        >
                                          {!hasCurrent && (
                                            <option value={apt.appointmentType}>{apt.appointmentType}</option>
                                          )}
                                          {filtered.map((type) => (
                                            <option key={`enc-quick-type-${type.id}`} value={type.name}>
                                              {type.name}
                                            </option>
                                          ))}
                                        </select>
                                      );
                                    })()
                                  ) : (
                                    <button
                                      className="rounded-md border border-transparent px-1 py-0.5 text-left hover:border-[var(--line-soft)] hover:bg-[var(--bg-soft)]"
                                      onClick={() => setAptTypeEditId(apt.id)}
                                      title="Click to change appointment type"
                                      type="button"
                                    >
                                      {typeLine2 ? (
                                        <>{typeLine1}<br />{typeLine2}</>
                                      ) : typeLine1}
                                    </button>
                                  )}
                                </td>
                                <td className="px-2 py-1.5">
                                  <span
                                    className="inline-block rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                                    style={{
                                      backgroundColor: statusBgColor,
                                      color: statusFgColor,
                                    }}
                                    title={`${apt.appointmentType} · ${formatAppointmentStatusLabel(apt.status)}`}
                                  >
                                    {formatAppointmentStatusLabel(apt.status)}
                                  </span>
                                  {apt.status === "Check Out" && linked && !linked.signed && (
                                    <div>
                                      <NoteOpenTag
                                        dateLabel={dateUs}
                                        onClose={() => closeNoteOnly(linked.id, dateUs)}
                                      />
                                    </div>
                                  )}
                                </td>
                                <td className="px-2 py-1.5">
                                  {linked ? (
                                    <button
                                      className={`rounded-lg border px-2 py-0.5 text-xs font-semibold transition-all active:scale-[0.97] ${
                                        resolvedEncounterId === linked.id
                                          ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] text-[var(--brand-primary)]"
                                          : "border-[var(--line-soft)] bg-white"
                                      }`}
                                      onClick={() => {
                                        setSelectedEncounterId(linked.id);
                                        if (!linked.signed) applyCheckInIfCheckedOut(apt.id);
                                      }}
                                      type="button"
                                    >
                                      {linked.signed ? "View" : "Open"}
                                    </button>
                                  ) : canStart ? (
                                    <button
                                      className="tone-ok rounded-lg border px-2 py-0.5 text-xs font-semibold transition-all active:scale-[0.97] active:brightness-95"
                                      onClick={() => {
                                        const provider = officeSettings.doctorName || "Provider";
                                        const newId = createEncounter({
                                          patientId: apt.patientId,
                                          patientName: apt.patientName,
                                          provider,
                                          appointmentType: apt.appointmentType,
                                          encounterDate: dateUs,
                                          appointmentId: apt.id,
                                        });
                                        if (newId) {
                                          setSelectedEncounterId(newId);
                                          setMessage(`Encounter created for ${dateUs}.`);
                                        }
                                      }}
                                      title="Start encounter"
                                      type="button"
                                    >
                                      <span className="whitespace-nowrap">+ Enc.</span>
                                    </button>
                                  ) : (
                                    <span className="text-xs text-[var(--text-muted)]">-</span>
                                  )}
                                </td>
                                <td className="px-1 py-1.5 text-center">
                                  {linked && (
                                    <button
                                      className="rounded p-0.5 text-[10px] text-[var(--status-alert)] hover:bg-[color-mix(in_srgb,var(--status-alert)_14%,transparent)] active:scale-90"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void (async () => {
                                          if (!(await appConfirm(`Delete encounter for ${dateUs} (${apt.appointmentType})? This cannot be undone.`))) return;
                                          if (!(await ensureDeleteAllowed("notes"))) return;
                                          deleteEncounter(linked.id);
                                          if (resolvedEncounterId === linked.id) {
                                            setSelectedEncounterId("");
                                          }
                                          setMessage(`Encounter for ${dateUs} deleted.`);
                                        })();
                                      }}
                                      title="Delete encounter"
                                      type="button"
                                    >
                                      ✕
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {/* Print controls */}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="flex gap-1.5">
                        <button
                          className="rounded border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-[10px] font-semibold transition-all active:scale-[0.97] active:shadow-inner"
                          disabled={!filteredEncounterListByOldest.length}
                          onClick={() =>
                            setSoapPrintSelectionForCurrentPatient(
                              filteredEncounterListByOldest.map((entry) => entry.id),
                            )
                          }
                          type="button"
                        >
                          Select All
                        </button>
                        <button
                          className="rounded border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-[10px] font-semibold transition-all active:scale-[0.97] active:shadow-inner"
                          disabled={!filteredEncounterListByOldest.length}
                          onClick={() => setSoapPrintSelectionForCurrentPatient([])}
                          type="button"
                        >
                          Clear
                        </button>
                      </div>
                      <button
                        className="btn btn-secondary btn-sm disabled:opacity-50"
                        disabled={!selectedSoapPrintEncounterIds.length}
                        onClick={handlePrintSelectedSoapNotes}
                        type="button"
                      >
                        Print Encounters
                        {selectedSoapPrintEncounterIds.length > 0 && (
                          <span className="ml-1 text-[10px] font-medium text-[var(--text-muted)]">({selectedSoapPrintEncounterIds.length})</span>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* Encounter Warnings */}
                {filteredEncounterListByOldest.length > 0 && (() => {
                  const warnings: Array<{ encId: string; date: string; issues: string[] }> = [];
                  for (const enc of filteredEncounterListByOldest) {
                    const issues: string[] = [];
                    if (!enc.soap.subjective.trim()) issues.push("S");
                    if (!enc.soap.objective.trim()) issues.push("O");
                    if (!enc.soap.assessment.trim()) issues.push("A");
                    if (!enc.soap.plan.trim()) issues.push("P");
                    if (enc.charges.length === 0) issues.push("No Charges");
                    if (issues.length > 0 && !enc.signed) {
                      warnings.push({ encId: enc.id, date: enc.encounterDate, issues });
                    }
                  }
                  if (warnings.length === 0) return null;
                  return (
                    <div className="tone-warn mt-2 rounded-lg border px-3 py-2">
                      <p className="text-[10px] font-bold uppercase tracking-wide">Encounter Warnings</p>
                      <ul className="mt-1 space-y-0.5">
                        {warnings.map((w) => (
                          <li key={w.encId} className="flex items-center gap-2 text-xs">
                            <button
                              type="button"
                              className="font-semibold underline"
                              onClick={() => setSelectedEncounterId(w.encId)}
                            >
                              {w.date}
                            </button>
                            <span className="text-[var(--text-muted)]">
                              Missing: {w.issues.join(", ")}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}

                {allPatientAppointments.length === 0 && filteredEncounterList.length === 0 && normalizeLookupText(encounterSearch) && (
                  <p className="mt-3 text-sm text-[var(--text-muted)]">No appointments or encounters found.</p>
                )}
              </>
            )}
          </article>
          {/* Quick Glance: the case at a glance while charting — DOI, IE,
              billed, and each X-Ray / MRI / Specialist referral with just its
              Sent and Completed dates. Replaced the fuller Imaging & Specialist
              box; open the patient file for received / reviewed / findings. */}
          {selectedPatient && (
            <EncounterQuickGlance
              billedFallback={getPatientBillingRecord(selectedPatient.id)?.billedAmount ?? 0}
              appointments={scheduleAppointments.filter((a) => a.patientId === selectedPatient.id)}
              dischargeIndex={dischargeIndex}
              notes={encountersByNewest.filter((e) => e.patientId === selectedPatient.id)}
              patient={selectedPatient}
            />
          )}
          {/* G.O.A.T. — ask about this patient while charting. Same engine as the
              patient page, reading the stored patient file; answers open the
              patient file in a new tab so this encounter stays put. */}
          {selectedPatient && (
            <EncounterGoat
              appointments={scheduleAppointments.filter((a) => a.patientId === selectedPatient.id)}
              billingRecord={getPatientBillingRecord(selectedPatient.id)}
              currentEncounterId={selectedEncounter?.id}
              dischargeIndex={dischargeIndex}
              encounters={encountersByNewest.filter((e) => e.patientId === selectedPatient.id)}
              onOpenEncounter={setSelectedEncounterId}
              patient={selectedPatient}
              plans={getPlansForPatient(selectedPatient.id)}
            />
          )}
          {/* Case Notes — mirrors the patient page's Notes box (shared store).
              Sits under Quick Glance. */}
          {selectedEncounter && (
            <CaseNotesBox
              patientId={selectedEncounter.patientId}
              patientName={selectedPatient?.fullName ?? ""}
              seed={selectedPatient?.matrix?.notes ?? ""}
            />
          )}
          {/* Patient Files preview — quick inline access to imaging / PDFs for
              the current patient without leaving the encounter. Preview only.
              Full edit/delete/email lives on the My Files page. */}
          {selectedEncounter && (
            <PatientFilesPreviewPanel patientId={selectedEncounter.patientId} />
          )}
        </aside>

        <article className="panel-card p-4">
          {!selectedEncounter ? (
            <p className="text-sm text-[var(--text-muted)]">
              Select an encounter to start charting. New encounters can be created from Schedule or from a Patient File.
            </p>
          ) : (
            <div className="space-y-4">
              <section className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
                {/* Header row: patient name + action buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-lg font-semibold leading-tight">{livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients)}</h3>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                      <span>
                        {selectedEncounter.encounterDate}
                        {/* Show linked appointment time beside the date so the
                            provider can see at a glance when the patient is
                            scheduled without cross-referencing the schedule
                            tab. Only renders when an appointment is linked. */}
                        {linkedAppointmentForStatus?.startTime && (
                          <span className="ml-1.5 font-semibold text-[var(--text-main)]">
                            @ {formatTimeLabel(linkedAppointmentForStatus.startTime)}
                          </span>
                        )}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${selectedEncounter.signed ? "tone-ok" : "tone-warn"}`}>
                        {selectedEncounter.signed ? "Closed" : "Open"}
                      </span>
                      <span>Charges: {selectedEncounter.charges.length} (${encounterChargeTotal.toFixed(2)})</span>
                      {selectedPatient && (
                        <Link className="underline" href={`/patients/${selectedPatient.id}`}>
                          Case File
                        </Link>
                      )}
                    </div>
                    {selectedPatient?.alerts && selectedPatient.alerts.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {selectedPatient.alerts.map((alert, i) => (
                          <span
                            key={`enc-alert-${i}`}
                            className="tone-warn inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold"
                          >
                            ⚠ {alert}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      className="tone-info rounded-lg border px-2 py-1 text-[11px] font-semibold transition-all active:scale-[0.97]"
                      onClick={async () => {
                        setMessage("Saving encounters...");
                        const result = await forceSaveAll(selectedEncounter.patientId);
                        if (result.ok) {
                          setMessage(`Encounters saved (${result.count}).${result.error ? ` Note: ${result.error}` : ""}`);
                        } else {
                          // Translate the raw technical error string into
                          // something useful for the user. The retry helper
                          // already tried 4 times under the hood — if we're
                          // here, the cloud is genuinely unreachable. The
                          // user's edits are still safe in localStorage.
                          const raw = result.error ?? "Unknown error";
                          const isNetworky =
                            raw.includes("Failed to fetch") ||
                            raw.includes("NetworkError") ||
                            raw.includes("Load failed") ||
                            raw.includes("Lock broken");
                          if (isNetworky) {
                            setMessage(
                              "Cloud is unreachable right now — your changes are saved on this device and will sync automatically as soon as the connection recovers. Try again in a moment, or keep working.",
                            );
                          } else {
                            setMessage(`Save failed: ${raw}`);
                          }
                        }
                      }}
                      type="button"
                    >
                      Save Encounters
                    </button>
                    {selectedEncounter.signed ? (
                      <button
                        className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-[11px] font-semibold transition-all active:scale-[0.97]"
                        onClick={() => {
                          setSigned(selectedEncounter.id, false);
                          if (linkedAppointmentForStatus) {
                            applyCheckInIfCheckedOut(linkedAppointmentForStatus.id);
                            setMessage(`Encounter reopened and ${livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients)} checked back in.`);
                          } else {
                            setMessage("Encounter reopened.");
                          }
                        }}
                        type="button"
                      >
                        Reopen
                      </button>
                    ) : (
                      <button
                        className="tone-ok rounded-lg border px-2 py-1 text-[11px] font-semibold transition-all active:scale-[0.97] disabled:opacity-60"
                        disabled={closeBusy}
                        onClick={async () => {
                          if (selectedEncounter.charges.length === 0) {
                            if (!(await appConfirm("This encounter has no charges. Close and check out anyway?"))) return;
                          }
                          // Write the close straight to the cloud and wait for it.
                          // Only check out once the cloud confirms the note is
                          // closed — checking out on a close that never landed is
                          // how visits ended up "Checked Out" with an open note.
                          const encounterId = selectedEncounter.id;
                          const patientName = livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients);
                          const appointmentId = linkedAppointmentForStatus?.id ?? null;
                          setCloseBusy(true);
                          setMessage("Closing note…");
                          try {
                            const result = await setSignedAndConfirm(encounterId, true);
                            if (!result.ok) {
                              setMessage(
                                `The cloud didn't confirm the note closed, so it was left open and ${patientName} was NOT checked out. ${
                                  result.error ?? ""
                                } Press Close + Check Out again in a moment.`,
                              );
                              return;
                            }
                            if (appointmentId) {
                              updateAppointment(appointmentId, (current) => ({
                                ...current,
                                status: "Check Out",
                              }));
                              setMessage(`Encounter closed and ${patientName} checked out.`);
                            } else {
                              setMessage("Encounter closed. No linked appointment found to check out.");
                            }
                          } finally {
                            setCloseBusy(false);
                          }
                        }}
                        title={
                          linkedAppointmentForStatus
                            ? "Close encounter and mark linked appointment as Check Out"
                            : "Close encounter (no linked appointment found for check out)"
                        }
                        type="button"
                      >
                        {closeBusy ? "Closing…" : "Close + Check Out"}
                      </button>
                    )}
                    {findActivePlanForDate(selectedEncounter.patientId, selectedEncounter.encounterDate) && (
                      <button
                        className="rounded-lg border border-violet-300 bg-violet-50 px-2 py-1 text-[11px] font-semibold text-violet-700 transition-all active:scale-[0.97]"
                        disabled={fillBusy}
                        onClick={() => void fillTreatmentPlan()}
                        title="Fill every remaining Checked In visit in this treatment plan from this note (S, O, A copied; P and charges from the plan), then Close + Check Out each one. Reopen any note to edit it."
                        type="button"
                      >
                        {fillBusy ? "Filling…" : "Fill Treatment Plan"}
                      </button>
                    )}
                    <button
                      className="rounded-lg border border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] transition-all active:scale-[0.97] disabled:opacity-40"
                      disabled={!previousAppointment}
                      onClick={() => handleGoToAdjacentEncounter("prev")}
                      title={
                        previousAppointment
                          ? `Open the previous non-cancelled appointment for ${livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients)} (starts it if needed)`
                          : "No earlier appointment for this patient."
                      }
                      type="button"
                    >
                      ← Prev Enc.
                    </button>
                    <button
                      className="rounded-lg border border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] transition-all active:scale-[0.97] disabled:opacity-40"
                      disabled={!nextAppointment}
                      onClick={() => handleGoToAdjacentEncounter("next")}
                      title={
                        nextAppointment
                          ? `Open the next non-cancelled appointment for ${livePatientName(selectedEncounter.patientId, selectedEncounter.patientName, patients)} (starts it if needed)`
                          : "No later appointment for this patient."
                      }
                      type="button"
                    >
                      Next Enc. →
                    </button>
                    <button
                      className="tone-alert rounded-lg border px-2 py-1 text-[11px] font-semibold transition-all active:scale-[0.97]"
                      onClick={handleDeleteEncounter}
                      type="button"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {/* Quick Glance, compact: the case dates stay in view while
                    charting. The same QuickGlance as the side panel. */}
                {selectedPatient && (
                  <div className="mt-2">
                    <EncounterQuickGlance
                      appointments={scheduleAppointments.filter((a) => a.patientId === selectedPatient.id)}
                      billedFallback={getPatientBillingRecord(selectedPatient.id)?.billedAmount ?? 0}
                      compact
                      dischargeIndex={dischargeIndex}
                      notes={encountersByNewest.filter((e) => e.patientId === selectedPatient.id)}
                      patient={selectedPatient}
                    />
                  </div>
                )}

                {/* The Provider / Type / Date / Status grid that used to
                    sit here was redundant once the left-hand appointments
                    table grew up. Date is fixed at encounter creation
                    (no clinical reason to retro-edit it). Provider is
                    the office's doctor name (Settings → Office). Type is
                    now editable inline in the appointments table on the
                    left. Status flips automatically via Close + Check
                    Out / Reopen. Keeping the editor focused on charting
                    and copy-SOAP — the rest is one click away on the
                    left rail. */}

                {/* Compare / Copy — compact row */}
                <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--line-soft)] bg-white px-2.5 py-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">View prior</span>
                  <select
                    aria-label="View prior encounter"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2 py-1 text-xs"
                    disabled={selectedEncounter.signed || priorPatientEncounters.length === 0}
                    onChange={(event) => selectPriorEncounter(event.target.value)}
                    value={resolvedSaltSourceEncounterId}
                  >
                    {priorPatientEncounters.length === 0 ? (
                      <option value="">No prior encounters</option>
                    ) : (
                      <>
                        <option value="">Select prior encounter</option>
                        {priorPatientEncounters.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.encounterDate}
                            {(() => {
                              const shownType = encounterDisplayType(entry, scheduleAppointments);
                              return shownType ? ` • ${shownType}` : "";
                            })()}
                            {entry.signed ? " • Closed" : ""}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                  <button
                    className="rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2 py-1 text-[11px] font-semibold transition-all active:scale-[0.97] disabled:opacity-40"
                    disabled={selectedEncounter.signed || !saltSourceEncounter}
                    onClick={handleCopyActiveSectionFromSelected}
                    type="button"
                  >
                    Copy {sectionLabels[activeSection]}
                  </button>
                  <button
                    className="rounded-lg border border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] transition-all active:scale-[0.97] disabled:opacity-40 disabled:border-[var(--line-soft)] disabled:bg-[var(--bg-soft)] disabled:text-[var(--text-muted)]"
                    disabled={selectedEncounter.signed || !saltSourceEncounter}
                    onClick={handleCopyAllSoapFromSelected}
                    title={
                      saltSourceEncounter
                        ? `Copy all SOAP sections from ${saltSourceEncounter.encounterDate}`
                        : "Select a prior encounter to copy SOAP from"
                    }
                    type="button"
                  >
                    Copy SOAP
                  </button>
                  <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-semibold select-none">
                    <input
                      checked={autoSalt}
                      className="accent-[var(--brand-primary)]"
                      onChange={(e) => {
                        setAutoSalt(e.target.checked);
                        if (e.target.checked) {
                          autoSaltedRef.current = null;
                        }
                      }}
                      type="checkbox"
                    />
                    Auto-Salt
                  </label>
                </div>
              </section>

              <section className="theme-surface rounded-xl border border-[var(--line-soft)] p-3">
                <QuestionnaireInsertBanner
                  focusId={initialQuestionnaireId}
                  onInsert={applyQuestionnaire}
                  patientId={selectedEncounter.patientId}
                  signed={selectedEncounter.signed}
                />

                <div className="mt-3 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">SOAP Macros: {sectionLabels[activeSection]}</p>
                    {activeSection === "objective" && (
                      <button
                        className="rounded-lg border border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] transition-all active:scale-[0.97]"
                        onClick={() => {
                          setImportText("");
                          setImportPlan(null);
                          setImportOpen(true);
                        }}
                        title="Import an initial encounter from ChiroTouch's Data tab"
                        type="button"
                      >
                        ⬇ Import
                      </button>
                    )}
                  </div>
                  <div className="mt-2 space-y-2">
                    {sectionMacroFolderGroups.map((group) => {
                      const isUngrouped = group.folder === "";
                      const isCollapsed = !isUngrouped && macroFoldersCollapsed.has(group.folder);

                      return (
                        <div key={group.folder || "__ungrouped__"}>
                          {!isUngrouped && (
                            <button
                              className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs font-bold uppercase tracking-wide text-[var(--text-muted)] hover:bg-[var(--bg-soft)]"
                              onClick={() => toggleMacroFolder(group.folder)}
                              type="button"
                            >
                              <svg
                                className={`h-3 w-3 shrink-0 transition-transform ${isCollapsed ? "" : "rotate-90"}`}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={2.5}
                                viewBox="0 0 24 24"
                              >
                                <path d="m9 5 7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                              {group.folder}
                            </button>
                          )}
                          {!isCollapsed &&
                            (activeSection === "subjective" && !group.folder.trim()
                              ? group.macros.length
                                ? [{ label: "Complaints" as const, quiet: false, macros: orderComplaintMacros(group.macros) }]
                                : []
                              : groupSoapMacros(group.macros, soapNonRegionLabel(activeSection, group.folder), soapRegionLabel(activeSection))
                            ).map((macroGroup) => (
                            <div className="[&+div]:mt-2" key={macroGroup.label}>
                              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                {macroGroup.label}
                              </p>
                              <div className={activeSection === "subjective" ? "grid grid-cols-2 gap-1.5 sm:grid-cols-4 xl:grid-cols-8" : "flex flex-wrap gap-1.5"}>
                              {macroGroup.macros.map((macro) => {
                                // Native HTML5 drag-and-drop. Making the
                                // button itself `draggable` still lets
                                // clicks fire normally (browsers only
                                // suppress the click if a drag actually
                                // started), so "click to run" keeps
                                // working alongside grab-to-reorder.
                                const isDragging = draggedMacroId === macro.id;
                                return (
                                  <button
                                    key={macro.id}
                                    draggable
                                    className={`${soapMacroChipClass(macroGroup.quiet, isDragging)} ${
                                      activeSection === "subjective" ? "w-full truncate text-center" : ""
                                    } ${draggedMacroId && !isDragging ? "cursor-grab" : ""}`}
                                    onClick={() => handleRunMacroClick(macro)}
                                    onDragStart={(event) => {
                                      setDraggedMacroId(macro.id);
                                      event.dataTransfer.effectAllowed = "move";
                                      // Required for Firefox to initiate a drag.
                                      try {
                                        event.dataTransfer.setData("text/plain", macro.id);
                                      } catch {
                                        // Some browsers throw on setData in
                                        // restricted contexts — drag still works.
                                      }
                                    }}
                                    onDragOver={(event) => {
                                      if (!draggedMacroId || draggedMacroId === macro.id) return;
                                      event.preventDefault();
                                      event.dataTransfer.dropEffect = "move";
                                    }}
                                    onDrop={(event) => {
                                      event.preventDefault();
                                      if (draggedMacroId && draggedMacroId !== macro.id) {
                                        reorderMacroInSection(draggedMacroId, macro.id);
                                      }
                                      setDraggedMacroId(null);
                                    }}
                                    onDragEnd={() => setDraggedMacroId(null)}
                                    title="Click to run • Drag to reorder"
                                    type="button"
                                  >
                                    {macro.buttonName}
                                  </button>
                                );
                              })}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                    {sectionMacros.length === 0 && (
                      <p className="text-sm text-[var(--text-muted)]">
                        No active macros in this section yet. Configure them in Settings &gt; Macros &gt; SOAP.
                      </p>
                    )}
                  </div>
                </div>

                <details className="mt-3 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)]">
                  <summary className="cursor-pointer select-none px-3 py-2 text-sm font-semibold">
                    Inserted Macro Inputs{sectionMacroRuns.length > 0 && (
                      <span className="ml-1.5 text-xs font-medium text-[var(--text-muted)]">({sectionMacroRuns.length})</span>
                    )}
                  </summary>
                  <div className="px-3 pb-3">
                    {sectionMacroRuns.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {sectionMacroRuns.map((run) => {
                          const answerPreview = Object.values(run.answers)
                            .flatMap((value) => (Array.isArray(value) ? value : [value]))
                            .map((value) => value.trim())
                            .filter((value) => value.length > 0)
                            .slice(0, 2)
                            .join(" • ");
                          return (
                            <span key={run.id} className="theme-surface inline-flex items-center gap-1 rounded-lg border border-[var(--line-soft)] pr-1">
                              <button
                                className="px-3 py-1.5 text-left text-sm font-semibold transition-all active:scale-[0.97] active:shadow-inner"
                                disabled={selectedEncounter.signed}
                                onClick={() => handleEditExistingMacroRun(run)}
                                type="button"
                              >
                                <span>{run.macroName}</span>
                                {answerPreview && (
                                  <span className="ml-2 text-xs font-medium text-[var(--text-muted)]">{answerPreview}</span>
                                )}
                              </button>
                              {!selectedEncounter.signed && (
                                <button
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--status-alert)_14%,transparent)] hover:text-[var(--status-alert)] transition-colors"
                                  onClick={async () => {
                                    if ((await appConfirm(`Remove "${run.macroName}" input?`))) {
                                      removeMacroRun(selectedEncounter.id, run.id);
                                      // Reconcile so any charges that were
                                      // auto-added by this run's picked
                                      // options get removed from billing.
                                      const { added, removed } = reconcileLinkedCharges(
                                        selectedEncounter.id,
                                        macroLibraryById,
                                      );
                                      if (added.length > 0 || removed.length > 0) {
                                        setMessage(
                                          `Removed ${run.macroName}.${formatChargeDelta(added, removed)}`,
                                        );
                                      }
                                    }
                                  }}
                                  title={`Remove ${run.macroName}`}
                                  type="button"
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-sm text-[var(--text-muted)]">
                        No macro inserts yet in this section.
                      </p>
                    )}
                  </div>
                </details>

                {/* SOAP section tabs: a solid full-width strip with a gap
                    below, so the scrolled note slides cleanly under it and
                    never shows between or behind the pills. */}
                <div
                  className="relative z-10 -mx-3 mt-3 mb-2 flex flex-wrap gap-2 border-b border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 pb-2"
                  data-soap-tabs
                >
                  {encounterSections.map((section) => (
                    <button
                      key={section}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-all active:scale-[0.97] ${
                        activeSection === section
                          ? "bg-[var(--brand-primary)] text-white active:brightness-90"
                          : "bg-[var(--bg-soft)] text-[var(--text-main)] active:shadow-inner"
                      }`}
                      onClick={() => setActiveSection(section)}
                      type="button"
                    >
                      {sectionLabels[section]}
                    </button>
                  ))}
                </div>

                {saltSourceEncounter ? (
                  // Editor over the whole previous note, with a divider the
                  // user drags to give whichever half they need the room.
                  // The previous pane shows ALL FOUR sections rather than
                  // only the one being typed — a re-exam is written by
                  // reading the last visit end to end, not a section at a
                  // time.
                  <SplitPane
                    bottom={
                      <div className="grid h-full grid-rows-[auto_minmax(0,1fr)] gap-1">
                        <span className="text-sm font-semibold text-[var(--text-muted)]">
                          Previous note ({saltSourceEncounter.encounterDate})
                        </span>
                        {/* Four columns across, not a stack: the whole prior
                            visit at a glance, in the same left-to-right order
                            as the tabs above. Drops to two columns on a
                            narrower screen and one on a phone. */}
                        <ResizableColumns storageKey="casemate.soap-split-columns.v1">
                          {encounterSections.map((section) => {
                            const body = saltSourceEncounter.soap[section].trim();
                            const isActive = section === activeSection;
                            return (
                              <div
                                className={`theme-surface flex min-h-0 flex-col overflow-hidden rounded-xl border ${
                                  isActive
                                    ? "border-[var(--brand-primary)]"
                                    : "border-[var(--line-soft)]"
                                }`}
                                key={`prev-${section}`}
                              >
                                <div
                                  className={`border-b px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide ${
                                    isActive
                                      ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] text-[var(--brand-primary)]"
                                      : "border-[var(--line-soft)] text-[var(--text-muted)]"
                                  }`}
                                >
                                  {sectionLabels[section]}
                                </div>
                                <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
                                  {body ? (
                                    <div
                                      className="rich-text-editor text-sm"
                                      // Prior notes are stored as HTML (bold,
                                      // underline, macro pills), normalized so
                                      // the spacing matches the live editor.
                                      dangerouslySetInnerHTML={{
                                        __html: normalizeEditorBlocks(saltSourceEncounter.soap[section]),
                                      }}
                                    />
                                  ) : (
                                    <p className="text-sm text-[var(--text-muted)]">
                                      Nothing written in this section.
                                    </p>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </ResizableColumns>
                      </div>
                    }
                    storageKey="casemate.soap-split-height.v1"
                    bottomStorageKey="casemate.soap-split-bottom-height.v1"
                    top={
                      <div className="grid gap-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--text-muted)]">
                            {sectionLabels[activeSection]} Note
                          </span>
                          {showRecallFromLastCase && <RecallFromLastCaseButton onClick={() => void openRecallFromLastCase()} />}
                        </div>
                        <RichTextTemplateEditor
                          ref={soapEditorRef}
                          value={selectedEncounter.soap[activeSection]}
                          readOnly={selectedEncounter.signed}
                          onChange={(nextValue) =>
                            setSoapSection(selectedEncounter.id, activeSection, nextValue)
                          }
                          minHeightClassName="min-h-48"
                          placeholder="Type directly here, use macros, or mix both."
                          onElementClick={handleSoapEditorElementClick}
                          draftKey={draftKeyFor(selectedEncounter.id, activeSection)}
                        />
                      </div>
                    }
                  />
                ) : (
                  <div className="mt-3 grid gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--text-muted)]">
                        {sectionLabels[activeSection]} Note
                      </span>
                      {showRecallFromLastCase && <RecallFromLastCaseButton onClick={() => void openRecallFromLastCase()} />}
                    </div>
                    <RichTextTemplateEditor
                      ref={soapEditorRef}
                      value={selectedEncounter.soap[activeSection]}
                      readOnly={selectedEncounter.signed}
                      onChange={(nextValue) =>
                        setSoapSection(selectedEncounter.id, activeSection, nextValue)
                      }
                      minHeightClassName="min-h-64"
                      placeholder="Type directly here, use macros, or mix both."
                      onElementClick={handleSoapEditorElementClick}
                      draftKey={draftKeyFor(selectedEncounter.id, activeSection)}
                    />
                  </div>
                )}
              </section>

              {recallOpen && (
                <RecallFromLastCasePanel
                  loading={recallLoading}
                  onCancel={() => setRecallOpen(false)}
                  onOk={applyRecallFromLastCase}
                  source={recallSource}
                />
              )}

              <section>
                <article className="theme-surface rounded-xl border border-[var(--line-soft)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-lg font-semibold">Encounter Charges</h4>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        className="btn btn-secondary btn-sm disabled:cursor-not-allowed disabled:bg-[var(--bg-soft)] disabled:text-[var(--text-muted)]"
                        disabled={!saltSourceEncounter}
                        onClick={() => setShowPriorChargesPreview((prev) => !prev)}
                        title={
                          saltSourceEncounter
                            ? `View charges from ${saltSourceEncounter.encounterDate}`
                            : "Select a prior encounter to view its charges"
                        }
                        type="button"
                      >
                        {showPriorChargesPreview ? "Hide Prior Charges" : "View Prior Charges"}
                      </button>
                      <button
                        className="btn btn-secondary btn-sm disabled:cursor-not-allowed disabled:bg-[var(--bg-soft)] disabled:text-[var(--text-muted)]"
                        disabled={!saltSourceEncounter || selectedEncounter.signed}
                        onClick={handleCopyChargesFromSelected}
                        title={
                          saltSourceEncounter
                            ? `Copy charges from ${saltSourceEncounter.encounterDate}`
                            : "Select a prior encounter to copy charges from"
                        }
                        type="button"
                      >
                        Copy Charges From Prior
                      </button>
                    </div>
                  </div>
                  {showPriorChargesPreview && saltSourceEncounter && (
                    <div className="mt-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3 text-sm">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                        Prior charges from {saltSourceEncounter.encounterDate}
                      </p>
                      {saltSourceEncounter.charges.length === 0 ? (
                        <p className="text-[var(--text-muted)]">
                          No charges recorded on this prior encounter.
                        </p>
                      ) : (
                        <>
                          <ul className="grid gap-1">
                            {sortedSaltSourceCharges.map((charge) => (
                              <li
                                key={`prior-charge-${charge.id}`}
                                className="theme-surface flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line-soft)] px-3 py-1.5"
                              >
                                <span className="font-semibold">
                                  {charge.name}
                                  {charge.procedureCode ? (
                                    <span className="ml-2 text-xs font-medium text-[var(--text-muted)]">
                                      {charge.procedureCode}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="tabular-nums text-[var(--text-muted)]">
                                  ${charge.unitPrice.toFixed(2)} × {charge.units} ={" "}
                                  <span className="font-semibold text-[var(--text-main)]">
                                    ${(charge.unitPrice * charge.units).toFixed(2)}
                                  </span>
                                </span>
                              </li>
                            ))}
                          </ul>
                          <p className="mt-2 text-right text-xs font-semibold">
                            Prior total: $
                            {saltSourceEncounter.charges
                              .reduce((sum, c) => sum + c.unitPrice * c.units, 0)
                              .toFixed(2)}
                          </p>
                        </>
                      )}
                    </div>
                  )}
                  <div className="mt-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setOpenChargesPanel((previous) => !previous)}
                        type="button"
                      >
                        {openChargesPanel ? "Hide Open Charges" : "Open Charges"}
                      </button>
                      {priceSchedules.schedules.length > 0 && (
                        <PriceListChip
                          label={priceListLabelFor(selectedEncounter.encounterDate, priceSchedules)}
                          compact
                          suffix="Prices"
                          testId="visit-price-list"
                        />
                      )}
                      {openChargesPanel && (
                        <input
                          className="min-w-52 flex-1 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 text-sm"
                          onChange={(event) => setChargeSearch(event.target.value)}
                          placeholder="Search charge by name or CPT..."
                          value={chargeSearch}
                        />
                      )}
                    </div>

                    {openChargesPanel && (
                      <div className="mt-2 max-h-60 overflow-auto rounded-xl border border-[var(--line-soft)] bg-white p-2">
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {filteredActiveTreatments.map((entry) => (
                            <button
                              key={entry.id}
                              className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-left transition hover:border-[var(--brand-primary)] hover:bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)]"
                              disabled={selectedEncounter.signed}
                              onClick={() => { addChargeFromTreatment(entry.id); setChargeSearch(""); }}
                              type="button"
                            >
                              <p className="text-sm font-semibold">{entry.name}</p>
                              <p className="text-xs text-[var(--text-muted)]">
                                {entry.procedureCode} • ${priceFor(entry.id, selectedEncounter.encounterDate, billingMacros, priceSchedules) ?? entry.unitPrice} x {entry.defaultUnits}
                              </p>
                            </button>
                          ))}
                        </div>
                        {filteredActiveTreatments.length === 0 && (
                          <p className="text-sm text-[var(--text-muted)]">No active charges match your search.</p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="mt-3 space-y-1 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-2">
                    {selectedEncounter.charges.length === 0 && (
                      <p className="text-sm text-[var(--text-muted)]">No charges added for this encounter.</p>
                    )}
                    {selectedEncounter.charges.length > 0 && (
                      <div className="mb-1 grid grid-cols-[1fr_100px_80px_60px_70px_56px] items-center gap-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                        <span>Treatment</span>
                        <span>CPT</span>
                        <span>Price ↓</span>
                        <span>Units</span>
                        <span>Total</span>
                        <span />
                      </div>
                    )}
                    {/* Auto-sorted by unit price (highest → lowest). Manual
                        reorder arrows were removed because they'd fight the
                        sort. Price is always canonical so charges come out
                        the same order on every render / after any edit. */}
                    {sortedSelectedCharges.map((entry) => (
                      <div key={entry.id} className="grid grid-cols-[1fr_100px_80px_60px_70px_56px] items-center gap-1 rounded-lg border border-[var(--line-soft)] bg-white px-1 py-0.5">
                        {/* Treatment */}
                        <input
                          className="w-full truncate rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-[var(--line-soft)] focus:border-[var(--brand-primary)] focus:outline-none"
                          disabled={selectedEncounter.signed}
                          onChange={(event) => updateCharge(selectedEncounter.id, entry.id, { name: event.target.value })}
                          value={entry.name}
                        />
                        {/* CPT */}
                        <input
                          className="w-full truncate rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-[var(--line-soft)] focus:border-[var(--brand-primary)] focus:outline-none"
                          disabled={selectedEncounter.signed}
                          onChange={(event) => updateCharge(selectedEncounter.id, entry.id, { procedureCode: event.target.value })}
                          value={entry.procedureCode}
                        />
                        {/* Price */}
                        <NumberInput
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-[var(--line-soft)] focus:border-[var(--brand-primary)] focus:outline-none"
                          disabled={selectedEncounter.signed}
                          min={0}
                          onChange={(n) => updateCharge(selectedEncounter.id, entry.id, { unitPrice: n })}
                          step="0.01"
                          fallback={0}
                          value={entry.unitPrice}
                        />
                        {/* Units */}
                        <NumberInput
                          className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-[var(--line-soft)] focus:border-[var(--brand-primary)] focus:outline-none"
                          disabled={selectedEncounter.signed}
                          min={1}
                          onChange={(n) => updateCharge(selectedEncounter.id, entry.id, { units: n })}
                          step={1}
                          fallback={0}
                          value={entry.units}
                        />
                        {/* Total */}
                        <p className="px-1 text-xs font-semibold">${(entry.unitPrice * entry.units).toFixed(2)}</p>
                        {/* Remove */}
                        <button
                          className="rounded-lg p-1 text-[var(--status-alert)] hover:bg-[color-mix(in_srgb,var(--status-alert)_14%,transparent)] transition-colors disabled:opacity-30"
                          disabled={selectedEncounter.signed}
                          onClick={async () => {
                            // Pass macroLibraryById so linked charges also
                            // unpick their option in the SOAP — otherwise
                            // the next reconcile would re-add the charge.
                            if ((await appConfirm(`Remove charge "${entry.name}"?`))) {
                              removeCharge(selectedEncounter.id, entry.id, macroLibraryById);
                            }
                          }}
                          title="Remove charge"
                          type="button"
                        >
                          <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="m19 7-.867 12.142A2 2 0 0 1 16.138 21H7.862a2 2 0 0 1-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v3M4 7h16" /></svg>
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <p className="text-sm font-semibold">Encounter Total: ${encounterChargeTotal.toFixed(2)}</p>
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line-soft)] bg-white px-2.5 py-1.5 text-xs font-semibold select-none hover:bg-[var(--bg-soft)]">
                      <input
                        checked={autoSaltCharges}
                        className="accent-[var(--brand-primary)]"
                        onChange={(e) => {
                          setAutoSaltCharges(e.target.checked);
                          if (e.target.checked) {
                            autoSaltedChargesRef.current = null;
                          }
                        }}
                        type="checkbox"
                      />
                      Salt Encounter Charges
                    </label>
                  </div>
                </article>
              </section>
            </div>
          )}
        </article>
      </section>

      {importOpen && (
        <div className="modal-overlay fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--line-soft)] pb-2">
              <h3 className="text-base font-semibold">Import from ChiroTouch → Objective</h3>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setImportOpen(false);
                  setImportPlan(null);
                  setImportCandidates([]);
                  setImportExcludedMacroIds(new Set());
                }}
                type="button"
              >
                Close
              </button>
            </div>
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              In ChiroTouch, open the chart note&apos;s <strong>Data</strong> tab, highlight the
              Section / Question / Text rows, copy, and paste below. Each question is matched to
              your Objective macros — preview before applying. It appends to Objective and never
              overwrites existing content.
            </p>
            <textarea
              className="mt-2 h-48 w-full resize-y rounded-lg border border-[var(--line-soft)] bg-white px-3 py-2 text-sm"
              onChange={(event) => {
                setImportText(event.target.value);
                setImportPlan(null);
              }}
              placeholder="Paste the ChiroTouch Data here…"
              value={importText}
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                className="btn btn-primary btn-sm disabled:opacity-40"
                disabled={!importText.trim()}
                onClick={handleImportPreview}
                type="button"
              >
                Preview
              </button>
              {importPlan && (
                <button
                  className="tone-ok rounded-lg border px-3 py-1.5 text-sm font-semibold disabled:opacity-40"
                  disabled={importPlan.fills.length === 0 && importPlan.unmatched.length === 0}
                  onClick={applyChirotouchImport}
                  type="button"
                >
                  Apply to Objective
                </button>
              )}
            </div>
            {importPlan && importCandidates.length > 1 && (
              <div className="mt-3 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2 py-2 text-xs">
                <p className="font-semibold">
                  Import into these macros{" "}
                  <span className="font-normal text-[var(--text-muted)]">
                    (uncheck ones this chart isn&apos;t — e.g. Slip &amp; Fall on a car accident;
                    shared questions re-route to what stays checked)
                  </span>
                  :
                </p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {importCandidates.map((c) => (
                    <label className="flex items-center gap-1.5" key={c.id}>
                      <input
                        checked={!importExcludedMacroIds.has(c.id)}
                        onChange={() => toggleImportMacro(c.id)}
                        type="checkbox"
                      />
                      <span>{c.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {importPlan && (
              <div className="mt-3 space-y-2 text-xs">
                {importPlan.fills.length > 0 ? (
                  <div>
                    <p className="font-semibold">
                      Will fill {importPlan.fills.length} macro
                      {importPlan.fills.length === 1 ? "" : "s"}:
                    </p>
                    <ul className="mt-1 space-y-1">
                      {importPlan.fills.map((f) => (
                        <li
                          className="rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2 py-1"
                          key={f.macro.id}
                        >
                          <span className="font-medium">{f.macro.buttonName}</span> — {f.filled.length}{" "}
                          answer{f.filled.length === 1 ? "" : "s"}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-[var(--text-muted)]">
                    No questions matched your Objective macros. Double-check the paste, or the
                    questions may be worded differently (tell me and I&apos;ll add an alias).
                  </p>
                )}
                {importPlan.unmatched.length > 0 && (
                  <div>
                    <p className="tone-warn-text font-semibold">
                      {importPlan.unmatched.length} unmatched — added as text at the bottom of
                      Objective so nothing is lost:
                    </p>
                    <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">
                      {importPlan.unmatched.map((u, i) => (
                        <li className="text-[var(--text-muted)]" key={`unmatched-${i}`}>
                          <span className="font-medium text-[var(--text-strong)]">{u.question}</span>{" "}
                          — {u.answer}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {runMacro && (
        // No ScrollLock on this modal on purpose. The background page
        // is dim but readable through bg-black/40, and the user often
        // needs to glance back at MRI / X-Ray completed dates (or
        // other patient-info fields below the modal) while filling
        // out macro prompts. Letting the body scroll behind the
        // fixed-position modal makes that possible without closing
        // and re-opening the macro run.
        <div className="modal-overlay fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 px-4 py-8">
          <div className="panel-card max-h-[85vh] w-full max-w-3xl overflow-auto p-4">
            <div className="mb-3 flex items-center justify-between">
              <h4 className="text-xl font-semibold">
                {editingMacroPromptId
                  ? `Edit Answer: ${runMacro.questions.find((q) => q.id === editingMacroPromptId)?.label ?? runMacro.buttonName}`
                  : editingMacroRun
                    ? `Edit Macro Answers: ${runMacro.buttonName}`
                    : runMacro.buttonName}
              </h4>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRunMacroId(null);
                  setEditingMacroRunId(null);
                  setEditingMacroPromptId(null);
                }}
                type="button"
              >
                Close
              </button>
            </div>

            <div className="space-y-3">
              {/* Specialist Picker — shown when template uses {{SPECIALIST_REFERRED}}.
                  Hidden when editing a single non-specialist prompt. */}
              {runMacroAnswers.__specialist_referred__ !== undefined &&
                (!editingMacroPromptId || editingMacroPromptId === "__specialist_referred__") && (
                <div className="rounded-xl border-2 border-[var(--brand-primary)] bg-[var(--bg-soft)] p-3">
                  <p className="text-sm font-semibold">
                    Referring Specialist
                    <span className="ml-2 rounded-full bg-[var(--btn-bg,var(--brand-primary))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                      From Contacts
                    </span>
                  </p>
                  {specialistContactNames.length > 0 ? (
                    <div className="mt-2 space-y-2">
                      {specialistContactsBySpecialty.map((group) => (
                        <div key={`spec-group-${group.specialty}`}>
                          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--text-muted)]">
                            {group.specialty}
                          </p>
                          <div style={{ columnWidth: "11rem", columnGap: "0.5rem" }}>
                            {group.names.map((name) => (
                              <label
                                key={`spec-pick-${name}`}
                                className="mb-2 flex w-full items-center gap-2 break-inside-avoid rounded-lg border border-[var(--line-soft)] bg-white px-3 py-2 text-sm"
                              >
                                <input
                                  checked={runMacroAnswers.__specialist_referred__ === name}
                                  onChange={() =>
                                    setRunMacroAnswers((current) => ({
                                      ...current,
                                      __specialist_referred__: name,
                                    }))
                                  }
                                  type="radio"
                                />
                                {name}
                              </label>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-[var(--text-muted)]">
                      No specialist contacts found. Add specialists in{" "}
                      <span className="font-semibold">Contacts</span> (categories: Pain Management, Orthopedic, Neurologist, etc.).
                    </p>
                  )}
                  {/* Free text fallback */}
                  <div className="mt-2">
                    <label className="flex items-center gap-2 rounded-lg border border-[var(--line-soft)] bg-white px-3 py-2 text-sm">
                      <input
                        checked={typeof runMacroAnswers.__specialist_referred__ === "string" && runMacroAnswers.__specialist_referred__ !== "" && !specialistContactNames.includes(runMacroAnswers.__specialist_referred__ as string)}
                        onChange={() =>
                          setRunMacroAnswers((current) => ({
                            ...current,
                            __specialist_referred__: "",
                          }))
                        }
                        type="radio"
                      />
                      <input
                        className="flex-1 rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
                        onChange={(event) =>
                          setRunMacroAnswers((current) => ({
                            ...current,
                            __specialist_referred__: event.target.value,
                          }))
                        }
                        onClick={() => {
                          const val = runMacroAnswers.__specialist_referred__;
                          if (typeof val === "string" && specialistContactNames.includes(val)) {
                            setRunMacroAnswers((current) => ({
                              ...current,
                              __specialist_referred__: "",
                            }));
                          }
                        }}
                        placeholder="Other (type specialist name)"
                        value={
                          typeof runMacroAnswers.__specialist_referred__ === "string" && !specialistContactNames.includes(runMacroAnswers.__specialist_referred__)
                            ? runMacroAnswers.__specialist_referred__
                            : ""
                        }
                      />
                    </label>
                  </div>
                </div>
              )}

              {(editingMacroPromptId
                ? runMacro.questions.filter((question) => question.id === editingMacroPromptId)
                : runMacro.questions.filter((question) =>
                    isMacroQuestionVisible(question, runMacro.questions, runMacroAnswers),
                  )
              ).map((question) => (
                <MacroPromptQuestion
                  key={question.id}
                  answers={runMacroAnswers}
                  buttonName={runMacro.buttonName}
                  question={question}
                  setAnswers={setRunMacroAnswers}
                />
              ))}
              {runMacro.questions.length === 0 && (
                <p className="text-sm text-[var(--text-muted)]">No question prompts for this macro.</p>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRunMacroId(null);
                  setEditingMacroRunId(null);
                  setEditingMacroPromptId(null);
                }}
                type="button"
              >
                Cancel
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={handleConfirmMacroRun}
                type="button"
              >
                {editingMacroRun ? "Update Existing Macro Text" : "Insert Into SOAP"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Encounters side-rail Quick Glance. Resolves Billed the same way the patient
 * page does — the sum of this patient's encounter charges when there are any,
 * otherwise the stored billed amount — then renders the shared QuickGlance.
 */
function EncounterQuickGlance({
  patient,
  notes,
  billedFallback,
  appointments,
  dischargeIndex,
  compact = false,
}: {
  /** One thin row for the encounter header (same QuickGlance, compact mode). */
  compact?: boolean;
  patient: {
    id: string;
    fullName: string;
    dateOfLoss?: string;
    xrayReferrals?: unknown[];
    mriReferrals?: unknown[];
    specialistReferrals?: unknown[];
    matrix?: Record<string, unknown>;
  };
  notes: Array<{ charges: Array<{ unitPrice: number; units: number }>; appointmentType: string; encounterDate: string }>;
  billedFallback: number;
  appointments: Array<{ appointmentType: string; status: string; date: string }>;
  dischargeIndex: DischargeIndex;
}) {
  const { getRecord: getFollowUpOverride } = usePatientFollowUpOverrides();
  const followUpOverride = getFollowUpOverride(patient.id);
  // Same visibility as the patient page's Additional Details section.
  const { sectionHidden } = useWorkspaceAccess();
  const dischargeHidden =
    (loadPatientPagePrefs().mode as Record<string, string | undefined>).additionalDetails === "hide" ||
    sectionHidden("additionalDetails");
  // The date in the Discharge box, same as every other page.
  const discharge = patientDischargeInfo(
    {
      id: patient.id,
      fullName: patient.fullName,
      matrix: { discharge: typeof patient.matrix?.discharge === "string" ? patient.matrix.discharge : "" },
    },
    dischargeIndex,
  );
  const chargesTotal = notes.reduce(
    (sum, note) => sum + note.charges.reduce((s2, c) => s2 + c.unitPrice * c.units, 0),
    0,
  );
  const initialExamRaw = patient.matrix?.initialExam;
  // The date in the Initial Exam box, same as the patient page: saved, else
  // the earliest attended New Patient visit (lib/initial-exam-date).
  const initialExam = resolveInitialExamDate(
    typeof initialExamRaw === "string" ? initialExamRaw : "",
    appointments,
    notes,
  ).date;
  return (
    <QuickGlance
      appointments={appointments}
      compact={compact}
      legacyReviewed={{
        xray: typeof patient.matrix?.xrayReviewed === "string" ? patient.matrix.xrayReviewed : undefined,
        mri: typeof patient.matrix?.mriReviewed === "string" ? patient.matrix.mriReviewed : undefined,
      }}
      billed={chargesTotal > 0 ? chargesTotal : Number(billedFallback) || 0}
      doi={patient.dateOfLoss ?? ""}
      additionalDois={extraDoisFor(patient.dateOfLoss ?? "", typeof patient.matrix?.additionalDois === "string" ? patient.matrix.additionalDois : "")}
      ie={initialExam}
      discharge={dischargeHidden ? undefined : discharge}
      mriReferrals={patient.mriReferrals}
      specialistReferrals={patient.specialistReferrals}
      xrayReferrals={patient.xrayReferrals}
      caseRefused={{
        xray: followUpOverride?.xray,
        mri: followUpOverride?.mriCt,
        specialist: followUpOverride?.specialist,
      }}
      rbSent={typeof patient.matrix?.rbSent === "string" ? patient.matrix.rbSent : ""}
    />
  );
}
