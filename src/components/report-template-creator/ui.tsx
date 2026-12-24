"use client";

import type { ReactNode } from "react";

export const fieldClass =
  "w-full min-w-0 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-2 text-sm text-[var(--text-main)]";

export const headingClass = "text-[11px] font-bold tracking-[0.12em] text-[var(--text-muted)]";

export function SegmentedToggle<T extends string>({
  value,
  options,
  onChange,
  label,
  stretch = false,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  label: string;
  stretch?: boolean;
}) {
  return (
    <div
      aria-label={label}
      className={`${stretch ? "flex" : "inline-flex"} gap-1 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-1`}
      role="group"
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            aria-pressed={on}
            className={`${stretch ? "flex-1" : ""} whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-bold transition ${
              on ? "bg-[var(--brand-primary)] text-[var(--on-brand)] shadow-sm" : "text-[var(--text-muted)] hover:text-[var(--text-main)]"
            }`}
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Pill({
  children,
  onClick,
  used = false,
  disabled = false,
  title,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  used?: boolean;
  disabled?: boolean;
  title?: string;
  testId?: string;
}) {
  return (
    <button
      className={`rounded-full border px-3 py-1.5 text-left text-[13px] font-semibold leading-tight transition disabled:cursor-not-allowed disabled:opacity-45 ${
        used
          ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_18%,transparent)] text-[var(--text-main)]"
          : "border-[var(--line-soft)] bg-[var(--bg-soft)] text-[var(--text-main)] hover:border-[var(--brand-primary)]"
      }`}
      data-testid={testId}
      disabled={disabled}
      // Keep the highlight in the editor visible while picking.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      title={title}
      type="button"
    >
      {children}
    </button>
  );
}
