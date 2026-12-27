import { isFacilityOnlyMriText } from "@/lib/legacy-mri";

/**
 * "No X-Ray" detection for narrative reports, the X-Ray twin of no-mri.ts
 * (browser Reports and G.O.A.T.+ goat_generate_report_pdf share it).
 *
 * A case has no X-Ray when it is marked No X-Ray or Patient Refused on the
 * case page, or simply has no X-Ray referral or findings on file.
 *
 * Real X-Ray data always wins: a referral the patient did not refuse, a
 * completed study, real findings text, or "Completed Prior Care" all count,
 * even if a box is still ticked.
 */

export interface XrayReferralLike {
  findings?: string;
  doneDate?: string;
  patientRefused?: boolean;
}

export interface NoXrayInput {
  /** "No X-Ray" checkbox on the case page X-Ray panel (xray.notNeeded). */
  xrayNotNeeded?: boolean;
  /** "Patient Refused" checkbox on the case page X-Ray panel. */
  xrayPatientRefused?: boolean;
  /** "Completed Prior Care" checkbox on the case page X-Ray panel. */
  xrayCompletedPriorCare?: boolean;
  /** X-Ray referral entries on the case. */
  xrayReferrals?: ReadonlyArray<XrayReferralLike>;
  /** X-Ray findings text on the case (patients.matrix.xrayFindings). */
  xrayFindings?: string;
}

const clean = (text: string | undefined) =>
  (text ?? "").replace(/[\u00a0\u200b]/g, " ").replace(/\s+/g, " ").trim().replace(/\.$/, "");

/** A findings line that only says there was no X-Ray (or it was refused). */
export function isNoXrayStatusText(text: string | undefined): boolean {
  // Refused referrals build lines such as "Cervical, Lumbar: Patient refused".
  const t = clean(text).replace(/^[^:]*:\s*(?=(patient\s+)?refused)/i, "");
  return /^(no[\s-]*x[\s-]*rays?|(patient\s+)?refused(\s+(the\s+)?x[\s-]*rays?)?)$/i.test(t);
}

function hasRealFindingsText(text: string | undefined): boolean {
  return (text ?? "").split(/\n+/).some((line) => {
    const t = clean(line);
    if (!t || /^([-\u2010-\u2015]+|n\/?a|none)$/i.test(t)) return false;
    return !isNoXrayStatusText(t) && !isFacilityOnlyMriText(t);
  });
}

/** True when the case has an X-Ray order / study or real X-Ray findings. */
export function patientHasXray(input: NoXrayInput): boolean {
  if (input.xrayCompletedPriorCare) return true;
  const real = (input.xrayReferrals ?? []).some(
    (ref) => !ref.patientRefused || Boolean(clean(ref.doneDate).replace(/^-+$/, "")) || hasRealFindingsText(ref.findings),
  );
  return real || hasRealFindingsText(input.xrayFindings);
}

/** True when the case is explicitly marked No X-Ray / Patient Refused and has no X-Ray data. */
export function isNoXrayPatient(input: NoXrayInput): boolean {
  const marked =
    input.xrayNotNeeded === true || input.xrayPatientRefused === true || isNoXrayStatusText(input.xrayFindings);
  return marked && !patientHasXray(input);
}
