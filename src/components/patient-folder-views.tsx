"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PERSON_AUTOSAVE_DELAY_MS, personAutosaveReady, personDraftKey } from "@/lib/person-autosave";
import { SaveCloseButtons } from "@/components/save-close-buttons";
import { softPillStyle } from "@/lib/color-utils";
import { ageOn } from "@/lib/age";
import { PatientPhotoControl } from "@/components/patient-photo-cropper";
import { formatDobDisplay, formatFolderMoney, formatPhoneDisplay, sortFolderCasesNewestFirst, splitFullName } from "@/lib/patient-folders";
import { usePatientListSortMode } from "@/hooks/use-patient-list-sort-mode";
import { sortPatientListRows } from "@/lib/patient-folder-list-sort";
import { PatientAvatar } from "@/components/patient-avatar";
import { PatientFolderFiles } from "@/components/patient-folder-files";
import { PatientTodoList, type PatientTodoDraft, type PatientTodoItem } from "@/components/patient-todo-list";
import { normalizeMaritalStatus, type MaritalStatus } from "@/lib/marital-status";
import {
  PatientPersonFields,
  isoToUsDate,
  type PatientPersonDraft,
  type PatientSexValue,
} from "@/components/patient-person-fields";
import { matchesPatientListQuery } from "@/lib/patient-name-match";
import { useCaseStatuses } from "@/hooks/use-case-statuses";
import { caseStatusLabel } from "@/lib/case-statuses";
import { formatUsPhoneInput } from "@/lib/phone-format";

export type FolderStatusColumn = { name: string; color: string; label?: string };

export type FolderListRow = {
  id: string;
  name: string;
  dob: string;
  phone: string;
  /** Case counts keyed by the office's configured status name. Missing keys count as zero. */
  counts: Record<string, number>;
  total: number;
  photo?: string;
  /** Omitted on older fixtures: treated as a PI patient. */
  hasPi?: boolean;
  hasCash?: boolean;
  /** Newest Initial Exam date across this person's cases (YYYY-MM-DD). Empty when none. */
  latestInitialExam?: string;
};

export type FolderNote = { id: string; date: string; author: string; text: string };
export type FolderTodo = { id: string; title: string; due: string };

export type FolderCaseRow = {
  id: string;
  caseNumber: string;
  dateOfInjury: string;
  initialExam: string;
  attorney: string;
  attorneyPhone: string;
  /** The office case-number string, when it differs from the short case label. */
  fileNumber?: string;
  location: string;
  status: string;
  review: string;
  lop: string;
  priorCare: string;
  discharge: string;
  billed: number;
  paid: number;
  paidDate: string;
  owed: number;
  notes: FolderNote[];
  /** Older free-form case note, shown read-only. Not a separate stored type. */
  earlierNotes?: string;
  /** ISO date used to pick the latest case. Date of injury, else when the case was created. */
  openedOn?: string;
  /** Cash when this case row is a cash case. Missing means PI. */
  kind?: "pi" | "cash";
  /** Cash package line, e.g. "8 of 12 used · 4 remaining · 10/28/26 · $640 paid". */
  summary?: string;
};

export type FolderDetail = {
  id: string;
  name: string;
  dob: string;
  phone: string;
  sex: string;
  maritalStatus: string;
  email: string;
  address: string;
  alerts: string[];
  /** Same per-person flag the case page stores as textRemindersOff. */
  textRemindersOff?: boolean;
  todos: FolderTodo[];
  notes: FolderNote[];
  cases: FolderCaseRow[];
  photo?: string;
};

const ALL_CASES = "all";

/** Small dark dropdown that limits a box to All or one of the patient's cases. */
function CaseFilter({
  choices,
  label,
  value,
  onChange,
}: {
  choices: { id: string; label: string }[];
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  if (choices.length === 0) return null;
  return (
    <select
      aria-label={`${label} case`}
      className="max-w-[9rem] rounded-lg border border-[var(--line-soft)] bg-[var(--field-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--text-main)]"
      data-testid={`patient-${label.toLowerCase().replace(/[^a-z]/g, "")}-case-filter`}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    >
      <option value={ALL_CASES}>All</option>
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}

const FIELD = "w-full rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-2 text-sm text-[var(--text-main)] outline-none focus:border-[var(--brand-primary)]";
const LABEL = "grid gap-1 text-xs font-semibold text-[var(--text-muted)]";

export function statusPillClass(status: string): string {
  if (status === "Active") return "tone-ok";
  if (status === "Submitted") return "tone-warn";
  if (status === "Paid") return "tone-info";
  if (status === "Dropped") return "tone-alert";
  if (status === "Ready To Submit") return "tone-warn";
  if (status === "Discharged") return "tone-info";
  return "tone-neutral";
}

export function StatusPill({ status }: { status: string }) {
  const { statusLabel } = useCaseStatuses();
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusPillClass(status)}`}>{statusLabel(status)}</span>;
}

function TypeBadge({ kind }: { kind: "pi" | "cash" }) {
  const cash = kind === "cash";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide text-white ${cash ? "bg-[#157bbf]" : "bg-[#1f9d60]"}`}
    >
      {cash ? "CASH" : "PI"}
    </span>
  );
}

function CountBubble({ n, color }: { n: number; color: string }) {
  const tinted = n > 0 ? softPillStyle(color) : undefined;
  return (
    <span
      className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-sm font-semibold ${tinted ? "" : "bg-[var(--bg-soft)] text-[var(--text-muted)]"}`}
      style={tinted}
    >
      {n}
    </span>
  );
}

export function PatientFolderListView({
  rows,
  statuses,
  onOpen,
  onNewPatient,
}: {
  rows: FolderListRow[];
  statuses: FolderStatusColumn[];
  onOpen: (id: string) => void;
  onNewPatient: () => void;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "pi" | "cash">("all");
  const { mode: sortMode, setMode: setSortMode } = usePatientListSortMode();
  const shown = useMemo(
    () =>
      sortPatientListRows(rows, sortMode).filter((row) => {
        if (!matchesPatientListQuery(query, [row.name, row.dob, row.phone])) return false;
        const hasPi = row.hasPi !== false;
        const hasCash = row.hasCash === true;
        if (kind === "pi") return hasPi;
        if (kind === "cash") return hasCash;
        return true;
      }),
    [kind, query, rows, sortMode],
  );
  const caseTotal = rows.reduce((sum, row) => sum + row.total, 0);
  return (
    <div className="space-y-5">
      <section className="panel-card p-4">
        <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid min-w-[12rem] flex-1 gap-1">
              <span className="text-sm font-semibold text-[var(--text-muted)]">Search</span>
              <input
                className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-2"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search patient or attorney..."
                value={query}
              />
            </label>
            <button className="btn btn-primary" onClick={onNewPatient} type="button">
              New Patient
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2" data-testid="patient-type-filter">
            {(
              [
                ["all", "All"],
                ["pi", "PI"],
                ["cash", "Cash"],
              ] as const
            ).map(([id, label]) => (
              <button
                className={`rounded-full px-4 py-1.5 text-sm font-semibold ${kind === id ? "bg-[var(--brand-primary)] text-white" : "bg-[var(--bg-soft)] text-[var(--text-main)]"}`}
                key={id}
                onClick={() => setKind(id)}
                type="button"
              >
                {label}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-2 text-sm font-semibold text-[var(--text-muted)]">
              Sort
              <select
                aria-label="Sort patients"
                className="rounded-lg border border-[var(--line-soft)] bg-[var(--field-bg)] px-2 py-1 text-sm font-semibold text-[var(--text-main)]"
                data-testid="patient-list-sort"
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === "az" || next === "za" || next === "recent") setSortMode(next);
                }}
                value={sortMode}
              >
                <option value="recent">Recent</option>
                <option value="az">A-Z</option>
                <option value="za">Z-A</option>
              </select>
            </label>
          </div>
        </div>
      </section>
      <section className="panel-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--line-soft)] px-4 py-2.5 text-sm">
          <span className="font-semibold">
            {shown.length} patient{shown.length === 1 ? "" : "s"}
          </span>
          <span className="text-[var(--text-muted)]">{caseTotal} case{caseTotal === 1 ? "" : "s"}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse">
            <thead>
              <tr className="bg-[var(--bg-soft)] text-left text-sm">
                <th className="px-4 py-3">Patient</th>
                <th className="px-4 py-3">DOB</th>
                <th className="px-4 py-3">Phone</th>
                {statuses.map((status) => (
                  <th className="px-4 py-3 text-center" key={status.name}>{status.label ?? status.name}</th>
                ))}
                <th className="px-4 py-3 text-center">Total</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr className="border-t border-[var(--line-soft)]" key={row.id}>
                  <td className="px-4 py-3">
                    <button className="inline-flex items-center gap-2 font-semibold text-[var(--brand-primary)] underline" onClick={() => onOpen(row.id)} type="button">
                      <PatientAvatar name={row.name} photo={row.photo} />
                      {row.name}
                    </button>
                  </td>
                  <td className="px-4 py-3">{formatDobDisplay(row.dob)}</td>
                  <td className="px-4 py-3">{formatPhoneDisplay(row.phone)}</td>
                  {statuses.map((status) => (
                    <td className="px-4 py-3 text-center" key={status.name}>
                      <CountBubble color={status.color} n={row.counts[status.name] ?? 0} />
                    </td>
                  ))}
                  <td className="px-4 py-3 text-center font-semibold">{row.total}</td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr className="border-t border-[var(--line-soft)]">
                  <td className="px-4 py-5 text-sm text-[var(--text-muted)]" colSpan={4 + statuses.length}>
                    No patients match that search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function PatientFolderPageView({
  folder,
  backLabel = "Patient List",
  onBack,
  onSaveAndClose,
  onOpenCase,
  onAddCase,
  onSavePerson,
  onAddNote,
  onAddAlert,
  todoItems,
  onToggleTodo,
  onAddTodo,
  onSavePhoto,
}: {
  folder: FolderDetail;
  /** The list this page returns to. Defaults to Patient List. */
  backLabel?: string;
  onBack: () => void;
  /** After Patient Info is saved. Falls back to onBack. */
  onSaveAndClose?: (name: string) => void;
  onOpenCase: (caseId: string) => void;
  onAddCase: () => void;
  onSavePerson: (next: PatientPersonDraft) => void | Promise<void>;
  onAddNote: (draft: { text: string; caseId?: string }) => void;
  onAddAlert: (text: string) => void;
  todoItems: PatientTodoItem[];
  onToggleTodo: (id: string) => void;
  onAddTodo: (draft: PatientTodoDraft) => string;
  onSavePhoto: (dataUrl: string) => void;
}) {
  const parts = splitFullName(folder.name);
  const sex: PatientSexValue =
    folder.sex === "Male" || folder.sex === "Female" || folder.sex === "Other" ? folder.sex : "";
  const marital = normalizeMaritalStatus(folder.maritalStatus) ?? "";
  const folderPersonDraft = (): PatientPersonDraft => ({
    firstName: parts.firstName,
    lastName: parts.lastName,
    dob: isoToUsDate(folder.dob),
    phone: formatUsPhoneInput(folder.phone),
    sex,
    maritalStatus: marital as MaritalStatus | "",
    email: folder.email,
    address: folder.address,
    textRemindersOff: folder.textRemindersOff === true,
  });
  const [person, setPerson] = useState<PatientPersonDraft>(folderPersonDraft);
  const [note, setNote] = useState("");
  const [noteCaseId, setNoteCaseId] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [alertDraft, setAlertDraft] = useState("");
  const [addingAlert, setAddingAlert] = useState(false);
  const [notesCase, setNotesCase] = useState(ALL_CASES);
  const [todoCase, setTodoCase] = useState(ALL_CASES);
  const [closing, setClosing] = useState(false);
  // Person auto-save (Mike, 12/17): Patient Info saves by itself a moment
  // after typing stops and before leaving (open a case, back, refresh), so
  // DOB / Sex / Marital Status / Address are never lost for want of Save.
  const savedPersonKeyRef = useRef(personDraftKey(person));
  const pendingSaveCountRef = useRef(0);
  const personRef = useRef(person);
  personRef.current = person;
  useEffect(() => {
    if (pendingSaveCountRef.current > 0) return;
    const next = folderPersonDraft();
    if (personDraftKey(personRef.current) !== savedPersonKeyRef.current) return;
    if (personDraftKey(next) === savedPersonKeyRef.current) return;
    setPerson(next);
    savedPersonKeyRef.current = personDraftKey(next);
    // Take in folder values that arrived after this page opened, unless the user is editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- folder fields are the outside source
  }, [folder.dob, folder.phone, folder.sex, folder.maritalStatus, folder.email, folder.address, folder.name, folder.textRemindersOff]);
  const onSavePersonRef = useRef(onSavePerson);
  onSavePersonRef.current = onSavePerson;
  const personTimerRef = useRef<number | null>(null);
  const flushPerson = async (): Promise<void> => {
    if (personTimerRef.current !== null) {
      window.clearTimeout(personTimerRef.current);
      personTimerRef.current = null;
    }
    const current = personRef.current;
    const key = personDraftKey(current);
    if (key === savedPersonKeyRef.current) return;
    if (!personAutosaveReady(current.dob)) return;
    savedPersonKeyRef.current = key;
    pendingSaveCountRef.current += 1;
    try {
      await onSavePersonRef.current(current);
    } finally {
      pendingSaveCountRef.current = Math.max(0, pendingSaveCountRef.current - 1);
    }
  };
  const flushPersonRef = useRef(flushPerson);
  flushPersonRef.current = flushPerson;
  useEffect(() => {
    if (personDraftKey(person) === savedPersonKeyRef.current) return;
    if (personTimerRef.current !== null) window.clearTimeout(personTimerRef.current);
    personTimerRef.current = window.setTimeout(() => {
      personTimerRef.current = null;
      void flushPersonRef.current();
    }, PERSON_AUTOSAVE_DELAY_MS);
  }, [person]);
  useEffect(() => {
    const onLeave = () => void flushPersonRef.current();
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      void flushPersonRef.current();
    };
  }, []);
  const leaveAfterSave = (go: () => void) => {
    void flushPersonRef.current().finally(go);
  };
  const [savedFlash, setSavedFlash] = useState(false);
  const savePersonNow = async () => {
    if (closing) return;
    setClosing(true);
    try {
      if (personTimerRef.current !== null) {
        window.clearTimeout(personTimerRef.current);
        personTimerRef.current = null;
      }
      savedPersonKeyRef.current = personDraftKey(person);
      pendingSaveCountRef.current += 1;
      try {
        await onSavePerson(person);
      } finally {
        pendingSaveCountRef.current = Math.max(0, pendingSaveCountRef.current - 1);
      }
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2500);
    } finally {
      setClosing(false);
    }
  };
  const closeAfterSave = async () => {
    if (closing) return;
    setClosing(true);
    try {
      await flushPersonRef.current();
      savedPersonKeyRef.current = personDraftKey(person);
      pendingSaveCountRef.current += 1;
      try {
        await onSavePerson(person);
      } finally {
        pendingSaveCountRef.current = Math.max(0, pendingSaveCountRef.current - 1);
      }
      const savedName =
        [person.lastName, person.firstName].map((part) => part.trim()).filter(Boolean).join(", ") || folder.name;
      if (onSaveAndClose) onSaveAndClose(savedName);
      else onBack();
    } finally {
      setClosing(false);
    }
  };
  const age = ageOn(folder.dob);
  const hasCash = folder.cases.some((row) => row.kind === "cash");
  const hasPi = folder.cases.some((row) => row.kind !== "cash");
  const shownNotes = [
    ...folder.notes.map((entry) => ({
      key: entry.id,
      caseId: undefined as string | undefined,
      label: "General",
      date: entry.date,
      author: entry.author,
      text: entry.text,
    })),
    ...folder.cases.flatMap((row) => [
      ...row.notes.map((entry) => ({
        key: entry.id,
        caseId: row.id as string | undefined,
        label: row.caseNumber,
        date: entry.date,
        author: entry.author,
        text: entry.text,
      })),
      ...(row.earlierNotes?.trim()
        ? [{ key: `${row.id}-earlier`, caseId: row.id as string | undefined, label: row.caseNumber, date: "", author: "", text: row.earlierNotes.trim() }]
        : []),
    ]),
  ];
  const visibleNotes = notesCase === ALL_CASES ? shownNotes : shownNotes.filter((entry) => entry.caseId === notesCase);
  const visibleTodos = todoCase === ALL_CASES ? todoItems : todoItems.filter((item) => item.caseId === todoCase);
  const caseChoices = folder.cases.map((row) => ({ id: row.id, label: row.kind === "cash" ? "Cash" : row.caseNumber }));
  return (
    <div className="space-y-2" data-testid="patient-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <PatientPhotoControl caseIds={folder.cases.map((row) => row.id)} name={folder.name} onSave={onSavePhoto} photo={folder.photo} />
          <div className="min-w-0">
            <button className="text-xs font-semibold text-[var(--text-muted)] underline" data-testid="patient-page-back" onClick={() => leaveAfterSave(onBack)} type="button">
              {backLabel}
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-semibold text-[var(--text-main)]">
                {folder.name}
                {age !== null && (
                  <span className="whitespace-nowrap tabular-nums">
                    {" · "}
                    {age}
                  </span>
                )}
              </h2>
              {hasCash && <TypeBadge kind="cash" />}
              {hasPi && <TypeBadge kind="pi" />}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary" data-testid="patient-add-case" onClick={() => leaveAfterSave(onAddCase)} type="button">
            Add Case
          </button>
          <SaveCloseButtons
            closeTestId="patient-close"
            disabled={closing}
            onClose={() => void closeAfterSave()}
            onSave={() => void savePersonNow()}
            saveTestId="patient-save"
            saved={savedFlash}
            saving={closing}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-2 md:grid-cols-2 xl:grid-cols-3" data-testid="patient-top-row">
        <div className="grid min-h-0 min-w-0 gap-2 md:h-[34rem] md:grid-rows-[minmax(0,3fr)_minmax(0,1fr)] xl:h-[40rem]" data-testid="patient-col-info">
      <section className="panel-card flex min-h-0 flex-col overflow-hidden p-3" data-testid="patient-info-box">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="font-semibold text-[var(--text-main)]">Patient Info</h3>
          <button
            className="rounded-full border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-1 text-sm font-semibold text-[var(--text-main)]"
            data-testid="patient-info-save"
            onClick={() => {
              savedPersonKeyRef.current = personDraftKey(person);
              pendingSaveCountRef.current += 1;
              void Promise.resolve(onSavePerson(person)).finally(() => {
                pendingSaveCountRef.current = Math.max(0, pendingSaveCountRef.current - 1);
              });
            }}
            type="button"
          >
            Save
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PatientPersonFields onChange={setPerson} value={person} />
        </div>
      </section>
          <section className="panel-card flex min-h-0 max-h-56 flex-col overflow-hidden p-3 md:max-h-none" data-testid="patient-alerts-box">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="font-semibold">Alerts</h3>
              <button className="text-xs font-semibold text-[var(--brand-primary)]" onClick={() => setAddingAlert((open) => !open)} type="button">
                {addingAlert ? "Cancel" : "+ Add"}
              </button>
            </div>
            {addingAlert && (
              <form
                className="mb-2 flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = alertDraft.trim().toUpperCase();
                  if (!text) return;
                  onAddAlert(text);
                  setAlertDraft("");
                  setAddingAlert(false);
                }}
              >
                <input
                  className="min-w-0 flex-1 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-1.5 text-sm text-[var(--text-main)]"
                  onChange={(event) => setAlertDraft(event.target.value)}
                  placeholder="Add Patient Alert (Ex: Hx of Cancer, Broken Rib, etc.)"
                  value={alertDraft}
                />
                <button className="tone-warn rounded-lg border px-3 py-1.5 text-sm font-bold" type="submit">
                  + Alert
                </button>
              </form>
            )}
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {folder.alerts.map((alert, index) => (
                <li className="py-1" key={`${alert}-${index}`}>
                  <span className="tone-warn inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-sm font-bold">
                    ⚠ {alert}
                  </span>
                </li>
              ))}
              {folder.alerts.length === 0 && <li className="py-1 text-sm text-[var(--text-muted)]">No alerts.</li>}
            </ul>
          </section>
        </div>
        <div className="grid min-h-0 min-w-0 gap-2 md:h-[34rem] md:grid-rows-[minmax(0,1fr)_minmax(0,1fr)] xl:h-[40rem]" data-testid="patient-col-notes">
        <section className="panel-card flex min-h-0 min-w-0 max-h-96 flex-col overflow-hidden p-3 md:max-h-none" data-testid="patient-notes-box">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="font-semibold">Notes</h3>
            <div className="flex items-center gap-2">
              <CaseFilter choices={caseChoices} label="Notes" onChange={setNotesCase} value={notesCase} />
              <button className="text-xs font-semibold text-[var(--brand-primary)]" onClick={() => setAddingNote((open) => !open)} type="button">
                {addingNote ? "Cancel" : "+ Add"}
              </button>
            </div>
          </div>
          {addingNote && (
            <form
              className="mb-2 grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!note.trim()) return;
                onAddNote({ text: note.trim(), caseId: noteCaseId || undefined });
                setNote("");
                setNoteCaseId("");
                setAddingNote(false);
              }}
            >
              <label className="grid gap-1">
                <span className="text-xs font-semibold text-[var(--text-muted)]">Case</span>
                <select
                  className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-2 text-sm"
                  onChange={(event) => setNoteCaseId(event.target.value)}
                  value={noteCaseId}
                >
                  <option value="">General (no case)</option>
                  {folder.cases.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.kind === "cash" ? "Cash" : row.caseNumber}
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                className={`${FIELD} min-h-[64px]`}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Type a note…"
                value={note}
              />
              <div className="flex justify-end">
                <button className="btn btn-primary btn-sm" disabled={!note.trim()} type="submit">
                  Add note
                </button>
              </div>
            </form>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto text-sm">
            {visibleNotes.length === 0 && <p className="py-1 text-[var(--text-muted)]">No notes.</p>}
            {visibleNotes.map((entry) => (
              <div className="border-b border-[var(--line-soft)] py-1.5 last:border-0" key={entry.key}>
                <p>
                  <span className="text-xs font-semibold text-[var(--text-muted)]">{entry.label}</span>
                  {entry.date && <span className="ml-2 font-semibold">{entry.date}</span>}
                  {entry.author && <span className="ml-2 font-semibold text-[var(--brand-primary)]">{entry.author}</span>}
                </p>
                <p className="whitespace-pre-wrap break-words">{entry.text}</p>
              </div>
            ))}
          </div>
        </section>
          <section className="panel-card flex min-h-0 max-h-80 flex-col overflow-hidden p-3 md:max-h-none" data-testid="patient-todo-box">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="font-semibold">To-Do</h3>
              <CaseFilter choices={caseChoices} label="To-Do" onChange={setTodoCase} value={todoCase} />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <PatientTodoList
                cases={folder.cases.map((row) => ({ id: row.id, caseNumber: row.kind === "cash" ? "Cash" : row.caseNumber }))}
                items={visibleTodos}
                onAdd={onAddTodo}
                onToggle={onToggleTodo}
              />
            </div>
          </section>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col md:col-span-2 md:h-[24rem] xl:col-span-1 xl:h-[40rem]" data-testid="patient-col-files">
          <PatientFolderFiles
            cases={folder.cases.map((row) => ({
              id: row.id,
              label: row.caseNumber,
              kind: row.kind === "cash" ? "cash" : "pi",
              sortAt: row.openedOn ?? "",
              date: row.dateOfInjury,
              firm: row.attorney,
            }))}
            className="min-h-0 flex-1"
          />
        </div>
      </div>

      <div>
        {folder.cases.length > 0 && (
          <section className="panel-card min-w-0 p-3" data-testid="patient-cases">
            <h3 className="mb-2 font-semibold">Cases</h3>
            <ul className="grid max-h-64 gap-1 overflow-y-auto">
              {sortFolderCasesNewestFirst(folder.cases).map((row) => {
                const cash = row.kind === "cash";
                return (
                  <li key={row.id}>
                    <button
                      className={`flex w-full items-center gap-2 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-panel)] px-2 py-1.5 text-left text-sm text-[var(--text-main)] ${cash ? "" : "border-l-4 border-l-[#1f9d60]"}`}
                      onClick={() => leaveAfterSave(() => onOpenCase(row.id))}
                      type="button"
                    >
                      <TypeBadge kind={cash ? "cash" : "pi"} />
                      {cash ? (
                        <span className="min-w-0 flex-1 truncate">{row.summary || "Cash"}</span>
                      ) : (
                        <>
                          <span className="font-semibold">{row.caseNumber}</span>
                          <span className="text-[var(--text-muted)]">{row.dateOfInjury}</span>
                          <span className="min-w-0 flex-1 truncate">{row.attorney}</span>
                          <StatusPill status={row.status} />
                        </>
                      )}
                      <span className="ml-auto shrink-0 font-semibold text-[var(--brand-ink)]">Open</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

export function PatientFolderCaseView({
  patientName,
  person,
  row,
  onViewPatient,
  onBack,
}: {
  patientName: string;
  person: { dob: string; phone: string; email: string; address: string; photo?: string };
  row: FolderCaseRow;
  onViewPatient: () => void;
  onBack: () => void;
}) {
  const show = (value: string) => value.trim() || "—";
  const { statusLabel } = useCaseStatuses();
  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--text-muted)]">
        <button className="font-semibold" onClick={onBack} type="button">Patient List</button>
        <span> · </span>
        <button className="font-semibold text-[var(--brand-ink)]" onClick={onViewPatient} type="button">{patientName}</button>
        <span> · Case {row.caseNumber}</span>
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-[var(--text-main)]">{patientName}</h2>
          <p className="text-sm text-[var(--text-muted)]">
            Case {row.caseNumber} · {statusLabel(row.status)} · Date of injury {row.dateOfInjury} · Initial exam {row.initialExam}
          </p>
        </div>
        <button className="rounded-full border border-[var(--line-soft)] bg-[var(--bg-panel)] px-4 py-2 text-sm font-semibold" onClick={onViewPatient} type="button">
          View Patient
        </button>
      </div>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-[var(--line-soft)] bg-[var(--bg-soft)] px-4 py-3">
        <div className="flex items-start gap-3">
          {person.photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt="" className="h-12 w-12 rounded-xl object-cover" src={person.photo} />
          ) : null}
          <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">From the patient page</p>
          <p className="mt-1 text-sm text-[var(--text-main)]">
            <span className="font-semibold">DOB</span> {formatDobDisplay(person.dob)}
            <span> · </span>
            <span className="font-semibold">Phone</span> {formatPhoneDisplay(person.phone)}
            <span> · </span>
            <span className="font-semibold">Email</span> {person.email || "—"}
          </p>
          <p className="text-sm text-[var(--text-main)]">
            <span className="font-semibold">Address</span> {person.address || "—"}
          </p>
          </div>
        </div>
        <button className="rounded-full border border-[var(--line-soft)] bg-[var(--bg-panel)] px-4 py-2 text-sm font-semibold text-[var(--brand-ink)]" onClick={onViewPatient} type="button">
          Edit on patient page
        </button>
      </section>

      <section className="rounded-2xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-4">
        <div className="mb-3">
          <h3 className="font-semibold">Case Info</h3>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <ReadOnly label="Attorney" value={row.attorney} />
          <ReadOnly label="Attorney Phone" value={formatPhoneDisplay(row.attorneyPhone)} />
          <ReadOnly label="Case #" value={row.fileNumber || row.caseNumber.replace(/^#/, "")} />
          <ReadOnly label="Date of Injury" value={row.dateOfInjury} />
          <ReadOnly label="Initial Exam" value={row.initialExam} />
          <ReadOnly label="Location" value={row.location} />
          <ReadOnly label="Case Status" value={statusLabel(row.status)} />
        </div>
      </section>

      <section className="rounded-2xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-4">
        <div className="mb-3">
          <h3 className="font-semibold">Additional Details</h3>
        </div>
        <div className="grid gap-3 md:grid-cols-4">
          <ReadOnly label="Review" value={show(row.review)} />
          <ReadOnly label="LOP" value={show(row.lop)} />
          <ReadOnly label="Prior Care" value={show(row.priorCare)} />
          <ReadOnly label="Discharge" value={show(row.discharge)} />
          <ReadOnly label="Billed" value={formatFolderMoney(row.billed)} />
          <ReadOnly label="Paid Date" value={show(row.paidDate)} />
          <ReadOnly label="Paid Amount" value={row.paid ? formatFolderMoney(row.paid) : "—"} />
          <ReadOnly label="Owed" value={formatFolderMoney(row.owed)} />
        </div>
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="panel-card p-4">
          <div className="mb-2">
            <h3 className="font-semibold">Notes</h3>
          </div>
          <ul className="divide-y divide-[var(--line-soft)]">
            {row.notes.map((entry) => (
              <li className="py-2" key={entry.id}>
                <p className="text-sm">
                  <span className="font-semibold text-[var(--brand-ink)]">{entry.date}</span>
                  {entry.author && <span className="ml-2 font-semibold text-[var(--brand-ink)]">{entry.author}</span>}
                </p>
                <p className="text-sm">{entry.text}</p>
              </li>
            ))}
            {row.notes.length === 0 && <li className="py-2 text-sm text-[var(--text-muted)]">No notes on this case.</li>}
          </ul>
        </section>
        <section className="panel-card p-4">
          <div className="mb-2">
            <h3 className="font-semibold">Billing for this case</h3>
          </div>
          <dl className="divide-y divide-[var(--line-soft)] text-sm">
            <div className="flex justify-between py-2"><dt>Total billed</dt><dd className="font-semibold">{formatFolderMoney(row.billed)}</dd></div>
            <div className="flex justify-between py-2"><dt>Total paid</dt><dd className="font-semibold">{formatFolderMoney(row.paid)}</dd></div>
            <div className="flex justify-between py-2"><dt>Balance</dt><dd className="font-semibold text-[var(--brand-ink)]">{formatFolderMoney(row.owed)}</dd></div>
          </dl>
        </section>
      </div>
    </div>
  );
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <label className={LABEL}>
      {label}
      <div className={`${FIELD} theme-field`}>{value || "—"}</div>
    </label>
  );
}

export type CaseListEntry = {
  id: string;
  folderId: string;
  name: string;
  dateOfInjury: string;
  initialExam: string;
  attorney: string;
  status: string;
  caseNumber: string;
  phone: string;
  address: string;
  kind: "pi" | "cash";
};

export function CaseListPreviewView({
  rows,
  onOpen,
}: {
  rows: CaseListEntry[];
  onOpen: (row: CaseListEntry) => void;
}) {
  const [section, setSection] = useState<"pi" | "cash" | "todo">("pi");
  const [query, setQuery] = useState("");
  const shown = rows.filter((row) => {
    if (section === "cash" && row.kind !== "cash") return false;
    if (section === "pi" && row.kind !== "pi") return false;
    if (section === "todo") return false;
    return matchesPatientListQuery(query, [row.name, row.attorney, row.caseNumber, row.phone, row.address]);
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-[var(--text-main)]">Case List</h2>
        </div>
        <button className="rounded-full bg-[var(--btn-bg,var(--brand-primary))] px-4 py-2 text-sm font-semibold text-white" type="button">
          New Case
        </button>
      </div>
      <section className="rounded-2xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-4">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["pi", "Personal Injury"],
              ["cash", "Cash / Other"],
              ["todo", "To-Do"],
            ] as const
          ).map(([id, label]) => (
            <button
              className={`rounded-full px-4 py-2 text-sm font-semibold ${section === id ? "bg-[var(--btn-bg,var(--brand-primary))] text-white" : "bg-[var(--bg-soft)] text-[var(--text-main)]"}`}
              key={id}
              onClick={() => setSection(id)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className={`${LABEL} md:col-span-4`}>
            Search
            <input className={FIELD} onChange={(event) => setQuery(event.target.value)} placeholder="Search patient or attorney..." value={query} />
          </label>
          <ReadOnly label="Initial Exam — year / months" value="2026 · All months" />
          <ReadOnly label="Attorney" value="All attorneys" />
          <ReadOnly label="Status" value="All" />
          <ReadOnly label="Review" value="All" />
        </div>
      </section>
      <section className="rounded-2xl border border-[var(--line-soft)] bg-[var(--bg-panel)]">
        <div className="flex items-center justify-between px-4 py-3">
          <p className="text-sm font-semibold">{section === "todo" ? "To-Do lives on the patient" : `${shown.length} cases`}</p>
          <span className="rounded-full border border-[var(--line-soft)] px-3 py-1 text-xs font-semibold text-[var(--text-muted)]">Print</span>
        </div>
        {section === "todo" ? (
          <p className="px-4 pb-4 text-sm text-[var(--text-muted)]">General to-dos are on the patient page. They are not tied to a case, and they are not mixed into case notes.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[var(--bg-soft)] text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Date of injury</th>
                  <th className="px-4 py-3">Initial exam</th>
                  <th className="px-4 py-3">Attorney</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Case #</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr className="border-t border-[var(--line-soft)]" key={row.id}>
                    <td className="px-4 py-3">
                      <button className="font-semibold text-[var(--brand-ink)]" onClick={() => onOpen(row)} type="button">{row.name}</button>
                      <p className="text-xs text-[var(--text-muted)]">{formatPhoneDisplay(row.phone)}</p>
                    </td>
                    <td className="px-4 py-3">{row.dateOfInjury}</td>
                    <td className="px-4 py-3">{row.initialExam}</td>
                    <td className="px-4 py-3">{row.attorney}</td>
                    <td className="px-4 py-3"><StatusPill status={row.status} /></td>
                    <td className="px-4 py-3 font-semibold">{row.caseNumber}</td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td className="px-4 py-8 text-center text-[var(--text-muted)]" colSpan={6}>No cases in this view.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
