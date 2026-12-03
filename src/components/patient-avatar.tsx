"use client";

import { splitFullName } from "@/lib/patient-folders";

/** Initials for a patient with no photo: first letter of the first and last name. */
export function photoInitials(name: string): string {
  const { firstName, lastName } = splitFullName(name);
  const first = (firstName[0] || lastName[0] || "?").toUpperCase();
  const last = firstName ? (lastName[0] || "").toUpperCase() : "";
  return `${first}${last}`;
}

/**
 * The small patient photo shown beside a name in the lists. Shows the saved
 * photo, or the patient's initials when there is none. Display only.
 */
export function PatientAvatar({ name, photo }: { name: string; photo?: string }) {
  if (photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img alt="" className="h-7 w-7 shrink-0 rounded-md object-cover" src={photo} />;
  }
  return (
    <span
      aria-hidden
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--bg-soft)] text-[10px] font-bold text-[var(--text-muted)]"
    >
      {photoInitials(name)}
    </span>
  );
}
