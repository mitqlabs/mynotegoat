"use client";

import { useMemo, useState } from "react";
import type { ContactEmail } from "@/lib/mock-data";
import { emailOptionLabel, emailOptionsOf } from "@/lib/contact-email";
import { CopyEmailButton } from "@/components/copy-email-button";
import { EmailTemplateMenu } from "@/components/email-template-menu";
import type { AttorneyEmailInput } from "@/lib/email-template-core";

/**
 * Attorney email picker + Copy, under the Attorney field. Reads the attorney's
 * emails from Contacts (starred first). The picked email is view-only (not saved).
 */
export function AttorneyEmailCopy({
  contact,
  update,
}: {
  contact: { email?: string; emails?: ContactEmail[] } | null | undefined;
  /** The case, so templates can fill in the patient's name, DOB, DOI and the case update. */
  update?: Omit<AttorneyEmailInput, "settings"> | null;
}) {
  const options = useMemo(() => emailOptionsOf(contact), [contact]);
  const [picked, setPicked] = useState(options[0]?.email ?? "");
  if (!contact || !options.length) {
    return (
      <span className="rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 text-[var(--text-muted)]" data-testid="attorney-email-none">
        {contact ? "No email" : "—"}
      </span>
    );
  }
  const value = options.some((o) => o.email === picked) ? picked : options[0].email;
  return (
    <div className="flex min-w-0 items-center gap-1.5" data-testid="attorney-email">
      <select
        aria-label="Attorney email"
        className="min-w-0 flex-1 truncate rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-2 py-2 text-[var(--text-main)]"
        onChange={(event) => {
          setPicked(event.target.value);
        }}
        title={value}
        value={value}
      >
        {options.map((o) => (
          <option key={o.email} value={o.email}>
            {o.main && options.length > 1 ? "★ " : ""}
            {emailOptionLabel(o)}
          </option>
        ))}
      </select>
      <EmailTemplateMenu
        align="right"
        attorney={update ?? null}
        className="flex h-[42px] w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
        testId="attorney-email-mailto"
        to={value}
        variant="A"
      />
      <CopyEmailButton className="flex h-[42px] w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]" testId="attorney-email-copy" value={value} />
    </div>
  );
}
