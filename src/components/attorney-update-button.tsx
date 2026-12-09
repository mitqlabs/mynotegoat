"use client";

import { useState } from "react";
import type { ContactEmail } from "@/lib/mock-data";
import { mainEmailOf } from "@/lib/contact-email";
import { formatSentDate, type AttorneyUpdateAppointment, type AttorneyUpdatePatient } from "@/lib/attorney-update";
import { useAttorneyUpdateLog } from "@/hooks/use-attorney-update";
import { EmailTemplateMenu } from "@/components/email-template-menu";

type OverrideFlags = { patientRefused?: boolean; completedPriorCare?: boolean; notNeeded?: boolean };

/**
 * The ONE Send Update button. Used on the case page (under Attorney Email)
 * and on every row of Settings → Attorney Update Template → Active Cases.
 * It is the shared Email menu for the attorney: pick Update / Status (the
 * case update, which stamps "last update sent") or any Attorney Email Template,
 * and your mail app (Outlook) opens already addressed and filled in.
 */
export function AttorneyUpdateButton({
  patient,
  appointments,
  attorneyContact,
  overrides,
  email,
  showLastSent = true,
}: {
  patient: AttorneyUpdatePatient;
  appointments: AttorneyUpdateAppointment[];
  attorneyContact: { email?: string; emails?: ContactEmail[] } | null | undefined;
  overrides?: { xray?: OverrideFlags; mriCt?: OverrideFlags; specialist?: OverrideFlags } | null;
  /** Address to use instead of the attorney's main email (the one picked on the case page). */
  email?: string;
  showLastSent?: boolean;
}) {
  const log = useAttorneyUpdateLog();
  const [justSent, setJustSent] = useState(false);
  const to = (email ?? "").trim() || (attorneyContact ? mainEmailOf(attorneyContact) : "");
  const lastSent = formatSentDate(log[patient.id]?.sentAt);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="attorney-update">
      <EmailTemplateMenu
        ariaLabel={to ? `Email Attorney (${to})` : "Email Attorney (no email on file, opens without an address)"}
        attorney={{ patient, appointments, overrides }}
        className="inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
        variant="A"
        label={
          <>
            <svg aria-hidden className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
              <rect height="14" rx="2" width="18" x="3" y="5" />
              <path d="m3 7 9 6 9-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {justSent ? "Opened" : "Send Update"}
          </>
        }
        onPicked={() => {
          setJustSent(true);
          window.setTimeout(() => setJustSent(false), 2000);
        }}
        testId="attorney-update-send"
        to={to}
      />
      {showLastSent && (
        <span className="text-xs text-[var(--text-muted)]" data-testid="attorney-update-last-sent">
          {lastSent ? `Last Sent ${lastSent}` : "Never Sent"}
        </span>
      )}
    </div>
  );
}
