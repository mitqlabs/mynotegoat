"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AttorneyUpdateButton } from "@/components/attorney-update-button";
import { useAttorneyUpdateSettings } from "@/hooks/use-attorney-update";
import { useContactDirectory } from "@/hooks/use-contact-directory";
import { usePatientFollowUpOverrides } from "@/hooks/use-patient-follow-up-overrides";
import { useScheduleAppointments } from "@/hooks/use-schedule-appointments";
import { isSelfRepresentedAttorney } from "@/lib/attorney-picker";
import {
  findBrokenAttorneyUpdateTokens,
  attorneyUpdateFieldLabels,
  attorneyUpdateFields,
  attorneyUpdateIncludeOptions,
  buildAttorneyUpdateEmail,
  getDefaultAttorneyUpdateSettings,
  isActiveAttorneyCase,
  type AttorneyUpdateIncludeKey,
} from "@/lib/attorney-update";
import { refreshAttorneyUpdateLogFromCloud } from "@/lib/attorney-update-store";
import { onLocalChange } from "@/lib/local-sync";
import { patients, PATIENTS_STORAGE_KEY } from "@/lib/mock-data";
import { loadOfficeSettings } from "@/lib/office-settings";
import { appConfirm } from "@/components/app-dialog";
import { useDraftField } from "@/hooks/use-draft-field";

const GROUPS = ["Appointments", "X-Ray", "MRI", "Specialist", "Case & Billing"] as const;

const fieldClass =
  "rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 text-sm text-[var(--text-main)]";

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shiftIso(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function us(iso: string) {
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
}

/** Fictional example case for the preview. */
function examplePatient() {
  return {
    id: "example",
    fullName: "Doe, John",
    dob: "05/12/1990",
    dateOfLoss: "09/01/2026",
    attorney: "Example Law Group",
    xrayReferrals: [{ center: "Valley Imaging", sentDate: us(shiftIso(-40)), scheduledDate: us(shiftIso(-38)), doneDate: us(shiftIso(-38)) }],
    mriReferrals: [{ modalityLabel: "MRI", center: "Westside MRI", regions: ["Lumbar"], sentDate: us(shiftIso(-14)), scheduledDate: us(shiftIso(5)) }],
    specialistReferrals: [{ specialist: "Dr. Example (Orthopedics)", sentDate: us(shiftIso(-10)), patientRefused: true }],
  };
}

export function AttorneyUpdateSettingsPanel() {
  const { settings, update } = useAttorneyUpdateSettings();
  const { contacts } = useContactDirectory();
  const { scheduleAppointments } = useScheduleAppointments();
  const { recordsByPatientId } = usePatientFollowUpOverrides();
  const [listVersion, setListVersion] = useState(0);
  const [copied, setCopied] = useState("");
  const [activeEditor, setActiveEditor] = useState<"body" | "subject">("body");

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  const saveBody = useCallback((bodyTemplate: string) => update({ ...settingsRef.current, bodyTemplate }), [update]);
  const saveSubject = useCallback((subjectTemplate: string) => update({ ...settingsRef.current, subjectTemplate }), [update]);
  const [bodyRef, body] = useDraftField<HTMLTextAreaElement>(settings.bodyTemplate, saveBody);
  const [subjectRef, subject] = useDraftField<HTMLInputElement>(settings.subjectTemplate, saveSubject);

  useEffect(() => onLocalChange(PATIENTS_STORAGE_KEY, () => setListVersion((v) => v + 1)), []);
  useEffect(() => {
    void refreshAttorneyUpdateLogFromCloud();
  }, []);

  const attorneys = useMemo(
    () => contacts.filter((c) => (c.category ?? "").toLowerCase() === "attorney"),
    [contacts],
  );

  const activeCases = useMemo(() => {
    void listVersion;
    return patients
      .filter(isActiveAttorneyCase)
      .slice()
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }, [listVersion]);

  const today = todayIso();
  const brokenTokens = useMemo(
    () => [...new Set([...findBrokenAttorneyUpdateTokens(body.draft), ...findBrokenAttorneyUpdateTokens(subject.draft)])],
    [body.draft, subject.draft],
  );

  const example = useMemo(
    () =>
      buildAttorneyUpdateEmail({
        patient: examplePatient(),
        appointments: [
          { patientId: "example", date: shiftIso(-2), status: "Check Out" },
          { patientId: "example", date: shiftIso(3), status: "Scheduled" },
        ],
        settings: { ...settings, bodyTemplate: body.draft, subjectTemplate: subject.draft },
        officeName: loadOfficeSettings().officeName || "Your Office",
        today,
      }),
    [settings, today, body.draft, subject.draft],
  );

  const setInclude = (key: AttorneyUpdateIncludeKey, on: boolean) =>
    update({ ...settings, include: { ...settings.include, [key]: on } });

  const insertField = (field: string) => {
    const token = `{{${field}}}`;
    const intoSubject = activeEditor === "subject" && !!subjectRef.current;
    (intoSubject ? subject : body).insertAtCaret(token);
    setCopied(field);
    window.setTimeout(() => setCopied(""), 1200);
  };

  const contactFor = (attorney: string) => {
    if (!attorney || isSelfRepresentedAttorney(attorney)) return null;
    const key = attorney.trim().toLowerCase();
    return attorneys.find((c) => c.name.trim().toLowerCase() === key) ?? null;
  };

  return (
    <div className="grid gap-5" data-testid="attorney-update-settings">
      <div>
        <p className="text-sm font-semibold text-[var(--text-main)]">Include in the Update</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {GROUPS.map((group) => (
            <div className="rounded-xl border border-[var(--line-soft)] p-3" key={group}>
              <p className="text-sm font-semibold text-[var(--text-main)]">{group}</p>
              <div className="mt-2 grid gap-1.5">
                {attorneyUpdateIncludeOptions
                  .filter((o) => o.group === group)
                  .map((o) => (
                    <label className="flex items-center gap-2 text-sm text-[var(--text-main)]" key={o.key}>
                      <input
                        checked={settings.include[o.key]}
                        data-testid={`attorney-update-include-${o.key}`}
                        onChange={(e) => setInclude(o.key, e.target.checked)}
                        type="checkbox"
                      />
                      {o.label}
                    </label>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="grid content-start gap-3">
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Subject</span>
            <input
              className={fieldClass}
              data-testid="attorney-update-subject"
              defaultValue={settings.subjectTemplate}
              onBlur={subject.onBlur}
              onFocus={() => {
                subject.onFocus();
                setActiveEditor("subject");
              }}
              onInput={subject.onInput}
              ref={subjectRef}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Email</span>
            <textarea
              className={`${fieldClass} min-h-[220px] font-[inherit]`}
              data-testid="attorney-update-body"
              defaultValue={settings.bodyTemplate}
              onBlur={body.onBlur}
              onFocus={() => {
                body.onFocus();
                setActiveEditor("body");
              }}
              onInput={body.onInput}
              ref={bodyRef}
              rows={10}
            />
            {brokenTokens.length > 0 && (
              <span className="text-xs text-[var(--text-muted)]" data-testid="attorney-update-broken-tokens">
                Check these fields: {brokenTokens.join(", ")}. They still fill in the email when they match a field.
              </span>
            )}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {attorneyUpdateFields.map((field) => (
              <button
                className="rounded-lg border border-[var(--line-soft)] px-2 py-1 text-xs text-[var(--text-main)] hover:bg-[var(--bg-soft)]"
                key={field}
                // Keep the caret in the editor, so the chip lands where he was typing.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertField(field)}
                title={`Add {{${field}}} to the email`}
                type="button"
              >
                {copied === field ? "Added" : attorneyUpdateFieldLabels[field]}
              </button>
            ))}
          </div>
          <div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={async () => {
                if (await appConfirm("Put the Attorney Update Email back to the default?")) {
                  const d = getDefaultAttorneyUpdateSettings();
                  body.replace(d.bodyTemplate);
                  subject.replace(d.subjectTemplate);
                  update({ ...d, include: settingsRef.current.include });
                }
              }}
              type="button"
            >
              Reset to Default
            </button>
          </div>
        </div>
        <div className="grid content-start gap-1" data-testid="attorney-update-preview">
          <span className="text-sm font-semibold text-[var(--text-muted)]">Example</span>
          <div className="rounded-xl border border-[var(--line-soft)] p-3 text-sm text-[var(--text-main)]">
            <p>
              <span className="font-semibold">Subject:</span> {example.subject}
            </p>
            <p className="mt-2 whitespace-pre-wrap">{example.body}</p>
          </div>
        </div>
      </div>

      <div data-testid="attorney-update-active-cases">
        <p className="text-sm font-semibold text-[var(--text-main)]">Active Cases ({activeCases.length})</p>
        {activeCases.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--text-muted)]">No active cases.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-[var(--line-soft)]">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="text-left text-[var(--text-muted)]">
                  <th className="px-3 py-2 font-semibold">Patient</th>
                  <th className="px-3 py-2 font-semibold">Attorney</th>
                  <th className="px-3 py-2 font-semibold">Update</th>
                </tr>
              </thead>
              <tbody>
                {activeCases.map((p) => (
                  <tr className="border-t border-[var(--line-soft)]" data-testid="attorney-update-row" key={p.id}>
                    <td className="px-3 py-2">
                      <Link className="font-medium text-[var(--text-main)] hover:underline" href={`/patients/${p.id}`}>
                        {p.fullName}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-[var(--text-main)]">{p.attorney || "—"}</td>
                    <td className="px-3 py-2">
                      {!p.attorney.trim() || isSelfRepresentedAttorney(p.attorney) ? (
                        <span className="text-xs text-[var(--text-muted)]">No Attorney</span>
                      ) : (
                      <AttorneyUpdateButton
                        appointments={scheduleAppointments}
                        attorneyContact={contactFor(p.attorney)}
                        overrides={recordsByPatientId[p.id] ?? null}
                        patient={p}
                      />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
