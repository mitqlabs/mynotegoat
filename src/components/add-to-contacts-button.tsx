"use client";

import type { ReactNode } from "react";
import { downloadVCard, type VCardInput } from "@/lib/vcard";

/**
 * The "Add to Contacts" (person-plus) button for NoteGoat Contacts — the same control
 * patients use to save to the phone / Mac Contacts. Downloads a .vcf through
 * the shared `downloadVCard` helper (iOS opens the Contacts preview, macOS
 * opens Contacts.app).
 */
export const ADD_TO_CONTACTS_TITLE =
  "Add to Contacts (downloads a .vcf — macOS opens it in Contacts with name, phone, birthday and address pre-filled)";

export function AddToContactsIcon() {
  return (
    <svg aria-hidden className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" strokeLinecap="round" />
    </svg>
  );
}

export function AddToContactsButton({
  vcard,
  className,
  title = ADD_TO_CONTACTS_TITLE,
  label,
  children,
}: {
  /** Built lazily on click. */
  vcard: () => VCardInput;
  className: string;
  title?: string;
  label?: string;
  children?: ReactNode;
}) {
  return (
    <button
      aria-label={label ?? "Add to Contacts"}
      className={className}
      data-add-to-contacts
      onClick={(event) => {
        event.stopPropagation();
        downloadVCard(vcard());
      }}
      title={title}
      type="button"
    >
      {children ?? <AddToContactsIcon />}
    </button>
  );
}
