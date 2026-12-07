"use client";

/**
 * ONE shared weekly office-hours editor. Used by Office Settings → Schedule →
 * Office Hours (per location) and by Office Locations, so both edit the same
 * stored hours the same way. Pure UI: the parent decides where hours are saved.
 */

import { TimeInput12h } from "@/components/time-input-12h";
import { ToggleSwitch } from "@/components/toggle-switch";
import { weekdayLabels, type DailyOfficeHours } from "@/lib/schedule-settings";

export type OfficeHourPatch = Partial<DailyOfficeHours>;

export function OfficeHoursEditor({
  hours,
  onChange,
}: {
  hours: DailyOfficeHours[];
  onChange: (dayOfWeek: number, patch: OfficeHourPatch) => void;
}) {
  const timeCls =
    "w-[7.5rem] rounded-md border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-xs";
  return (
    <div className="grid gap-1">
      {hours.map((h) => (
        <div key={h.dayOfWeek} className="flex items-center gap-2">
          <span className="w-9 shrink-0 text-[11px] font-semibold text-[var(--text-muted)]">
            {weekdayLabels[h.dayOfWeek].slice(0, 3)}
          </span>
          <ToggleSwitch
            checked={h.enabled}
            onChange={(on) => onChange(h.dayOfWeek, { enabled: on })}
            ariaLabel={`${weekdayLabels[h.dayOfWeek]} open`}
          />
          {h.enabled ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <TimeInput12h
                inputClassName={timeCls}
                onChange={(v) => onChange(h.dayOfWeek, { start: v })}
                value={h.start}
              />
              <span className="text-xs text-[var(--text-muted)]">–</span>
              <TimeInput12h
                inputClassName={timeCls}
                onChange={(v) => onChange(h.dayOfWeek, { end: v })}
                value={h.end}
              />
              {h.start2 && h.end2 ? (
                <>
                  <span className="text-[10px] font-semibold text-[var(--text-muted)]">then</span>
                  <TimeInput12h
                    inputClassName={timeCls}
                    onChange={(v) => onChange(h.dayOfWeek, { start2: v })}
                    value={h.start2}
                  />
                  <span className="text-xs text-[var(--text-muted)]">–</span>
                  <TimeInput12h
                    inputClassName={timeCls}
                    onChange={(v) => onChange(h.dayOfWeek, { end2: v })}
                    value={h.end2}
                  />
                  <button
                    className="text-xs font-semibold text-[var(--text-muted)] hover:text-[#b43b34]"
                    onClick={() => onChange(h.dayOfWeek, { start2: undefined, end2: undefined })}
                    title="Remove the split (lunch) break"
                    type="button"
                  >
                    ✕
                  </button>
                </>
              ) : (
                <button
                  className="rounded-md border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[var(--brand-primary)]"
                  onClick={() => onChange(h.dayOfWeek, { start2: "14:00", end2: h.end })}
                  title="Add a lunch break / second block"
                  type="button"
                >
                  + Split
                </button>
              )}
            </div>
          ) : (
            <span className="text-xs text-[var(--text-muted)]">Closed</span>
          )}
        </div>
      ))}
    </div>
  );
}
