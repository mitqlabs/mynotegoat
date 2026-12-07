"use client";

/**
 * Office Settings → Schedule → Office Hours.
 *
 * Office hours are kept per office location (locations[i].officeHours), which is
 * what the Schedule reads when a location is in view (or for the sole office).
 *  - 1 location:  that location's hours editor, right here.
 *  - 2+ locations: a location picker, then the picked location's hours.
 *  - 0 locations (office never set up locations): the global schedule hours.
 * Uses the shared OfficeHoursEditor, the same one Office Locations uses.
 */

import { useState } from "react";
import { OfficeHoursEditor, type OfficeHourPatch } from "@/components/office-hours-editor";
import { useOfficeSettings } from "@/hooks/use-office-settings";
import { useScheduleSettings } from "@/hooks/use-schedule-settings";
import { locationLabel } from "@/lib/office-settings";

export function ScheduleOfficeHoursCard() {
  const { officeSettings, updateOfficeSettings } = useOfficeSettings();
  const { scheduleSettings, updateOfficeHour } = useScheduleSettings();
  const locations = officeSettings.locations ?? [];
  const globalHours = scheduleSettings.officeHours;

  const [pickedId, setPickedId] = useState<string>("");
  const picked = locations.find((l) => l.id === pickedId) ?? locations[0] ?? null;

  const patchLocationHour = (locId: string, dayOfWeek: number, patch: OfficeHourPatch) =>
    updateOfficeSettings((cur) => ({
      locations: (cur.locations ?? []).map((l) => {
        if (l.id !== locId) return l;
        // Absent = inherit the global schedule hours; start from those so the
        // other days keep exactly what the Schedule was already using.
        const base = l.officeHours ?? globalHours;
        return {
          ...l,
          officeHours: base.map((h) => (h.dayOfWeek === dayOfWeek ? { ...h, ...patch } : h)),
        };
      }),
    }));

  return (
    <article className="rounded-xl border border-[var(--line-soft)] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-lg font-semibold">Office Hours</h4>
        {locations.length > 1 && picked && (
          <label className="inline-flex items-center gap-2 text-sm font-semibold">
            Location
            <select
              className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
              onChange={(event) => setPickedId(event.target.value)}
              value={picked.id}
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {locationLabel(loc)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="mt-3">
        {picked ? (
          <OfficeHoursEditor
            hours={picked.officeHours ?? globalHours}
            onChange={(day, patch) => patchLocationHour(picked.id, day, patch)}
          />
        ) : (
          <OfficeHoursEditor
            hours={globalHours}
            onChange={(day, patch) => updateOfficeHour(day, patch)}
          />
        )}
      </div>
    </article>
  );
}
