"use client";

import { ScrollLock } from "@/components/scroll-lock";

/**
 * The new-patient "Add to Contacts?" prompt. Yes downloads a vCard for the
 * phone or Mac. Shared by the patient profile and the case page.
 */
export function PatientAddToContactsPrompt({
  patientName,
  caseNumber,
  onNotNow,
  onYes,
  testId = "patient-add-contact-prompt",
}: {
  patientName: string;
  caseNumber?: string;
  onNotNow: () => void;
  onYes: () => void;
  testId?: string;
}) {
  const name = patientName.trim() || "this patient";
  const caseLabel = caseNumber?.trim() ?? "";
  return (
    <div className="fixed inset-0 z-50 bg-black/45 p-4" data-testid={testId}>
      <ScrollLock />
      <div className="relative h-full w-full">
        <div
          className="panel-card p-4"
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            width: "min(560px, calc(100% - 32px))",
          }}
        >
          <h3 className="text-xl font-semibold">Add to Contacts?</h3>
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            Save {name} to your phone or Mac contacts.
            {caseLabel ? ` Case # ${caseLabel} will be included.` : ""}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              className="rounded-lg border border-[var(--line-soft)] bg-white px-2.5 py-1 text-xs font-semibold transition-all active:scale-[0.97] active:shadow-inner"
              onClick={onNotNow}
              type="button"
            >
              Not now
            </button>
            <button
              className="rounded-lg bg-[var(--brand-primary)] px-2.5 py-1 text-xs font-semibold text-white transition-all active:scale-[0.97] active:brightness-90"
              onClick={onYes}
              type="button"
            >
              Yes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
