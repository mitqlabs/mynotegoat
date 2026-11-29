"use client";

import { useMemo, useState } from "react";
import { AttorneyFirmSelect } from "@/components/attorney-firm-select";
import { CaseKindChoice } from "@/components/case-kind-choice";
import { ScrollLock } from "@/components/scroll-lock";
import { TimeInput12h } from "@/components/time-input-12h";
import { UsDateInput } from "@/components/us-date-input";
import { SELF_ATTORNEY_VALUE } from "@/lib/attorney-picker";
import type { CasePopupConflict, CasePopupDraft } from "@/lib/new-patient-intake";
import { formatDobDisplay } from "@/lib/patient-folders";
import { matchesPatientListQuery } from "@/lib/patient-name-match";
import { formatUsPhoneInput } from "@/lib/phone-format";
import { to12hLabel } from "@/lib/time-12h";

export type CaseAttorneyOption = { id: string; name: string; phone: string };

export type CasePatientChoice = { id: string; name: string; dob: string };

const emptyDraft: CasePopupDraft = { attorney: "", attorneyPhone: "", dateOfLoss: "", evalDate: "", evalTime: "", kind: "" };

/**
 * New Patient "+ Case". Attorney, date of injury, and the first exam are
 * all optional. Picking a firm fills the phone. SELF is self-represented:
 * the attorney is SELF and the phone stays blank. A date of injury fills
 * the case number. Save is the parent's job (book the visit and store the
 * exam date). The chart leaves New Patient Intake only when an attorney is
 * set (SELF counts) and that exam is booked or an Initial Exam date is saved.
 */
export function NewPatientCasePopup({
  initial,
  attorneys,
  purpose,
  message,
  conflict,
  onCaseNumber,
  onDismissIssue,
  onClose,
  onSave,
  showPatientPicker = false,
  people = [],
  attachedId = "",
  onAttach,
  onNewPatient,
  askKind = false,
}: {
  initial?: CasePopupDraft;
  attorneys: CaseAttorneyOption[];
  purpose: "new" | "intake";
  message?: string;
  conflict?: CasePopupConflict | null;
  onCaseNumber: (dateOfLoss: string) => string;
  onDismissIssue: () => void;
  onClose: () => void;
  onSave: (draft: CasePopupDraft, bookAnyway: boolean) => void;
  /** List-level Add Case. Omitted on the New Patient "+ Case" popup, which stays unchanged. */
  showPatientPicker?: boolean;
  people?: CasePatientChoice[];
  attachedId?: string;
  onAttach?: (id: string) => void;
  onNewPatient?: () => void;
  /** Add Case asks PI or Cash before the case fields. The New Patient + Case popup leaves this off. */
  askKind?: boolean;
}) {
  const [draft, setDraft] = useState<CasePopupDraft>(initial ?? emptyDraft);
  const [bookAnyway, setBookAnyway] = useState(false);
  const [finder, setFinder] = useState("");
  const [needPatient, setNeedPatient] = useState("");
  const [needKind, setNeedKind] = useState("");
  const showPiFields = !askKind || draft.kind === "pi";
  const showVisit = !askKind || draft.kind === "pi" || draft.kind === "cash";
  const matches = useMemo(() => {
    const q = finder.trim();
    if (!q) return [];
    return people.filter((person) => matchesPatientListQuery(q, [person.name])).slice(0, 8);
  }, [finder, people]);
  const attached = people.find((person) => person.id === attachedId);

  const changeWhen = (patch: Partial<CasePopupDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setBookAnyway(false);
    onDismissIssue();
  };

  return (
    <div className="modal-overlay fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-black/50 px-4 py-8" data-testid="new-patient-case-popup">
      <ScrollLock />
      <form
        aria-labelledby="case-popup-title"
        className="panel-card mx-auto w-full max-w-xl overflow-hidden p-0"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (showPatientPicker && !attachedId) {
            setNeedPatient("Choose a patient.");
            return;
          }
          if (askKind && draft.kind !== "pi" && draft.kind !== "cash") {
            setNeedKind("Choose PI case or Cash case.");
            return;
          }
          onSave(draft, bookAnyway);
        }}
        role="dialog"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--line-soft)] px-5 py-4">
          <div>
            <h3 className="text-xl font-semibold" id="case-popup-title">{showPatientPicker || askKind ? "Add Case" : "+ Case"}</h3>
            {!askKind && <p className="text-sm text-[var(--text-muted)]">All of these can be left blank.</p>}
          </div>
          <button aria-label="Close" className="btn btn-secondary btn-sm" onClick={onClose} type="button">
            Close
          </button>
        </div>

        <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
          {showPatientPicker && (
            <div className="grid gap-3 sm:col-span-2">
              <div className="flex flex-wrap gap-2">
                <button className="rounded-full bg-[var(--brand-primary)] px-4 py-1.5 text-sm font-semibold text-white" type="button">
                  Existing
                </button>
                <button
                  className="rounded-full bg-[var(--bg-soft)] px-4 py-1.5 text-sm font-semibold"
                  onClick={() => onNewPatient?.()}
                  type="button"
                >
                  New
                </button>
              </div>
              <label className="grid gap-1">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Patient</span>
                <input
                  className="w-full rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2"
                  onChange={(event) => {
                    setFinder(event.target.value);
                    setNeedPatient("");
                    if (attachedId) onAttach?.("");
                  }}
                  placeholder="Search patients by name..."
                  value={attached ? attached.name : finder}
                />
              </label>
              {matches.length > 0 && !attached && (
                <ul className="max-h-56 overflow-auto rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] shadow-lg">
                  {matches.map((person) => (
                    <li key={person.id}>
                      <button
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--bg-soft)]"
                        onClick={() => {
                          onAttach?.(person.id);
                          setFinder("");
                          setNeedPatient("");
                        }}
                        type="button"
                      >
                        <span className="font-semibold">{person.name}</span>
                        <span className="text-xs text-[var(--text-muted)]">{person.dob ? formatDobDisplay(person.dob) : "No DOB"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {needPatient && <p className="text-sm font-semibold text-[#b43b34]">{needPatient}</p>}
            </div>
          )}
          {askKind && (
            <div className="grid gap-2 sm:col-span-2" data-testid="case-kind-chooser">
              <span className="text-sm font-semibold text-[var(--text-muted)]">What kind of case?</span>
              <CaseKindChoice
                onChange={(kind) => {
                  setNeedKind("");
                  setDraft((current) => ({
                    ...current,
                    kind,
                    ...(kind === "cash" ? { attorney: "", attorneyPhone: "", dateOfLoss: "" } : {}),
                  }));
                }}
                testId="case-kind"
                value={draft.kind === "pi" || draft.kind === "cash" ? draft.kind : ""}
              />
              {needKind && <p className="text-sm font-semibold text-[#b43b34]">{needKind}</p>}
            </div>
          )}
          {showPiFields && (
          <>
          <label className="grid min-w-0 gap-1 sm:col-span-2">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Attorney</span>
            <AttorneyFirmSelect
              attorney={draft.attorney}
              attorneys={attorneys}
              nameTestId="case-attorney-name"
              onCustomName={(name) => setDraft((current) => ({ ...current, attorney: name }))}
              onSelect={(choice) => {
                if (choice.type === "firm") {
                  const match = choice;
                  setDraft((current) => ({
                    ...current,
                    attorney: match.name,
                    attorneyPhone: formatUsPhoneInput(match.phone),
                  }));
                  return;
                }
                setDraft((current) => ({
                  ...current,
                  attorney: choice.type === "self" ? SELF_ATTORNEY_VALUE : "",
                  attorneyPhone: "",
                }));
              }}
              selectTestId="case-attorney"
            />
          </label>
          <label className="grid min-w-0 gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Attorney Phone</span>
            <input
              className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2"
              data-testid="case-attorney-phone"
              inputMode="numeric"
              maxLength={12}
              onChange={(event) => setDraft((current) => ({ ...current, attorneyPhone: formatUsPhoneInput(event.target.value) }))}
              placeholder="Fills from the attorney"
              value={draft.attorneyPhone}
            />
          </label>
          <label className="grid min-w-0 gap-1" data-testid="case-doi">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Date of Injury</span>
            <UsDateInput
              className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2"
              onChange={(formatted) => setDraft((current) => ({ ...current, dateOfLoss: formatted }))}
              placeholder="MM/DD/YYYY"
              value={draft.dateOfLoss}
            />
          </label>
          <label className="grid min-w-0 gap-1 sm:col-span-2">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Case #</span>
            <input
              className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 font-semibold tracking-[0.04em] text-[var(--text-main)]"
              data-testid="case-number"
              placeholder="Fills from the date of injury"
              readOnly
              value={onCaseNumber(draft.dateOfLoss)}
            />
          </label>
          </>
          )}
          {showVisit && (
          <>
          <label className="grid min-w-0 gap-1" data-testid="case-exam-date">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Initial Exam <span className="font-normal">(optional)</span></span>
            <UsDateInput
              className="w-full min-w-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2"
              onChange={(formatted) => changeWhen({ evalDate: formatted })}
              placeholder="MM/DD/YYYY"
              value={draft.evalDate}
            />
          </label>
          <label className="grid min-w-0 gap-1" data-testid="case-exam-time">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Time</span>
            <TimeInput12h
              allowEmpty
              ariaLabel="Initial exam time"
              dateIso={draft.evalDate.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$1-$2")}
              inputClassName="rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2"
              onChange={(value) => changeWhen({ evalTime: value })}
              placeholder=""
              smart
              value={draft.evalTime}
            />
          </label>
          </>
          )}
        </div>

        <div className="grid gap-2 px-5 pb-4">
          {!showPatientPicker && !askKind && (
          <p className="text-xs text-[var(--text-muted)]">
            {purpose === "intake"
              ? "Save writes this onto the chart. An exam date and time book a New Patient visit and set the Initial Exam date. They leave New Patient Intake only when an attorney is set (Self counts) and that exam is booked or an Initial Exam date is saved. Attorney alone keeps them here."
              : "Save keeps this with the new patient. Create Patient books the visit. They stay in New Patient Intake until an attorney is set (Self counts) and an Initial Exam date is saved or a New Patient visit is booked. The exam date is saved as the Initial Exam."}
          </p>
          )}
          {message && !conflict && (
            <p className="text-sm font-semibold text-[#b43b34]" role="alert">{message}</p>
          )}
          {conflict && (
            <SlotConflict
              bookAnyway={bookAnyway}
              conflict={conflict}
              onBookAnyway={setBookAnyway}
              onPick={(time) => changeWhen({ evalTime: time })}
            />
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--line-soft)] bg-[var(--bg-soft)] px-5 py-3">
          <button className="btn btn-secondary" onClick={onClose} type="button">
            Cancel
          </button>
          <button className="btn btn-primary" data-testid="case-popup-save" type="submit">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}

function SlotConflict({
  conflict,
  bookAnyway,
  onPick,
  onBookAnyway,
}: {
  conflict: CasePopupConflict;
  bookAnyway: boolean;
  onPick: (time: string) => void;
  onBookAnyway: (on: boolean) => void;
}) {
  return (
    <div className="grid gap-2 rounded-xl border border-[#efc9c5] bg-[#fdf4f3] px-3 py-2.5" data-testid="new-patient-slot-issue" role="alert">
      <p className="text-sm font-semibold text-[#b43b34]">
        {to12hLabel(conflict.time)} {conflict.reason === "outside" ? "is outside office hours that day." : "is taken."}
      </p>
      {conflict.suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-[var(--text-muted)]">{conflict.reason === "outside" ? "Open times:" : "Open nearby:"}</span>
          {conflict.suggestions.map((time) => (
            <button
              className="rounded-lg border border-[var(--line-soft)] bg-[var(--field-bg)] px-2.5 py-1 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
              data-testid="new-patient-slot-chip"
              key={time}
              onClick={() => onPick(time)}
              type="button"
            >
              {to12hLabel(time)}
            </button>
          ))}
        </div>
      )}
      {conflict.canOverride ? (
        <label className="flex items-start gap-2 text-sm" data-testid="new-patient-book-anyway">
          <input
            checked={bookAnyway}
            className="mt-0.5 h-4 w-4"
            onChange={(event) => onBookAnyway(event.target.checked)}
            type="checkbox"
          />
          <span>
            <span className="block font-semibold">Book anyway at {to12hLabel(conflict.time)}</span>
            <span className="block text-xs text-[var(--text-muted)]">
              {conflict.reason === "outside" ? "Books it outside office hours." : "Double-books this time."} Then click Save.
            </span>
          </span>
        </label>
      ) : (
        <p className="text-xs text-[var(--text-muted)]">Overrides are turned off in Settings → Schedule, so pick an open time.</p>
      )}
    </div>
  );
}
