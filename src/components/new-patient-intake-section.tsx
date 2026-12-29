"use client";

import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { appConfirm } from "@/components/app-dialog";
import { SmsSendMenu } from "@/components/sms-send-menu";
import { deleteIntakePatient, intakeDeleteBlock } from "@/lib/intake-delete";
import {
  intakeScheduledLabel,
  type NewPatientIntakeIndex,
  type NewPatientIntakeVisit,
} from "@/lib/patient-list-intake";
import type { PatientRecord } from "@/lib/mock-data";
import { MissingInfoChip } from "@/components/missing-info";
import type { MissingInfoKey } from "@/lib/missing-info";
import { hasPatientPhone } from "@/lib/phone-format";
import { formatUsDateDisplay } from "@/lib/follow-up-queue";

/** "Last, First" (or a plain full name) into the same parts the Patient List phone uses. */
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

/** Delete, or a disabled button whose tooltip says why it is blocked. */
export function IntakeDeleteButton({ patientId }: { patientId: string }) {
  const reason = intakeDeleteBlock(patientId);
  return (
    <span className="group relative inline-flex" title={reason ?? undefined}>
      <button
        className="btn btn-secondary btn-sm disabled:cursor-not-allowed disabled:opacity-40"
        disabled={Boolean(reason)}
        onClick={() => {
          void (async () => {
            if (intakeDeleteBlock(patientId)) return;
            const ok = await appConfirm("Delete this patient? This can't be undone.");
            if (!ok) return;
            deleteIntakePatient(patientId);
          })();
        }}
        type="button"
      >
        Delete
      </button>
      {reason && (
        <span className="pointer-events-none absolute bottom-full right-0 z-20 mb-1 hidden w-56 rounded-lg bg-[#123044] px-2 py-1 text-left text-xs font-normal leading-snug text-white shadow-lg group-hover:block">
          {reason}
        </span>
      )}
    </span>
  );
}

type IntakeRow = Pick<PatientRecord, "id" | "fullName" | "phone"> &
  Partial<Pick<PatientRecord, "attorney" | "dateOfLoss" | "matrix">>;

/**
 * True when a case is already attached to this chart. A case has a date: the
 * date of injury (which makes the Case #) or the Initial Exam date. The
 * attorney alone does not count, because a blank attorney is stored as "Self".
 * Those rows show Open Case instead of + Case.
 */
export function intakePatientHasCase(patient: Omit<IntakeRow, "id" | "fullName" | "phone">): boolean {
  return Boolean((patient.dateOfLoss ?? "").trim() || (patient.matrix?.initialExam ?? "").trim());
}

function presentValue(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  return trimmed === "-" || trimmed === "—" ? "" : trimmed;
}

/** Display only: phone, attorney, and date of loss on one line, omitting blanks. */
function IntakeRowMeta({ patient }: { patient: IntakeRow }) {
  const hasPhone = hasPatientPhone(patient.phone);
  const attorney = presentValue(patient.attorney).replace(/\s+/g, " ");
  const rawDateOfLoss = presentValue(patient.dateOfLoss);
  const dateOfLoss = rawDateOfLoss ? formatUsDateDisplay(rawDateOfLoss) : "";
  if (!hasPhone && !attorney && !dateOfLoss) return null;
  return (
    <div
      className="flex min-w-0 max-w-full items-baseline gap-1.5 whitespace-nowrap text-sm text-[var(--text-muted)]"
      data-testid="intake-case-details"
    >
      {hasPhone && (
        <span className="shrink-0">
          <SmsSendMenu
            context={{
              patient: {
                ...splitFullName(patient.fullName),
                fullName: patient.fullName,
              },
            }}
            phone={patient.phone}
          />
        </span>
      )}
      {hasPhone && (attorney || dateOfLoss) && (
        <span aria-hidden="true" className="shrink-0">
          ·
        </span>
      )}
      {attorney && (
        <span className="min-w-0 truncate" title={attorney}>
          {attorney}
        </span>
      )}
      {attorney && dateOfLoss && (
        <span aria-hidden="true" className="shrink-0">
          ·
        </span>
      )}
      {dateOfLoss && <span className="shrink-0">DOL {dateOfLoss}</span>}
    </div>
  );
}

/**
 * The + Case / Open Case button on a New Patient Intake row. No case yet:
 * + Case opens the case popup. Case already attached: Open Case opens the
 * patient's case file, the same page the Patient List name link opens.
 */
export function IntakeCaseButton({ patient, onAddCase }: { patient: IntakeRow; onAddCase?: (patientId: string) => void }) {
  if (intakePatientHasCase(patient)) {
    return (
      <ButtonLink data-testid="intake-open-case" href={`/patients/${patient.id}`} size="sm" variant="secondary">
        Open Case
      </ButtonLink>
    );
  }
  if (!onAddCase) return null;
  return (
    <Button data-testid="intake-add-case" onClick={() => onAddCase(patient.id)} size="sm" variant="secondary">
      + Case
    </Button>
  );
}

/** New patients not seen yet, shown above the Patient List. */
export function NewPatientIntakeSection({
  patients,
  onAddCase,
  schedule,
  missingInfoFor,
}: {
  patients: IntakeRow[];
  onAddCase?: (patientId: string) => void;
  /** The full schedule (or its intake index), to show each row's New Patient visit date and time. */
  schedule?: NewPatientIntakeVisit[] | NewPatientIntakeIndex;
  /** Missing Info chip for a row (same shared check as the Case List). */
  missingInfoFor?: (patient: IntakeRow) => MissingInfoKey[];
}) {
  if (patients.length === 0) return null;
  return (
    <section className="panel-card p-4" data-new-patient-intake>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">New Patient Intake</h3>
        <span className="text-sm text-[var(--text-muted)]">{patients.length} still new</span>
      </div>
      <ul className="mt-3 divide-y divide-[var(--line-soft)]">
        {patients.map((patient) => (
          <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={patient.id}>
            <div className="min-w-0 flex-1">
              <Link className="font-semibold text-[var(--brand-primary)] hover:underline" href={`/patients/${patient.id}`}>
                {patient.fullName}
              </Link>
              {missingInfoFor && (
                <span className="ml-2 inline-flex align-middle">
                  <MissingInfoChip keys={missingInfoFor(patient)} />
                </span>
              )}
              <IntakeRowMeta patient={patient} />
            </div>
            <span className="flex flex-wrap items-center gap-2">
              {schedule && (
                <span
                  className="min-w-[10.5rem] text-right text-sm tabular-nums text-[var(--text-main)]"
                  data-testid="intake-scheduled"
                >
                  {intakeScheduledLabel(patient, schedule)}
                </span>
              )}
              <IntakeCaseButton onAddCase={onAddCase} patient={patient} />
              <IntakeDeleteButton patientId={patient.id} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
