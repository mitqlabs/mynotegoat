"use client";

import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAttorneyUpdateSettings } from "@/hooks/use-attorney-update";
import { useEmailTemplates } from "@/hooks/use-email-templates";
import { useOfficeSettings } from "@/hooks/use-office-settings";
import { recordAttorneyUpdateSent } from "@/lib/attorney-update-store";
import { fireAutoNote } from "@/lib/auto-notes-store";
import { mailtoHref } from "@/lib/contact-email";
import {
  composeEmail,
  emailChoices,
  localTodayIso,
  type AttorneyEmailInput,
  type ComposedEmail,
  type EmailTemplateKind,
  type PatientEmailInput,
} from "@/lib/email-template-core";
import { registerOpenMenu, type CloseFn } from "@/lib/menu-dismiss";

/** A = Attorney Email (Attorney Email Templates), P = Patient Email (Patient Email Templates). */
export type EmailVariant = "A" | "P";

const KIND_OF: Record<EmailVariant, EmailTemplateKind> = { A: "attorney", P: "patient" };
const TITLE_OF: Record<EmailVariant, string> = { A: "Email Attorney", P: "Email Patient" };

/** The small envelope with a letter badge (A or P). Matches the other square icon buttons. */
export function EmailIcon({ variant }: { variant: EmailVariant }) {
  return (
    <span className="relative inline-flex" data-testid={`email-icon-${variant}`}>
      <svg aria-hidden className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
        <rect height="14" rx="2" width="18" x="3" y="5" />
        <path d="m3 7 9 6 9-6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span
        aria-hidden
        className="absolute -bottom-1.5 -right-1.5 flex h-[13px] w-[13px] items-center justify-center rounded-full bg-[var(--brand-primary)] text-[8px] font-extrabold leading-none text-[var(--on-brand)]"
      >
        {variant}
      </span>
    </span>
  );
}

type Props = {
  /** A opens only Attorney Email Templates. P opens only Patient Email Templates. */
  variant: EmailVariant;
  /** Address the email opens to. Empty is fine; the mail app opens without one. */
  to: string;
  /** Attorney emails: the case the wording is filled from. */
  attorney?: Omit<AttorneyEmailInput, "settings"> | null;
  /** Patient emails: who the wording is filled from. */
  patient?: PatientEmailInput | null;
  /** What the button shows. Defaults to the envelope with the A or P badge. */
  label?: ReactNode;
  /** Tooltip and screen-reader name. Defaults to "Email Attorney" / "Email Patient". */
  ariaLabel?: string;
  className?: string;
  align?: "left" | "right";
  testId?: string;
  /** Called after a choice is clicked (Send Update uses it to flash "Opened"). */
  onPicked?: (email: ComposedEmail & { choiceId: string | null }) => void;
};

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const MENU_WIDTH = 260;
const MENU_MARGIN = 8;

const itemClass = "block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm text-[var(--text-main)] hover:bg-[var(--bg-soft)]";

/**
 * THE one Email button menu. Click it, pick a template, and your own mail app
 * (Outlook, Mail) opens with the subject and message already filled in. Nothing
 * is sent from here: you read it and press Send yourself.
 *
 * Used for the attorney on a case (envelope next to Attorney Email, and Send
 * Update) and for the patient's email. The menu is portaled to document.body so
 * no ancestor with overflow: hidden can clip it.
 */
export function EmailTemplateMenu({ variant, to, attorney, patient, label, ariaLabel, className, align = "left", testId, onPicked }: Props) {
  const kind = KIND_OF[variant];
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const { emailTemplates } = useEmailTemplates();
  const { settings: attorneyUpdateSettings } = useAttorneyUpdateSettings();
  const { officeSettings } = useOfficeSettings();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const desiredLeft = align === "right" ? rect.right - MENU_WIDTH : rect.left;
    const maxLeft = window.innerWidth - MENU_WIDTH - MENU_MARGIN;
    setCoords({ top: rect.bottom + 4, left: Math.max(MENU_MARGIN, Math.min(desiredLeft, maxLeft)) });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const close: CloseFn = (event) => {
      const target = event.target as Node | null;
      if (target) {
        if (menuRef.current?.contains(target)) return;
        if (buttonRef.current?.contains(target)) return;
      }
      setOpen(false);
    };
    return registerOpenMenu(close);
  }, [open]);

  const rows = useMemo(() => {
    if (!open) return [];
    const office = { officeName: officeSettings.officeName, doctorName: officeSettings.doctorName, phone: officeSettings.phone };
    const today = localTodayIso();
    const source =
      kind === "attorney"
        ? { kind: "attorney" as const, attorney: attorney ? { ...attorney, settings: attorneyUpdateSettings } : null }
        : { kind: "patient" as const, patient: patient ?? null };
    return emailChoices(kind, emailTemplates).map((choice) => {
      const email = composeEmail({ choiceId: choice.id, templates: emailTemplates, source, office, today });
      return { choice, email, href: mailtoHref(to, email) };
    });
  }, [open, kind, to, attorney, patient, emailTemplates, attorneyUpdateSettings, officeSettings.officeName, officeSettings.doctorName, officeSettings.phone]);

  const picked = (choiceId: string | null, email: ComposedEmail) => {
    setOpen(false);
    if (kind === "attorney" && email.isCaseUpdate && attorney?.patient) {
      // Same bookkeeping Send Update always did: "last update sent" and the Auto-Note.
      void recordAttorneyUpdateSent(attorney.patient.id);
      void fireAutoNote({ event: "attorneyUpdateSent", patient: attorney.patient, date: localTodayIso() });
    }
    onPicked?.({ ...email, choiceId });
  };

  const heading = TITLE_OF[variant];
  const name = ariaLabel ?? heading;
  const listName = kind === "attorney" ? "Attorney Email Templates" : "Patient Email Templates";
  const base = testId ?? `email-menu-${kind}`;

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={name}
        className={className}
        data-testid={base}
        onClick={() => setOpen((current) => !current)}
        ref={buttonRef}
        title={name}
        type="button"
      >
        {label ?? <EmailIcon variant={variant} />}
      </button>
      {open && coords && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed z-[100] rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-2 shadow-xl"
              data-testid={`${base}-menu`}
              ref={menuRef}
              role="menu"
              style={{ top: coords.top, left: coords.left, width: MENU_WIDTH }}
            >
              <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">{heading}</p>
              {rows.length === 0 ? (
                <p className="px-2 py-2 text-xs text-[var(--text-muted)]">No templates yet. Add some in Settings → Templates → {listName}.</p>
              ) : (
                <ul className="max-h-72 overflow-y-auto">
                  {rows.map(({ choice, email, href }) => (
                    <li key={choice.id}>
                      <a
                        className={itemClass}
                        data-testid="email-template-choice"
                        href={href}
                        onClick={() => picked(choice.id, email)}
                        role="menuitem"
                      >
                        {choice.name}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-1 border-t border-[var(--line-soft)] pt-1">
                <a
                  className="block w-full rounded-lg px-2 py-1.5 text-left text-sm text-[var(--text-muted)] hover:bg-[var(--bg-soft)]"
                  data-testid="email-blank"
                  href={mailtoHref(to)}
                  onClick={() => picked(null, { subject: "", body: "", isCaseUpdate: false })}
                  role="menuitem"
                >
                  Blank Email
                </a>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
