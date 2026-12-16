/**
 * The one chip that names a price list ("2024–2026", "2027–Present").
 *
 * compact: the short, quiet version shown on the visit's charges view,
 * e.g. "24/26 PS" or "27+ PS". The full name is on hover (tooltip).
 */
export function PriceListChip({
  label,
  suffix = "",
  testId,
  compact = false,
}: {
  label: string;
  suffix?: string;
  testId?: string;
  compact?: boolean;
}) {
  const full = `${label}${suffix ? ` ${suffix}` : ""}`;
  if (compact) {
    return (
      <span
        aria-label={full}
        className="inline-flex items-center whitespace-nowrap rounded-full border border-[var(--line-soft)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--text-muted)]"
        data-testid={testId}
        title={full}
      >
        {shortPriceListLabel(label)}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center whitespace-nowrap rounded-full border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--text-main)]"
      data-testid={testId}
    >
      {full}
    </span>
  );
}

const yy = (year: string) => year.slice(-2);

/**
 * "2024–2026" → "24/26 PS", "2027–Present" → "27+ PS", "2027" → "27 PS",
 * "Through 2026" → "≤26 PS". Anything else is shown as is.
 */
export function shortPriceListLabel(label: string): string {
  const text = label.trim();
  let m = text.match(/^(\d{4})\s*[–-]\s*(\d{4})$/);
  if (m) return `${yy(m[1])}/${yy(m[2])} PS`;
  m = text.match(/^(\d{4})\s*[–-]\s*Present$/i);
  if (m) return `${yy(m[1])}+ PS`;
  m = text.match(/^(\d{4})$/);
  if (m) return `${yy(m[1])} PS`;
  m = text.match(/^Through\s+(\d{4})$/i);
  if (m) return `≤${yy(m[1])} PS`;
  return text;
}
