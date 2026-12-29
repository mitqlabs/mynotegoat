"use client";

export type RecurrenceHolidayRow = {
  key: string;
  /** ISO date, YYYY-MM-DD. */
  date: string;
  name: string;
  /** e.g. "Mon, Oct 12, 2026". */
  dateLabel: string;
  /** Already a CLOSED key date: follows the closure behaviour, no checkbox. */
  officeClosed: boolean;
  /** Already an OPEN key date: a normal day, no choice. */
  officeOpen: boolean;
  /** Suggested on Key Dates and waiting for approval: visits stay booked. */
  officePending?: boolean;
  /** Weekday the office is normally closed (Office Hours): no choice. */
  regularDayOff: boolean;
  /** Non-canceled appointments already on this date (all patients). */
  bookedCount: number;
};

type RecurrenceHolidayTableProps = {
  holidays: RecurrenceHolidayRow[];
};

/**
 * Federal holidays inside a recurring series' range, shown full-width
 * under the Ends By / End Date / Projected row of the New Appointment
 * modal: name | date | status. New holidays wait for Key Dates approval.
 */
export function RecurrenceHolidayTable({ holidays }: RecurrenceHolidayTableProps) {
  if (!holidays.length) return null;
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-[rgba(201,66,58,0.3)] bg-white">
      <p className="border-b border-[rgba(201,66,58,0.2)] bg-[rgba(201,66,58,0.06)] px-3 py-1.5 text-xs font-semibold text-[#b43b34]">
        Holidays In This Range:
      </p>
      <ul className="text-xs">
        {holidays.map((holiday) => (
          <li
            key={holiday.key}
            className="grid grid-cols-1 gap-x-4 gap-y-0.5 border-t border-[rgba(201,66,58,0.12)] min-h-7 px-3 py-1 first:border-t-0 even:bg-[rgba(201,66,58,0.03)] sm:grid-cols-[minmax(0,1fr)_9.5rem_7rem_12rem] sm:items-center"
          >
            <span className="truncate font-semibold text-[#b43b34]" title={holiday.name}>
              {holiday.name}
            </span>
            <span className="whitespace-nowrap tabular-nums text-[#b43b34]">{holiday.dateLabel}</span>
            <span className="whitespace-nowrap tabular-nums text-[var(--text-muted)]">
              {holiday.regularDayOff
                ? ""
                : holiday.bookedCount === 0
                  ? "No appointments"
                  : `${holiday.bookedCount} appointment${holiday.bookedCount === 1 ? "" : "s"}`}
            </span>
            <span className="whitespace-nowrap sm:justify-self-end">
              {holiday.officeClosed ? (
                <span className="text-[var(--text-muted)]">Office closed (Key Date)</span>
              ) : holiday.officeOpen ? (
                <span className="font-semibold text-[#257a49]">Open (Key Date)</span>
              ) : holiday.regularDayOff ? (
                <span className="text-[var(--text-muted)]">Office closed (regular day off)</span>
              ) : (
                <span className="text-[var(--text-muted)]">Pending Approval</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
