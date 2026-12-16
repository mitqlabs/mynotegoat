"use client";

import { missingInfoLabels, type MissingInfoKey } from "@/lib/missing-info";

/** Adds the subtle amber outline class when this must-have field is blank. */
export function missingInfoClass(keys: readonly MissingInfoKey[] | undefined, key: MissingInfoKey) {
  return keys?.includes(key) ? " missing-info-field" : "";
}

/**
 * Compact "Missing Info: ..." warning. Display only: it never blocks saving
 * and never writes anything. Hidden once every must-have field is filled.
 */
export function MissingInfoWarning({ keys, className = "" }: { keys: readonly MissingInfoKey[]; className?: string }) {
  if (keys.length === 0) return null;
  return (
    <div
      className={`tone-warn flex flex-wrap items-baseline gap-x-1.5 rounded-lg border px-2.5 py-1 text-sm ${className}`}
      data-testid="missing-info-warning"
      role="status"
    >
      <span className="font-bold">⚠ Missing Info:</span>
      <span>{missingInfoLabels(keys).join(", ")}</span>
    </div>
  );
}

/** Small, discreet "Missing Info" chip for list rows; hover lists the fields. */
export function MissingInfoChip({ keys }: { keys: readonly MissingInfoKey[] }) {
  if (keys.length === 0) return null;
  return (
    <span
      className="tone-warn-badge inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-4"
      data-testid="missing-info-chip"
      title={`Missing Info: ${missingInfoLabels(keys).join(", ")}`}
    >
      Missing Info
    </span>
  );
}
