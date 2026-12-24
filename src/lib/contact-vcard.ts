/**
 * Turn a NoteGoat Contacts directory entry (attorney, specialist / pain
 * management, imaging center, acute care, insurance agent, …) into the same
 * vCard input the patient "Add to Contacts" button uses, so it saves to the
 * phone / Mac through the shared `downloadVCard` helper in `src/lib/vcard.ts`.
 */
import { emailOptionsOf } from "@/lib/contact-email";
import type { ContactRecord } from "@/lib/mock-data";
import type { VCardInput } from "@/lib/vcard";

/** Categories whose entries are firms / facilities rather than people. */
const ORG_CATEGORIES = new Set(["attorney", "imaging center", "acute care"]);

const ORG_WORDS =
  /\b(law|llp|llc|pllc|apc|group|firm|associates|offices?|attorneys?|injury|counsel|mri|imaging|radiology|clinics?|centers?|centres?|care|hospital|medical|health|institute|urgent|chiropractic)\b/i;

const PERSON_PREFIX = /^(dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i;

/** True when the entry is a firm / clinic and should show as a company card. */
export function isOrganizationContact(contact: Pick<ContactRecord, "name" | "category">): boolean {
  const category = (contact.category ?? "").trim().toLowerCase();
  if (ORG_CATEGORIES.has(category)) return true;
  const name = (contact.name ?? "").trim();
  if (PERSON_PREFIX.test(name)) return false;
  return ORG_WORDS.test(name);
}

export function contactToVCardInput(
  contact: ContactRecord,
  options: { categoryLabel?: string } = {},
): VCardInput {
  const name = (contact.name ?? "").trim();
  const categoryKey = (contact.category ?? "").trim().toLowerCase();
  const category = (options.categoryLabel ?? contact.category ?? "").trim();
  const subCategory = (contact.subCategory ?? "").trim();
  const emails = emailOptionsOf(contact)
    .map((e) => e.email.trim())
    .filter(Boolean);
  const company = isOrganizationContact(contact);

  // Note + CATEGORIES: category (and sub-category / specialty), so the phone
  // card says what kind of contact this is.
  const noteParts = [
    category,
    subCategory && subCategory.toLowerCase() !== category.toLowerCase() ? subCategory : "",
  ].filter(Boolean);

  // ORG: the firm / clinic name itself for organizations; for an insurance
  // agent, the carrier held in the sub-category.
  const organization = company
    ? name
    : categoryKey === "insurance agent" && subCategory
      ? subCategory
      : undefined;

  return {
    // Directory names are kept exactly as saved (FN = fullName). They are not
    // split into first / last, so "Dr. Luis Ortega Pain Management" or
    // "Hale & Ortega Law Group" never gets rearranged on the phone.
    firstName: company ? "" : name,
    lastName: "",
    fullName: name,
    organization,
    company,
    phone: contact.phone?.trim() || undefined,
    fax: contact.fax?.trim() || undefined,
    email: emails[0],
    additionalEmails: emails.slice(1),
    address: contact.address?.trim() || undefined,
    note: noteParts.length ? noteParts.join(" · ") : undefined,
    categories: noteParts.length ? noteParts : undefined,
  };
}
