/**
 * Specialist referral "Include Imaging" (Mike, 12/16).
 *
 * One checkbox per specialist referral. When it is on, the specialist
 * referral PDF adds the case's X-Ray findings and MRI / CT findings, but
 * only the ones that exist, with no empty headings. It replaces the old
 * "Include imaging in PDF: XR/MR | MR | XR" chips on the saved card.
 *
 * Stored on the specialist referral entry (specialist_referrals JSON, same
 * store as the other referral fields) using the existing fields:
 *   imagingFindingsMode: "none" | "both" | "mri" | "xray"
 *   includeImagingFindings: boolean (legacy)
 * Any old chip choice (both / mri / xray, or the legacy boolean true)
 * reads as Include Imaging = on, so older entries keep working.
 */

export type SpecialistImagingFields = {
  includeImagingFindings?: boolean;
  imagingFindingsMode?: "none" | "both" | "mri" | "xray";
};

export function specialistIncludesImaging(entry: SpecialistImagingFields): boolean {
  const mode = entry.imagingFindingsMode;
  if (mode === "both" || mode === "mri" || mode === "xray") return true;
  if (mode === "none") return false;
  return entry.includeImagingFindings === true;
}

/** Fields to save when the Include Imaging checkbox changes. */
export function includeImagingFields(on: boolean): Required<SpecialistImagingFields> {
  return { includeImagingFindings: on, imagingFindingsMode: on ? "both" : "none" };
}

/** Real findings text, or "" when there are none ("-" is the empty placeholder). */
export function realFindingsText(value: string | undefined | null): string {
  const text = (value ?? "").trim();
  return !text || text === "-" ? "" : text;
}

/**
 * The "Imaging Findings:" block with only the modalities that have
 * findings, or "" when neither has any.
 */
export function buildIncludeImagingSection(xray: string, mri: string): string {
  const parts: string[] = [];
  const x = realFindingsText(xray);
  const m = realFindingsText(mri);
  if (x) parts.push(`X-Ray:\n${x}`);
  if (m) parts.push(`MRI:\n${m}`);
  return parts.length ? `Imaging Findings:\n${parts.join("\n\n")}` : "";
}

/** True when the template already places imaging findings itself. */
export function templateUsesImagingTokens(...bodies: string[]): boolean {
  return bodies.some((body) =>
    /\{\{\s*(IMAGING_FINDINGS|XRAY_FINDINGS|MRI_CT_FINDINGS)\s*\}\}/.test(body ?? ""),
  );
}
