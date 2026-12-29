/**
 * New Patient lands with ?addContact=1, but the case number does not exist
 * until Add Case is filled in. Keep the "Add to Contacts?" offer pending
 * across that navigation, and clear it once the prompt has been shown.
 */

const KEY = "notegoat.pending-patient-add-contact";

function pendingIds(): string[] {
  if (typeof window === "undefined") return [];
  return (window.sessionStorage.getItem(KEY) ?? "")
    .split("|")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function rememberPendingPatientContact(...ids: string[]) {
  if (typeof window === "undefined") return;
  const next = new Set(pendingIds());
  for (const id of ids) {
    if (id.trim()) next.add(id.trim());
  }
  if (next.size === 0) return;
  window.sessionStorage.setItem(KEY, [...next].join("|"));
}

export function pendingPatientContactId(): string {
  return pendingIds()[0] ?? "";
}

export function clearPendingPatientContact() {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(KEY);
}

export function patientContactOfferPending(ids: readonly string[]): boolean {
  const pending = new Set(pendingIds());
  if (pending.size === 0) return false;
  return ids.some((id) => pending.has(id.trim()));
}

/** Case page URL that asks once for the patient Add to Contacts prompt. */
export function caseAddContactHref(caseId: string): string {
  return `/patients/${caseId}?addContact=1`;
}
