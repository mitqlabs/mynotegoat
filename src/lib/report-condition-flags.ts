/**
 * Yes / blank values for narrative {{#if}} rules, so a rule never counts a
 * "-" placeholder as real data. Shared by Reports and G.O.A.T.+.
 */
import { goatPeople } from "@/lib/goat-context";

export function xrayFindingsFlag(findings: string | undefined): string {
  const text = (findings ?? "").replace(/[\u00a0\u200b]/g, " ").trim();
  return !text || /^([-\u2010-\u2015]+|n\/?a|none|no x-?rays?)\.?$/i.test(text) ? "" : "yes";
}

export function painManagementReferralFlag(
  referrals: ReadonlyArray<{ specialist: string }>,
  contacts: ReadonlyArray<{ name: string; category: string; subCategory?: string }> = [],
): string {
  const isPm = (text: string) => /pain\s*(management|mgmt|medicine)/i.test(text) || /^\s*pm\s*$/i.test(text);
  if (referrals.some((entry) => isPm(entry.specialist))) return "yes";
  const people = goatPeople(referrals.map((entry) => ({ name: entry.specialist })), [...contacts]);
  return people.some((person) => person.referred && isPm(person.specialty ?? "")) ? "yes" : "";
}
