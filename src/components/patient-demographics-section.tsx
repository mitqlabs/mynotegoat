"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PatientsByLocationCard } from "@/components/patients-by-location-card";
import { useRememberedOpen } from "@/components/remembered-open";
import { UsDateInput, isoToUsDate } from "@/components/us-date-input";
import { onLocalChange } from "@/lib/local-sync";
import { PATIENTS_STORAGE_KEY, patients as livePatients, savePatientDemographicsById } from "@/lib/mock-data";
import {
  DEMOGRAPHIC_SECTIONS,
  NO_DOB_LABEL,
  dobInputToIso,
  noDobPatients,
  rowsWithFixesToShow,
  sectionsOpenedByLocationHash,
  sexLabel,
  sexNotSetPatients,
  summarizeAge,
  summarizeSex,
  withSavedDemographics,
  type DemographicRow,
} from "@/lib/patient-demographics";
import { PATIENT_FOLDERS_KEY } from "@/lib/patient-folder-store";
import type { LocationPatient } from "@/lib/patient-locations";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { useCaseStatuses } from "@/hooks/use-case-statuses";

export type DemographicSource = LocationPatient & { sex?: string | null; dob?: string | null };

/**
 * The Statistics page can hold a stale copy of each patient (captured before
 * the folder overlay paints sex/DOB, or from an older object after a cloud
 * reload). Re-read those fields from the live patient list whenever the
 * patients or folder records change, so counts match the patient file.
 */
function useLivePersonFields(patients: DemographicSource[]): DemographicSource[] {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const bump = () => setRevision((value) => value + 1);
    const stopPatients = onLocalChange(PATIENTS_STORAGE_KEY, bump);
    const stopFolders = onLocalChange(PATIENT_FOLDERS_KEY, bump);
    return () => {
      stopPatients();
      stopFolders();
    };
  }, []);
  return useMemo(() => {
    void revision;
    const byId = new Map(livePatients.map((patient) => [patient.id, patient]));
    return patients.map((patient) => {
      const live = byId.get(patient.id);
      if (!live) return patient;
      return { ...patient, sex: live.sex, dob: live.dob, fullName: live.fullName, address: live.address };
    });
  }, [patients, revision]);
}

function Chevron({ open }: { open: boolean }) {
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

function SectionToggle({
  title,
  open,
  onToggle,
  className,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  className: string;
}) {
  return (
    <button aria-expanded={open} className={`flex w-full items-center gap-2 text-left ${className}`} onClick={onToggle} type="button">
      <Chevron open={open} />
      <span>{title}</span>
    </button>
  );
}

function DemographicBars({
  rows,
  heading,
  fixKey,
  renderFix,
}: {
  rows: DemographicRow[];
  heading: string;
  /** The Not set / No DOB row. Clicking it lists those patients, like No address under Location. */
  fixKey?: string;
  renderFix?: () => ReactNode;
}) {
  const [fixOpen, setFixOpen] = useState(false);
  const visible = rowsWithFixesToShow(rows);
  const max = Math.max(1, ...visible.map((row) => row.count));
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return (
    <div>
      <div className="mb-2 text-sm text-[#57758b]">
        Total: <b className="text-[var(--text-main,#172a3a)]">{total} patient{total === 1 ? "" : "s"}</b>
      </div>
      <table className="w-full border-collapse text-[15px]">
        <thead>
          <tr className="border-b border-[#d7e6f1] text-left text-xs uppercase tracking-wide text-[#57758b]">
            <th className="px-1.5 py-2">{heading}</th>
            <th />
            <th className="px-1.5 py-2 text-right">Patients</th>
            <th className="px-1.5 py-2 text-right">%</th>
          </tr>
        </thead>
        <tbody>
          {visible.flatMap((row) => {
            const muted = row.key === "Not set" || row.key === "No DOB";
            // Hidden when the count is 0, so the list only appears when there is someone to fix.
            const fixable = !!renderFix && row.key === fixKey && row.count > 0;
            const open = fixable && fixOpen;
            return [
              <tr
                className={`border-b border-[#eef3f8] ${fixable ? "cursor-pointer hover:bg-[#f5fafd]" : ""}`}
                data-testid={fixable ? `demographics-fix-${heading.toLowerCase()}` : undefined}
                key={row.key}
                onClick={fixable ? () => setFixOpen((v) => !v) : undefined}
                title={fixable ? "List these patients" : undefined}
              >
                <td className={`w-[230px] px-1.5 py-2.5 font-semibold ${muted ? "italic text-[#57758b]" : ""}`}>{row.label}</td>
                <td className="px-1.5 py-2.5">
                  <div className="h-3 rounded-md bg-[#eef6fb]">
                    <div
                      className={`h-3 rounded-md ${muted ? "bg-[#b7cad8]" : "bg-gradient-to-r from-[#0d79bf] to-[#1aa0a2]"}`}
                      style={{ width: `${(row.count / max) * 100}%` }}
                    />
                  </div>
                </td>
                <td className="w-[60px] px-1.5 py-2.5 text-right font-bold tabular-nums">{row.count}</td>
                <td className="w-14 px-1.5 py-2.5 text-right tabular-nums text-[#57758b]">{row.percent}%</td>
              </tr>,
              open ? (
                <tr key={`${row.key}-list`}>
                  <td className="px-1.5 pb-3 pt-1" colSpan={4}>
                    {renderFix()}
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

type SavedDemographics = Record<string, { sex?: string; dob?: string }>;

function PatientLink({ patient }: { patient: DemographicSource }) {
  const { statusLabel } = useCaseStatuses();
  return (
    <span className="min-w-0 flex-1">
      <Link className="text-[var(--brand-primary)] hover:underline" href={`/patients/${patient.id}`}>
        {patient.fullName}
      </Link>
      <span className="ml-1 text-xs text-[#9ab0c1]">{statusLabel(patient.caseStatus)}</span>
    </span>
  );
}

/** The patients in the row when it was opened. Fixed ones stay put so the list doesn't jump. */
function useFrozenList(people: DemographicSource[], all: DemographicSource[]): DemographicSource[] {
  const [ids] = useState(() => people.map((p) => p.id));
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  return ids.map((id) => byId.get(id)).filter((p): p is DemographicSource => !!p);
}

function SavedCheck() {
  return (
    <span aria-label="Saved" className="text-sm font-bold text-[#1aa0a2]" title="Saved to the patient file">
      ✓
    </span>
  );
}

/** Not set under Male/Female: a Male | Female switch per patient. Each flip saves to that patient's file. */
function SexFixList({
  people,
  all,
  canEdit,
  onSave,
}: {
  people: DemographicSource[];
  all: DemographicSource[];
  canEdit: boolean;
  onSave: (id: string, sex: "Male" | "Female") => Promise<boolean>;
}) {
  const list = useFrozenList(people, all);
  const [status, setStatus] = useState<Record<string, "saving" | "saved" | "error">>({});
  const [pending, setPending] = useState<Record<string, "Male" | "Female">>({});
  const save = async (id: string, option: "Male" | "Female") => {
    setPending((current) => ({ ...current, [id]: option }));
    setStatus((current) => ({ ...current, [id]: "saving" }));
    const ok = await onSave(id, option);
    setStatus((current) => ({ ...current, [id]: ok ? "saved" : "error" }));
    if (ok) {
      setPending((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  };
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="sex-not-set-list">
      {list.map((p) => {
        const stored = sexLabel(p.sex);
        const value = pending[p.id] ?? (stored === "Male" || stored === "Female" ? stored : "");
        const rowStatus = status[p.id];
        return (
          <li className="flex flex-wrap items-center gap-2" key={p.id}>
            <PatientLink patient={p} />
            <span aria-label={`Sex for ${p.fullName}`} className="flex rounded-[10px] bg-[var(--bg-soft)] p-[3px]" role="radiogroup">
              {(["Male", "Female"] as const).map((option) => (
                <button
                  aria-busy={rowStatus === "saving" && pending[p.id] === option}
                  aria-checked={value === option}
                  className={`rounded-lg px-3 py-1 text-sm font-semibold disabled:cursor-not-allowed ${
                    value === option ? "bg-[var(--btn-bg,var(--brand-primary))] text-white" : "text-[#57758b]"
                  }`}
                  disabled={!canEdit || rowStatus === "saving"}
                  key={option}
                  onClick={() => {
                    if (value === option && rowStatus !== "error") return;
                    void save(p.id, option);
                  }}
                  role="radio"
                  type="button"
                >
                  {option}
                </button>
              ))}
            </span>
            <span className="min-w-4">
              {rowStatus === "saved" && <SavedCheck />}
              {rowStatus === "error" && (
                <button
                  className="text-xs font-semibold text-[#c45c26] hover:underline"
                  onClick={() => {
                    const option = pending[p.id];
                    if (option) void save(p.id, option);
                  }}
                  type="button"
                >
                  Retry
                </button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** No DOB under Age: a date of birth box per patient. Enter or leaving the box saves a valid date to the patient file. */
function DobFixList({
  people,
  all,
  canEdit,
  onSave,
}: {
  people: DemographicSource[];
  all: DemographicSource[];
  canEdit: boolean;
  onSave: (id: string, dobIso: string) => Promise<boolean>;
}) {
  const list = useFrozenList(people, all);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savedIso, setSavedIso] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Record<string, "saving" | "saved" | "error">>({});
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="no-dob-list">
      {list.map((p) => {
        const draft = drafts[p.id] ?? (savedIso[p.id] ? isoToUsDate(savedIso[p.id]) : p.dob ? isoToUsDate(p.dob) : "");
        const iso = dobInputToIso(draft);
        const bad = draft.length === 10 && !iso;
        const rowStatus = status[p.id];
        const save = async () => {
          if (!iso || iso === savedIso[p.id]) return;
          setStatus((current) => ({ ...current, [p.id]: "saving" }));
          const ok = await onSave(p.id, iso);
          setStatus((current) => ({ ...current, [p.id]: ok ? "saved" : "error" }));
          if (ok) setSavedIso((s) => ({ ...s, [p.id]: iso }));
        };
        return (
          <li className="flex flex-wrap items-center gap-2" key={p.id}>
            <PatientLink patient={p} />
            <span className="w-40">
              <UsDateInput
                className={`rounded-xl border bg-white px-3 py-1.5 ${bad ? "border-red-500" : "border-[var(--line-soft)]"}`}
                disabled={!canEdit || rowStatus === "saving"}
                onBlur={() => void save()}
                onChange={(value) => setDrafts((d) => ({ ...d, [p.id]: value }))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void save();
                }}
                value={draft}
              />
            </span>
            <span className="min-w-4">
              {rowStatus === "saved" && savedIso[p.id] === iso && <SavedCheck />}
              {rowStatus === "error" && (
                <button className="text-xs font-semibold text-[#c45c26] hover:underline" onClick={() => void save()} type="button">
                  Retry
                </button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Patient Demographics on Statistics. Location is the existing card.
 * Sex and age use that card's patient list (not the year / attorney /
 * status filters — the location card does not use them either).
 */
export function PatientDemographicsSection({ patients, statuses }: { patients: DemographicSource[]; statuses: string[] }) {
  const main = useRememberedOpen(DEMOGRAPHIC_SECTIONS.main);
  const location = useRememberedOpen(DEMOGRAPHIC_SECTIONS.location);
  const sex = useRememberedOpen(DEMOGRAPHIC_SECTIONS.sex);
  const age = useRememberedOpen(DEMOGRAPHIC_SECTIONS.age);
  const [scrollNonce, setScrollNonce] = useState(0);
  const revealMain = useRef(main.reveal);
  const revealLocation = useRef(location.reveal);
  useEffect(() => {
    revealMain.current = main.reveal;
    revealLocation.current = location.reveal;
  }, [main.reveal, location.reveal]);

  useEffect(() => {
    const onHash = () => {
      const openIds = sectionsOpenedByLocationHash(window.location.hash);
      if (!openIds.includes(DEMOGRAPHIC_SECTIONS.main) && !openIds.includes(DEMOGRAPHIC_SECTIONS.location)) return;
      if (openIds.includes(DEMOGRAPHIC_SECTIONS.main)) revealMain.current();
      if (openIds.includes(DEMOGRAPHIC_SECTIONS.location)) revealLocation.current();
      setScrollNonce((n) => n + 1);
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (scrollNonce === 0) return;
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => {
        document.getElementById("patients-by-location")?.scrollIntoView({ block: "start" });
      });
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [scrollNonce]);

  const { canEdit } = useWorkspaceAccess();
  const canEditPatients = canEdit("patients");
  const live = useLivePersonFields(patients);
  // Confirmed saves, layered on top so the totals move as soon as the cloud write finishes.
  const [saved, setSaved] = useState<SavedDemographics>({});
  const shown = useMemo(() => withSavedDemographics(live, saved), [live, saved]);
  const sexSummary = summarizeSex(shown);
  const ageSummary = summarizeAge(shown);

  // Same fields as the patient file. The checkmark waits until the cloud write confirms.
  const saveSex = async (id: string, sex: "Male" | "Female"): Promise<boolean> => {
    if (!canEditPatients) return false;
    const ok = await savePatientDemographicsById(id, { sex });
    if (ok) setSaved((prev) => ({ ...prev, [id]: { ...prev[id], sex } }));
    return ok;
  };
  const saveDob = async (id: string, dob: string): Promise<boolean> => {
    if (!canEditPatients) return false;
    const ok = await savePatientDemographicsById(id, { dob });
    if (ok) setSaved((prev) => ({ ...prev, [id]: { ...prev[id], dob } }));
    return ok;
  };

  return (
    <section data-testid="patient-demographics">
      <article className="panel-card overflow-hidden">
        <div className={main.open ? "border-b border-[var(--line-soft)] p-4" : "p-4"}>
          <SectionToggle className="text-lg font-semibold" onToggle={main.toggle} open={main.open} title="Patient Demographics" />
        </div>
        {main.open && (
          <div className="space-y-4 p-4">
            <div>
              <SectionToggle className="text-base font-semibold" onToggle={location.toggle} open={location.open} title="Location" />
              {location.open && (
                <div className="mt-3">
                  <PatientsByLocationCard patients={patients} statuses={statuses} />
                </div>
              )}
            </div>
            <div className="border-t border-[var(--line-soft)] pt-4">
              <SectionToggle className="text-base font-semibold" onToggle={sex.toggle} open={sex.open} title="Male/Female" />
              {sex.open && (
                <div className="mt-3">
                  <DemographicBars
                    fixKey="Not set"
                    heading="Sex"
                    renderFix={() => <SexFixList all={shown} canEdit={canEditPatients} onSave={saveSex} people={sexNotSetPatients(shown)} />}
                    rows={sexSummary.rows}
                  />
                </div>
              )}
            </div>
            <div className="border-t border-[var(--line-soft)] pt-4">
              <SectionToggle className="text-base font-semibold" onToggle={age.toggle} open={age.open} title="Age" />
              {age.open && (
                <div className="mt-3">
                  <DemographicBars
                    fixKey={NO_DOB_LABEL}
                    heading="Age"
                    renderFix={() => <DobFixList all={shown} canEdit={canEditPatients} onSave={saveDob} people={noDobPatients(shown)} />}
                    rows={ageSummary.rows}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </article>
    </section>
  );
}
