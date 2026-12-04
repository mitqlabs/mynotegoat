"use client";

import { useEffect, useRef, useState } from "react";
import { updatePatientRecordById } from "@/lib/mock-data";
import { forceSyncNow } from "@/lib/storage-sync-interceptor";
import { officeCellLabel, officeMenuChoices, officePatch } from "@/lib/office-assign";

type Loc = { id: string; name?: string; nickname?: string };

function Chevron() {
  return (
    <svg aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" fill="none" viewBox="0 0 12 12">
      <path
        d="M2.5 4.25 6 7.75 9.5 4.25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.25"
      />
    </svg>
  );
}

/**
 * Patients and Case list office cell: a slim outlined dropdown to pick an office.
 * Saves right away through the normal patient save path (local record +
 * patients-table dual-write, then a forced sync) and shows Saving/Saved/Failed.
 */
export function OfficeCellMenu({
  patientId,
  locationId,
  locations,
  readOnly,
  onSaved,
}: {
  patientId: string;
  locationId: string | undefined;
  locations: ReadonlyArray<Loc>;
  readOnly?: boolean;
  onSaved?: (locationId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const boxRef = useRef<HTMLSpanElement>(null);
  const label = officeCellLabel(locationId, locations);
  const assigned = locations.some((l) => l.id === locationId);

  // Document listeners only while THIS menu is open. Each Patients row has one
  // of these; listening for the component's whole life put one mousedown +
  // keydown listener per row on the document (hundreds on a multi-office list).
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  useEffect(() => {
    if (state !== "saved") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);

  const choose = async (id: string) => {
    setOpen(false);
    if ((locationId ?? "") === id) return;
    setState("saving");
    try {
      const saved = updatePatientRecordById(patientId, officePatch(id));
      if (!saved) throw new Error("patient not found");
      onSaved?.(id);
      await forceSyncNow();
      setState("saved");
    } catch (err) {
      console.error("[patients] office save failed:", err);
      setState("error");
    }
  };

  // Fixed width so every row's control starts at the same x and has the same size;
  // long office names truncate with an ellipsis (full name in the tooltip).
  const trigger = `inline-flex h-6 w-[8.5rem] max-w-full shrink-0 items-center justify-between gap-1 rounded-md border border-[var(--line-soft)] bg-transparent px-1.5 text-sm font-normal leading-none ${
    assigned ? "text-[var(--text-main)]" : "text-[var(--text-muted)]"
  }`;

  if (readOnly)
    return (
      <span className={trigger} title={label}>
        <span className="min-w-0 truncate">{label}</span>
      </span>
    );

  return (
    <span className="relative inline-flex shrink-0 items-center" ref={boxRef}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        className={`${trigger} hover:border-[color-mix(in_srgb,var(--text-muted)_50%,var(--line-soft))] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--brand-primary)]`}
        onClick={() => setOpen((o) => !o)}
        title={`${label} — choose this patient's office`}
        type="button"
      >
        <span className="min-w-0 truncate">{label}</span>
        <Chevron />
      </button>
      {state === "error" && (
        <span
          className="ml-1 text-[11px] font-semibold text-red-700"
          role="status"
        >
          Not saved
        </span>
      )}
      {open && (
        <span
          className="absolute left-0 top-full z-30 mt-1 grid w-max min-w-[12rem] rounded-md border border-[var(--line-soft)] bg-[var(--bg-panel)] py-1 shadow-lg"
          role="menu"
        >
          {officeMenuChoices(locations).map((c) => (
            <button
              className={`whitespace-nowrap px-3 py-1.5 text-left text-sm hover:bg-[color-mix(in_srgb,var(--brand-primary)_6%,transparent)] ${
                (locationId ?? "") === c.id || (!c.id && !assigned) ? "font-semibold text-[var(--brand-primary)]" : "text-[var(--text-main)]"
              }`}
              key={c.id || "none"}
              onClick={() => void choose(c.id)}
              role="menuitem"
              type="button"
            >
              {c.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
