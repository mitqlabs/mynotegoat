import { isFacilityOnlyMriText } from "@/lib/legacy-mri";

/**
 * "No MRI" detection for narrative reports (browser Reports and
 * G.O.A.T.+ goat_generate_report_pdf share this one helper).
 *
 * A case is marked NO MRI with the "No MRI" checkbox on the case page's
 * MRI / CT panel (follow-up overrides: mriCt.notNeeded). The old CaseMate
 * import could also leave the status words "No MRI" / "No MRI / CT" in the
 * legacy MRI / CT findings field.
 *
 * Real MRI data always wins: if the patient has any MRI / CT referral
 * entry (an order / study on file) or real MRI findings text, the patient
 * is NOT treated as NO MRI, even if the box is still ticked.
 */

export interface MriReferralLike {
  findings?: string;
}

export interface NoMriInput {
  /** "No MRI" checkbox on the case page MRI / CT panel (mriCt.notNeeded). */
  mriNotNeeded?: boolean;
  /** MRI / CT referral entries on the case. */
  mriReferrals?: ReadonlyArray<MriReferralLike>;
  /** Raw legacy MRI / CT findings field (patients.matrix.mriCtFindings). */
  legacyMriFindings?: string;
}

/** Status words meaning "no MRI" (import leftovers), any case / spacing. */
export function isNoMriStatusText(text: string | undefined): boolean {
  const t = (text ?? "").replace(/[\u00a0\u200b]/g, " ").replace(/\s+/g, " ").trim();
  return /^(no[\s-]*mri(\s*\/\s*ct)?|no[\s-]*mri\s*\/\s*ct)\.?$/i.test(t);
}

function hasRealFindingsText(text: string | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t || /^[-\u2010-\u2015\u2014]+$/.test(t)) return false;
  if (isNoMriStatusText(t)) return false;
  if (isFacilityOnlyMriText(t)) return false;
  return true;
}

/** True when the case has an MRI / CT order/study or real MRI findings. */
export function patientHasMriData(input: NoMriInput): boolean {
  const refs = input.mriReferrals ?? [];
  if (refs.length > 0) return true;
  return hasRealFindingsText(input.legacyMriFindings);
}

/** True when the case is explicitly marked NO MRI and has no MRI data. */
export function isNoMriPatient(input: NoMriInput): boolean {
  const marked = input.mriNotNeeded === true || isNoMriStatusText(input.legacyMriFindings);
  if (!marked) return false;
  return !patientHasMriData(input);
}

/**
 * Value for the narrative {{#if HAS_MRI}} condition: true when the patient
 * has MRI data and is not marked NO MRI. A patient with no MRI on file at
 * all (no referrals, no findings) is "no MRI" for the condition too.
 */
export function patientHasMri(input: NoMriInput): boolean {
  if (isNoMriPatient(input)) return false;
  return patientHasMriData(input);
}
