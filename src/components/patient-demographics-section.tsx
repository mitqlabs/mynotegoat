"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PatientsByLocationCard } from "@/components/patients-by-location-card";
import { useRememberedOpen } from "@/components/remembered-open";
import { UsDateInput } from "@/components/us-date-input";
import { updatePatientRecordById } from "@/lib/mock-data";
import {
  DEMOGRAPHIC_SECTIONS,
  NO_DOB_LABEL,
  dobInputToIso,
  noDobPatients,
  sectionsOpenedByLocationHash,
  sexNotSetPatients,
  summarizeAge,
  summarizeSex,
  withSavedDemographics,
  type DemographicRow,
} from "@/lib/patient-demographics";
import type { LocationPatient } from "@/lib/patient-locations";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";

export type DemographicSource = LocationPatient & { sex?: string | null; dob?: string | null };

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
  const max = Math.max(1, ...rows.map((row) => row.count));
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
          {rows.flatMap((row) => {
            const muted = row.key === "Not set" || row.key === "No DOB";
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
  return (
    <span className="min-w-0 flex-1">
      <Link className="text-[var(--brand-primary)] hover:underline" href={`/patients/${patient.id}`}>
        {patient.fullName}
      </Link>
      <span className="ml-1 text-xs text-[#9ab0c1]">{patient.caseStatus}</span>
    </span>
  );
}

/** Not set under Male/Female: one Male / Female pick per patient, saved when tapped. */
function SexFixList({
  people,
  canEdit,
  onSave,
}: {
  people: DemographicSource[];
  canEdit: boolean;
  onSave: (id: string, sex: "Male" | "Female") => void;
}) {
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="sex-not-set-list">
      {people.map((p) => (
        <li className="flex flex-wrap items-center gap-2" key={p.id}>
          <PatientLink patient={p} />
          {canEdit && (
            <span className="flex gap-1.5">
              {(["Male", "Female"] as const).map((value) => (
                <button className="btn btn-secondary btn-sm" key={value} onClick={() => onSave(p.id, value)} type="button">
                  {value}
                </button>
              ))}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** No DOB under Age: a date of birth box per patient, saved with its Save button. */
function DobFixList({
  people,
  canEdit,
  onSave,
}: {
  people: DemographicSource[];
  canEdit: boolean;
  onSave: (id: string, dobIso: string) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  return (
    <ul className="grid gap-1.5 text-sm" data-testid="no-dob-list">
      {people.map((p) => {
        const draft = drafts[p.id] ?? "";
        const iso = dobInputToIso(draft);
        const save = () => {
          if (!iso) return;
          onSave(p.id, iso);
          setDrafts((d) => {
            const next = { ...d };
            delete next[p.id];
            return next;
          });
        };
        return (
          <li className="flex flex-wrap items-center gap-2" key={p.id}>
            <PatientLink patient={p} />
            {canEdit && (
              <span className="flex items-center gap-1.5">
                <span className="w-40">
                  <UsDateInput
                    className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-1.5"
                    onChange={(value) => setDrafts((d) => ({ ...d, [p.id]: value }))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") save();
                    }}
                    value={draft}
                  />
                </span>
                <button className="btn btn-primary btn-sm" disabled={!iso} onClick={save} type="button">
                  Save
                </button>
              </span>
            )}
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
  // What was just picked here, layered on top so the totals move right away.
  const [saved, setSaved] = useState<SavedDemographics>({});
  const shown = useMemo(() => withSavedDemographics(patients, saved), [patients, saved]);
  const sexSummary = summarizeSex(shown);
  const ageSummary = summarizeAge(shown);

  // Same save as the patient file: updatePatientRecordById → patient list + cloud.
  const saveSex = (id: string, sex: "Male" | "Female") => {
    if (!canEditPatients) return;
    if (!updatePatientRecordById(id, { sex, lastUpdate: new Date().toISOString().slice(0, 10) })) return;
    setSaved((prev) => ({ ...prev, [id]: { ...prev[id], sex } }));
  };
  const saveDob = (id: string, dob: string) => {
    if (!canEditPatients) return;
    if (!updatePatientRecordById(id, { dob, lastUpdate: new Date().toISOString().slice(0, 10) })) return;
    setSaved((prev) => ({ ...prev, [id]: { ...prev[id], dob } }));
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
                    renderFix={() => <SexFixList canEdit={canEditPatients} onSave={saveSex} people={sexNotSetPatients(shown)} />}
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
                    renderFix={() => <DobFixList canEdit={canEditPatients} onSave={saveDob} people={noDobPatients(shown)} />}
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
