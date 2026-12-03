/**
 * Additional Details "paid" state: both Paid Date and a positive $ Paid Amount
 * are filled. Drives the money-green header and summary panel.
 */
export function isPaidFilled(paidDate: string, paidAmount: string | number): boolean {
  const amount = typeof paidAmount === "number" ? paidAmount : Number.parseFloat(String(paidAmount).replace(/[^0-9.]/g, ""));
  return paidDate.trim().length > 0 && Number.isFinite(amount) && amount > 0;
}

/** Money-green header (white text, WCAG AA ≈5.4:1). The summary panel
 *  uses the themed ok surface so it stays readable in NoteGoat Blue dark. */
export const PAID_GREEN = {
  header: "bg-[#1e7b4c]",
  panel: "tone-ok border",
} as const;
