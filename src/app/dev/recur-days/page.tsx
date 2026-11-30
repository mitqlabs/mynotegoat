"use client";

/**
 * Fixture for the Recurs Every weekday chips. Local state only.
 * Not linked from the app. Does not read or write patient files.
 */

import { useLayoutEffect, useState } from "react";
import { RecurDayPicker } from "@/components/recur-day-picker";

/** Monday–Thursday open. Friday and the weekend closed, matching a typical office. */
const OPEN_DAYS = new Set([1, 2, 3, 4]);

function PickerPanel({
  label,
  initial,
}: {
  label: string;
  initial: number[];
}) {
  const [days, setDays] = useState(initial);
  return (
    <section className="w-[420px] rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3" data-panel={label}>
      <p className="mb-2 text-sm font-semibold text-[var(--text-muted)]">Recurs Every</p>
      <RecurDayPicker
        openDays={OPEN_DAYS}
        selectedDays={days}
        onToggle={(day) =>
          setDays((current) =>
            current.includes(day) ? current.filter((entry) => entry !== day) : [...current, day],
          )
        }
      />
      <p className="mt-2 text-xs text-[var(--text-muted)]">Only office-open days are selectable.</p>
    </section>
  );
}

export default function RecurDaysPreviewPage() {
  // The boot script paints from saved theme prefs and can run after the
  // layout tag. Re-assert NoteGoat Blue dark before paint. Nothing is stored.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-brand", "blue");
    root.setAttribute("data-tone", "dark");
    root.setAttribute("data-theme-lock", "1");
  }, []);

  return (
    <div className="flex min-h-screen flex-col gap-6 bg-[var(--bg-canvas)] p-8 text-[var(--text-main)]">
      <PickerPanel label="none" initial={[]} />
      <PickerPanel label="some" initial={[1, 3, 4]} />
    </div>
  );
}
