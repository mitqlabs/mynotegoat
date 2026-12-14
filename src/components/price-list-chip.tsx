/** The one chip that names a price list ("2024–2026", "2027–Present"). */
export function PriceListChip({ label, suffix = "", testId }: { label: string; suffix?: string; testId?: string }) {
  return (
    <span
      className="inline-flex items-center whitespace-nowrap rounded-full border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--text-main)]"
      data-testid={testId}
    >
      {label}
      {suffix ? ` ${suffix}` : ""}
    </span>
  );
}
