"use client";

import { useRef, type ComponentPropsWithoutRef } from "react";

type Props = Pick<
  ComponentPropsWithoutRef<"input">,
  "onBlur" | "onChange" | "onKeyDown"
> & { value: string };

/** Inline time editor for the encounter list. */
export function EncounterQuickTimeInput({ onBlur, onChange, onKeyDown, value }: Props) {
  const preserveSelectionUntilMouseUp = useRef(false);

  return (
    <input
      autoFocus
      className="relative z-10 w-full min-w-[6.25rem] rounded-md border border-[var(--line-soft)] bg-white px-1.5 py-0.5 text-xs tabular-nums"
      // No numeric inputMode + no digit
      // filter on the value: the user types
      // "4:45pm" / "445p" / "16:45" and the
      // parser handles it on commit. The
      // old digit-only filter forced the
      // user to translate 4:45 PM into
      // 16:45 in their head every time.
      maxLength={11}
      onBlur={(event) => {
        preserveSelectionUntilMouseUp.current = false;
        onBlur?.(event);
      }}
      onChange={(event) => {
        preserveSelectionUntilMouseUp.current = false;
        onChange?.(event);
      }}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        preserveSelectionUntilMouseUp.current = false;
        onKeyDown?.(event);
      }}
      onMouseDown={(event) => {
        preserveSelectionUntilMouseUp.current =
          event.button === 0 && document.activeElement !== event.currentTarget;
      }}
      onMouseUp={(event) => {
        if (preserveSelectionUntilMouseUp.current) {
          preserveSelectionUntilMouseUp.current = false;
          event.preventDefault();
          event.currentTarget.select();
        }
      }}
      placeholder="4:45 PM"
      title="Type a time, then press Enter (Escape cancels)"
      value={value}
    />
  );
}
