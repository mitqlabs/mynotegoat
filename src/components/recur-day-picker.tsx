import { weekdayLabels } from "@/lib/schedule-settings";

const dayOptions = [
  { day: 0, short: "S" },
  { day: 1, short: "M" },
  { day: 2, short: "T" },
  { day: 3, short: "W" },
  { day: 4, short: "Th" },
  { day: 5, short: "F" },
  { day: 6, short: "S" },
] as const;

/**
 * Weekday chips for a weekly recurrence. `openDays` is the office-hours
 * set (Sunday 0 … Saturday 6). Closed days stay visible and disabled.
 * This only reports a toggle; it does not save appointments.
 */
export function RecurDayPicker({
  openDays,
  selectedDays,
  onToggle,
  className = "flex flex-wrap gap-2",
}: {
  openDays: ReadonlySet<number>;
  selectedDays: readonly number[];
  onToggle: (day: number) => void;
  className?: string;
}) {
  return (
    <div className={className}>
      {dayOptions.map((option) => {
        const open = openDays.has(option.day);
        const selected = open && selectedDays.includes(option.day);
        const label = open
          ? weekdayLabels[option.day]
          : `${weekdayLabels[option.day]} (closed in office hours)`;
        return (
          <button
            key={option.day}
            aria-label={label}
            aria-pressed={selected}
            className="recur-day"
            disabled={!open}
            onClick={() => {
              if (!open) return;
              onToggle(option.day);
            }}
            title={label}
            type="button"
          >
            {option.short}
          </button>
        );
      })}
    </div>
  );
}
