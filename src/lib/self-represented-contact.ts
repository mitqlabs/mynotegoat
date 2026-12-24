/**
 * Self Represented attorney contact (pure, no React / storage).
 *
 * Attorney Phone and Attorney Email normally come from the attorney's entry in
 * Contacts (view-only on the case page). A self-represented patient ("SELF")
 * has no firm, and each one may have their own phone and email, so for those
 * cases the two boxes are editable and saved on that patient's own record.
 *
 * They are stored under `matrix.selfAttorneyPhone` / `matrix.selfAttorneyEmail`
 * (the patients.matrix jsonb column), the same way extra dates of injury ride
 * along, so no database migration is needed and the shared Contacts list is
 * never touched.
 */

import { isSelfRepresentedAttorney } from "@/lib/attorney-picker";

export const SELF_ATTORNEY_PHONE_KEY = "selfAttorneyPhone" as const;
export const SELF_ATTORNEY_EMAIL_KEY = "selfAttorneyEmail" as const;

type MatrixLike = Record<string, unknown> | null | undefined;

export type SelfRepresentedContact = { phone: string; email: string };

const clean = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** True when the case's attorney is SELF / Self / "Self Represented" / "pro se" etc. */
export function attorneyContactIsEditable(attorney: string | null | undefined): boolean {
  return isSelfRepresentedAttorney((attorney ?? "").trim());
}

/** The phone / email saved on this self-represented patient's record. */
export function readSelfRepresentedContact(matrix: MatrixLike): SelfRepresentedContact {
  return {
    phone: clean(matrix?.[SELF_ATTORNEY_PHONE_KEY]),
    email: clean(matrix?.[SELF_ATTORNEY_EMAIL_KEY]),
  };
}

/**
 * What Attorney Phone / Attorney Email show for a case.
 * - Self Represented: the values saved on the patient (never from Contacts).
 * - Any other attorney: the Contacts values, exactly as before.
 */
export function resolveAttorneyContact(input: {
  attorney: string | null | undefined;
  contactPhone?: string | null;
  contactEmail?: string | null;
  matrix?: MatrixLike;
}): SelfRepresentedContact & { editable: boolean } {
  if (attorneyContactIsEditable(input.attorney)) {
    return { ...readSelfRepresentedContact(input.matrix), editable: true };
  }
  return { phone: clean(input.contactPhone), email: clean(input.contactEmail), editable: false };
}

/**
 * Matrix keys to write when the case is saved. Always written (so clearing a
 * box sticks and the field-level merge sees changes); the saved values are
 * kept even if the attorney later changes, and are only shown while the
 * attorney is Self Represented.
 */
export function selfRepresentedContactPatch(phone: string, email: string): Record<typeof SELF_ATTORNEY_PHONE_KEY | typeof SELF_ATTORNEY_EMAIL_KEY, string> {
  return {
    [SELF_ATTORNEY_PHONE_KEY]: phone.trim(),
    [SELF_ATTORNEY_EMAIL_KEY]: email.trim(),
  };
}

/**
 * The attorney contact a document / report / G.O.A.T.+ should use: for a
 * self-represented patient, a stand-in contact holding the phone and email
 * saved on that patient (null when neither is saved); otherwise the Contacts
 * entry, exactly as before.
 */
export function attorneyContactForCase<C extends { phone?: string; email?: string }>(
  attorney: string | null | undefined,
  contact: C | null | undefined,
  matrix: MatrixLike,
): C | { name: string; category: string; phone: string; email: string; fax?: string; address?: string } | null {
  if (!attorneyContactIsEditable(attorney)) return contact ?? null;
  const own = readSelfRepresentedContact(matrix);
  if (!own.phone && !own.email) return null;
  return { name: "SELF", category: "Attorney", phone: own.phone, email: own.email };
}
