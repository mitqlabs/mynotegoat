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
  completed_date?: string;
  scheduled_date?: string;
  recommendations?: string;
  findings?: string;
}

function dayKey(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (iso) return `${iso[1]}${iso[2].padStart(2, "0")}${iso[3].padStart(2, "0")}`;
  const us = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[\sT,].*)?$/.exec(s);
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
  const visit =
    dayKey(entry.completedDate) ||
    dayKey(entry.completed_date) ||
    dayKey(entry.scheduledDate) ||
    dayKey(entry.scheduled_date);
  return Boolean(discharge && visit && visit > discharge);
}

/**
 * The Discharge date RPT-05 compares against: the report's Discharge date, or,
 * when that box is empty, the latest Discharge encounter in the report.
 */
export function dischargeDateForGuard(
  dischargeDate: string | undefined,
  encounters: ReadonlyArray<{ appointmentType?: string; encounterDate?: string }>,
): string {
  if (dayKey(dischargeDate)) return (dischargeDate ?? "").trim();
  let best = "";
  let bestKey = "";
  for (const e of encounters) {
    if (!/discharg/i.test(e.appointmentType ?? "")) continue;
    const key = dayKey(e.encounterDate);
    if (key && key > bestKey) {
      bestKey = key;
      best = (e.encounterDate ?? "").trim();
    }
  }
  return best;
}

/** False for a blank or placeholder specialist name ("-", "N/A", "none"). */
export function hasSpecialistName(name: string | undefined): boolean {
  const n = (name ?? "").replace(/[\u2010-\u2015\u2212]/g, "-").trim().toLowerCase();
  return Boolean(n) && !/^-+$/.test(n) && !["n/a", "na", "none"].includes(n);
}
