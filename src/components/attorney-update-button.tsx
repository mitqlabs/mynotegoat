"use client";

import { useMemo, useState } from "react";
import type { ContactEmail } from "@/lib/mock-data";
import { mailtoHref, mainEmailOf } from "@/lib/contact-email";
import {
  buildAttorneyUpdateEmail,
  formatSentDate,
  type AttorneyUpdateAppointment,
  type AttorneyUpdatePatient,
} from "@/lib/attorney-update";
import { recordAttorneyUpdateSent } from "@/lib/attorney-update-store";
import { fireAutoNote } from "@/lib/auto-notes-store";
import { useAttorneyUpdateLog, useAttorneyUpdateSettings } from "@/hooks/use-attorney-update";
import { loadOfficeSettings } from "@/lib/office-settings";

type OverrideFlags = { patientRefused?: boolean; completedPriorCare?: boolean; notNeeded?: boolean };

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The ONE Send Update button. Used on the case page (under Attorney Email)
 * and on every row of Settings → Attorney Update Email → Active Cases.
 * Opens the same mail-app (Outlook) email as the attorney email button,
 * already addressed and filled in, and stamps "last update sent".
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
  const { settings } = useAttorneyUpdateSettings();
  const log = useAttorneyUpdateLog();
  const [justSent, setJustSent] = useState(false);
  const to = (email ?? "").trim() || (attorneyContact ? mainEmailOf(attorneyContact) : "");

  const href = useMemo(() => {
    const message = buildAttorneyUpdateEmail({
      patient,
      appointments,
      settings,
      overrides,
      officeName: loadOfficeSettings().officeName,
      today: localTodayIso(),
    });
    return mailtoHref(to, message);
  }, [appointments, overrides, patient, settings, to]);

  const lastSent = formatSentDate(log[patient.id]?.sentAt);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="attorney-update">
      <a
        className="inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
        data-testid="attorney-update-send"
        href={href}
        onClick={() => {
          setJustSent(true);
          window.setTimeout(() => setJustSent(false), 2000);
          void recordAttorneyUpdateSent(patient.id);
          // Auto-Notes: "Send Update Clicked" row (one note per case per day).
          void fireAutoNote({ event: "attorneyUpdateSent", patient, date: localTodayIso() });
        }}
        title={to ? `Email a case update to ${to}` : "No attorney email on file. The email opens without an address."}
      >
        <svg aria-hidden className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
          <rect height="14" rx="2" width="18" x="3" y="5" />
          <path d="m3 7 9 6 9-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {justSent ? "Opened" : "Send Update"}
      </a>
      {showLastSent && (
        <span className="text-xs text-[var(--text-muted)]" data-testid="attorney-update-last-sent">
          {lastSent ? `Last Sent ${lastSent}` : "Never Sent"}
        </span>
      )}
    </div>
  );
}
