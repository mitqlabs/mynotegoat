"use client";

import { useEffect, useRef, useState } from "react";
import {
  composeAddressParts,
  parseAddressString,
  type AddressParts,
} from "@/lib/address-parts";

type Props = {
  /** Current composed single-line address string (the canonical storage shape). */
  value: string;
  /** Called with the newly-composed single-line address on every field edit. */
  onChange: (nextValue: string) => void;
  /** Optional class for the outermost wrapper. */
  className?: string;
  /** Optional smaller label styling for inline/quick-edit contexts. */
  compact?: boolean;
  /** Sit beside a sibling (email) instead of taking the full row. */
  embedded?: boolean;
  /** Tighter label gap and input padding for the case header. */
  tight?: boolean;
  /** Address 1 and Address 2 share one row. Used on the patient page. */
  pairStreet?: boolean;
  /** Missing Info: which must-have address boxes get the amber outline. */
  missing?: { address1?: boolean; city?: boolean; state?: boolean; zip?: boolean };
};

/**
 * Five-field address editor (Address 1, Address 2, City, State, ZIP).
 * Parses the incoming single-string value on mount / external change,
 * holds the parts in local state, and emits a composed single string
 * on every user edit. Existing stored values with all sorts of shapes
 * ("123 Main St", "Glendale, CA", "1234 Fake St., Unit 111, Glendale,
 *  CA 91206") all survive the round-trip.
 */
export function AddressFieldGroup({
  value,
  onChange,
  className,
  compact,
  embedded,
  tight,
  pairStreet,
  missing,
}: Props) {
  const [parts, setParts] = useState<AddressParts>(() => parseAddressString(value));
  // Track the LAST string we emitted so we can ignore the echo when the
  // parent re-renders with the same value we just emitted. Without this
  // guard, every parent re-render would re-parse and reset uncommitted
  // field state (e.g., a user mid-typing "CA" gets their input snapped
  // back to just "C" after parse re-runs).
  const lastEmittedRef = useRef<string>(composeAddressParts(parts));

  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    setParts(parseAddressString(value));
    lastEmittedRef.current = value;
  }, [value]);

  const emit = (next: AddressParts) => {
    setParts(next);
    const composed = composeAddressParts(next);
    lastEmittedRef.current = composed;
    onChange(composed);
  };

  const labelCls = compact
    ? "text-xs font-semibold text-[var(--text-muted)]"
    : tight
      ? "text-sm font-semibold leading-4 text-[var(--text-muted)]"
      : "text-sm font-semibold text-[var(--text-muted)]";
  const inputCls = compact
    ? "rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
    : tight || pairStreet
      ? "min-w-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-1.5 text-[var(--text-main)]"
      : "rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2";
  const stackGap = tight ? "gap-0.5" : "gap-1";
  const rootCls = pairStreet
    ? `grid w-full min-w-0 grid-cols-6 gap-2 ${className ?? ""}`
    : embedded
    ? `flex min-w-0 flex-[1_1_36rem] flex-wrap gap-x-2 gap-y-1.5 ${className ?? ""}`
    : `flex w-full min-w-0 flex-wrap gap-2 ${className ?? ""}`;
  const streetCls = pairStreet ? "col-span-3" : "";
  const cityCls = pairStreet ? "col-span-3" : "";
  const stateCls = pairStreet ? "col-span-1" : "";
  const miss = (on?: boolean) => (on ? " missing-info-field" : "");
  const zipCls = pairStreet ? "col-span-2" : "";

  return (
    // `min-w-0` on the outer wrapper lets the flex container shrink
    // inside a narrower grid cell without forcing horizontal scroll
    // on the enclosing page. All fields also use `min-w-0` on their
    // <input> so they don't enforce intrinsic widths from the
    // placeholder text.
    <div className={rootCls}>
      <label className={`grid min-w-0 flex-[2_1_180px] ${streetCls} ${stackGap}`}>
        <span className={labelCls}>Address 1</span>
        <input
          className={`${inputCls} min-w-0${miss(missing?.address1)}`}
          onChange={(event) =>
            emit({ ...parts, address1: event.target.value })
          }
          placeholder="Street Address"
          value={parts.address1}
        />
      </label>
      <label className={`grid min-w-0 flex-[1_1_190px] ${streetCls} ${stackGap}`}>
        <span className={labelCls}>Address 2</span>
        <input
          className={`${inputCls} min-w-0`}
          onChange={(event) =>
            emit({ ...parts, address2: event.target.value })
          }
          placeholder="Unit / Suite (Optional)"
          value={parts.address2}
        />
      </label>
      <label className={`grid min-w-0 flex-[1_1_130px] ${cityCls} ${stackGap}`}>
        <span className={labelCls}>City</span>
        <input
          className={`${inputCls} min-w-0${miss(missing?.city)}`}
          onChange={(event) =>
            emit({ ...parts, city: event.target.value })
          }
          placeholder="City"
          value={parts.city}
        />
      </label>
      <label className={`grid shrink-0 ${pairStreet ? "" : "w-[60px]"} ${stateCls} ${stackGap}`}>
        <span className={labelCls}>State</span>
        <input
          className={`${inputCls} min-w-0 uppercase${miss(missing?.state)}`}
          maxLength={2}
          onChange={(event) =>
            emit({
              ...parts,
              state: event.target.value.replace(/[^A-Za-z]/g, "").toUpperCase(),
            })
          }
          placeholder="State"
          value={parts.state}
        />
      </label>
      <label className={`grid shrink-0 ${pairStreet ? "" : "w-[96px]"} ${zipCls} ${stackGap}`}>
        <span className={labelCls}>ZIP</span>
        <input
          className={`${inputCls} min-w-0${miss(missing?.zip)}`}
          inputMode="numeric"
          maxLength={10}
          onChange={(event) =>
            emit({
              ...parts,
              zip: event.target.value.replace(/[^\d-]/g, ""),
            })
          }
          placeholder="ZIP"
          value={parts.zip}
        />
      </label>
    </div>
  );
}
