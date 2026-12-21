export function formatUsPhoneInput(rawValue: string) {
  const digits = rawValue.replace(/\D/g, "").slice(0, 10);
  if (!digits) {
    return "";
  }
  if (digits.length <= 3) {
    return digits;
  }
  if (digits.length <= 6) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/**
 * New-patient phone check. Phone is OPTIONAL (Mike, 2026-12-21): a blank phone
 * is fine. Only when something was typed must it be a full 10-digit number.
 */
export function optionalPatientPhoneProblem(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (!digits) return null;
  return digits.length === 10 ? null : "Phone number needs 10 digits (or leave it blank).";
}

/** True when a stored patient phone holds a real number ("" and the "-" blank marker don't). */
export function hasPatientPhone(phone: string | null | undefined): boolean {
  return String(phone ?? "").replace(/\D/g, "").length > 0;
}
