/**
 * RPT-05: a specialist / Pain Management visit that happened AFTER the
 * Discharge date never puts findings or recommendations into the PI Discharge
 * report. Only "Referred to [Specialist]" shows.
 *
 * Shared by the on-site Report Generator and G.O.A.T.+ so the date check holds
 * even when the PDF is made by hand. Pure, zero I/O.
 */
export interface GuardableSpecialistReferral {
  specialist: string;
  scheduledDate?: string;
  completedDate?: string;
  recommendations?: string;
  findings?: string;
}

function dayKey(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(s);
  if (!us) return "";
  const year = us[3].length === 2 ? `20${us[3]}` : us[3];
  return `${year}${us[1].padStart(2, "0")}${us[2].padStart(2, "0")}`;
}

export function isPostDischargeReportName(reportName: string | undefined): boolean {
  return /discharge/i.test(reportName ?? "");
}

/** The visit date is the Completed date, or the Scheduled date when Completed is blank. */
export function isPostDischargeVisit(entry: GuardableSpecialistReferral, dischargeDate: string | undefined): boolean {
  const discharge = dayKey(dischargeDate);
  const visit = dayKey(entry.completedDate) || dayKey(entry.scheduledDate);
  return Boolean(discharge && visit && visit > discharge);
}
