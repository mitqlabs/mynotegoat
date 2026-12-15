/**
 * X-Ray and MRI/CT referral entries (the case page's Imaging panels). Pure:
 * no browser, storage or Supabase, so the case page and the G.O.A.T.+ MRI
 * referral tools build the exact same entry, regions text, Case Flow dates and
 * Imaging Request template values.
 */
import { usableLegacyMriFindings } from "@/lib/legacy-mri";

export type ImagingMode = "xray" | "mri";
export type ImagingLaterality = "L" | "R" | "BL";
export type ImagingRegionOption = {
  label: string;
  modalities: ImagingMode[];
};

export type ImagingFormState = {
  sentDate: string;
  center: string;
  isCt?: boolean;
  regions: string[];
  lateralityByRegion: Record<string, ImagingLaterality>;
  flexExtRegions: string[];
  scheduledDate: string;
  doneDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  findings: string;
  /** Per-referral outcome flag. Set when the patient was sent for
   *  imaging but never went — refused at home, no-showed, etc. The
   *  Case Flow stops chasing a Done date for this entry, and the
   *  patient's imaging list shows a "Patient Refused" badge. Default
   *  undefined / false = open referral, follow up normally. */
  patientRefused?: boolean;
  /** Prior / outside study: imaging done elsewhere (before care, or
   *  ordered by another provider). Holds findings only. It is NOT one
   *  of our referrals, so it never writes the matrix sent/done dates,
   *  never drives Case Flow and never counts in referral stats. */
  isPrior?: boolean;
};

export type ImagingReferral = ImagingFormState & {
  id: string;
  modalityLabel: "X-Ray" | "MRI" | "CT";
};

export const imagingRegions: ImagingRegionOption[] = [
  { label: "Brain", modalities: ["mri"] },
  { label: "Cervical", modalities: ["xray", "mri"] },
  { label: "Thoracic", modalities: ["xray", "mri"] },
  { label: "Lumbar", modalities: ["xray", "mri"] },
  { label: "Chest", modalities: ["xray", "mri"] },
  { label: "Sacrum", modalities: ["xray", "mri"] },
  { label: "Shoulder", modalities: ["xray", "mri"] },
  { label: "Humerus", modalities: ["xray"] },
  { label: "Elbow", modalities: ["xray", "mri"] },
  { label: "Forearm", modalities: ["xray"] },
  { label: "Wrist", modalities: ["xray", "mri"] },
  { label: "Hand", modalities: ["xray", "mri"] },
  { label: "Hip", modalities: ["xray", "mri"] },
  { label: "Femur", modalities: ["xray"] },
  { label: "Tibula/Fibula", modalities: ["xray"] },
  { label: "Knee", modalities: ["xray", "mri"] },
  { label: "Ankle", modalities: ["xray", "mri"] },
  { label: "Foot", modalities: ["xray", "mri"] },
];
export const lateralityOptions: ImagingLaterality[] = ["L", "R", "BL"];
const lateralityEnabledRegions = new Set([
  "shoulder",
  "elbow",
  "wrist",
  "hand",
  "hip",
  "knee",
  "ankle",
  "foot",
]);
const xrayFlexExtEnabledRegions = new Set(["cervical", "thoracic", "lumbar"]);

const lookupKey = (value: string) => value.trim().toLowerCase();

/** The MRI / CT region chips, in the case page's order. */
export function mriRegionLabels(): string[] {
  return imagingRegions.filter((r) => r.modalities.includes("mri")).map((r) => r.label);
}

export function supportsRegionLaterality(region: string) {
  return lateralityEnabledRegions.has(lookupKey(region));
}

export function supportsXrayFlexExt(region: string) {
  return xrayFlexExtEnabledRegions.has(lookupKey(region));
}

export function formatRegionLabel(region: string, lateralityByRegion: Record<string, ImagingLaterality>) {
  if (!supportsRegionLaterality(region)) {
    return region;
  }
  const laterality = lateralityByRegion[region];
  return laterality ? `${region} (${laterality})` : region;
}

export function cloneImagingFormState(value: ImagingFormState): ImagingFormState {
  return {
    ...value,
    regions: [...value.regions],
    flexExtRegions: [...value.flexExtRegions],
    lateralityByRegion: { ...value.lateralityByRegion },
    findings: value.findings ?? "",
  };
}

export function emptyImagingFormState(mode: ImagingMode): ImagingFormState {
  return {
    sentDate: "",
    center: "",
    isCt: mode === "mri" ? false : undefined,
    regions: [],
    lateralityByRegion: {},
    flexExtRegions: [],
    scheduledDate: "",
    doneDate: "",
    reportReceivedDate: "",
    reportReviewedDate: "",
    findings: "",
  };
}

export function formatImagingRegionsSummary(entry: ImagingReferral, mode: ImagingMode) {
  if (!entry.regions.length) {
    return "No regions selected";
  }
  return entry.regions
    .map((region) => {
      const baseLabel = formatRegionLabel(region, entry.lateralityByRegion);
      const hasFlexExt = mode === "xray" && entry.flexExtRegions.includes(region);
      return hasFlexExt ? `${baseLabel} (Flex/Ext)` : baseLabel;
    })
    .join(", ");
}

/** "X-Ray", or "MRI" / "CT" for the MRI/CT panel. */
export function imagingStudyLabel(mode: ImagingMode, draft: Pick<ImagingFormState, "isCt">): ImagingReferral["modalityLabel"] {
  return mode === "xray" ? "X-Ray" : draft.isCt ? "CT" : "MRI";
}

/**
 * The Case Flow dates a saved (non-prior) referral writes onto the case
 * matrix. Dates are already ISO (YYYY-MM-DD) or "".
 */
export function imagingMatrixFields(
  mode: ImagingMode,
  iso: { sent: string; scheduled: string; done: string; received: string; reviewed: string },
): Record<string, string> {
  return mode === "xray"
    ? { xraySent: iso.sent, xrayDone: iso.done, xrayReceived: iso.received, xrayReviewed: iso.reviewed }
    : { mriSent: iso.sent, mriScheduled: iso.scheduled, mriDone: iso.done, mriReceived: iso.received, mriReviewed: iso.reviewed };
}

/**
 * FINDINGS tokens are intended to be just the radiologist's prose
 * for the letter body — no dates, no modality prefix. Letters that
 * need the dated context already have XRAY_SUMMARY / MRI_CT_SUMMARY
 * (see report-generator.ts), which include the completed date plus
 * modality + regions.
 *
 * Per-referral disposition: a referral can be in three states:
 *   - Has findings text → use the text directly (no header so the
 *     simple single-referral case reads cleanly).
 *   - Marked Patient Refused → show "[Region(s)]: Patient refused"
 *     so the letter explicitly conveys WHY there's no report,
 *     instead of the previous silent fallback to "-".
 *   - Neither → skip (no info to convey).
 *
 * For multi-referral cases blocks are separated by blank lines so
 * each entry stays readable. Falls back to the legacy global
 * findings field, then "-" if truly empty.
 */
export function buildImagingFindingsString(referrals: ImagingReferral[], _mode?: ImagingMode): string {
  const blocks: string[] = [];
  for (const referral of referrals) {
    const text = referral.findings?.trim();
    if (text) {
      blocks.push(text);
      continue;
    }
    if (referral.patientRefused) {
      const regions =
        referral.regions.length > 0
          ? referral.regions
              .map((region) => formatRegionLabel(region, referral.lateralityByRegion))
              .join(", ")
          : referral.modalityLabel;
      blocks.push(`${regions}: Patient refused`);
    }
  }
  return blocks.join("\n\n");
}

/** XRAY_FINDINGS / MRI_CT_FINDINGS / SPECIALIST_RECOMMENDATIONS, same fallbacks as the case page. */
export function findingsTokensFor(input: {
  xrayReferrals: ImagingReferral[];
  mriReferrals: ImagingReferral[];
  specialistReferrals: { specialist: string; recommendations?: string }[];
  legacyXrayFindings: string;
  legacyMriFindings: string;
  legacySpecialistRecommendations: string;
}): { xray: string; mri: string; specialist: string } {
  const xray = buildImagingFindingsString(input.xrayReferrals, "xray") || input.legacyXrayFindings.trim() || "-";
  const legacyMri = usableLegacyMriFindings(input.legacyMriFindings, input.mriReferrals.map((r) => r.center ?? ""));
  const mri = buildImagingFindingsString(input.mriReferrals, "mri") || legacyMri || "-";
  const perSpec = input.specialistReferrals
    .filter((s) => s.recommendations?.trim())
    .map((s) => `${s.specialist}: ${s.recommendations!.trim()}`)
    .join("\n\n");
  const specialist = perSpec || input.legacySpecialistRecommendations.trim() || "-";
  return { xray, mri, specialist };
}

/** The imaging center's contact details as the Imaging Request template reads them. */
export interface ImagingCenterDetails {
  phone: string;
  fax: string;
  email: string;
  address: string;
}

/** The IMAGING_* (and REFERRAL_SENT_DATE) values for one entry's Imaging Request PDF. */
export function imagingRequestTokens(
  entry: ImagingReferral,
  mode: ImagingMode,
  center: ImagingCenterDetails | null,
  toUsDate: (value: string) => string,
): Record<string, string> {
  return {
    IMAGING_TYPE: entry.modalityLabel,
    IMAGING_CENTER: entry.center,
    IMAGING_PHONE: center?.phone ?? "",
    IMAGING_FAX: center?.fax ?? "",
    IMAGING_EMAIL: center?.email ?? "",
    IMAGING_ADDRESS: center?.address ?? "",
    IMAGING_REGIONS: formatImagingRegionsSummary(entry, mode),
    IMAGING_SENT_DATE: toUsDate(entry.sentDate),
    IMAGING_DONE_DATE: toUsDate(entry.doneDate),
    IMAGING_REPORT_RECEIVED_DATE: toUsDate(entry.reportReceivedDate),
    IMAGING_REPORT_REVIEWED_DATE: toUsDate(entry.reportReviewedDate),
    REFERRAL_SENT_DATE: toUsDate(entry.sentDate),
  };
}
