"use client";

import type { MouseEvent } from "react";

/**
 * Shared "+ Findings" link. Used by the "Completed Prior Care" row
 * (X-Ray / MRI) and by each X-Ray, MRI / CT and Specialist referral card,
 * so every "+ Findings" looks and behaves the same.
 */
export function AddFindingsLink({
  onClick,
  testId,
  asButton = false,
}: {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  testId?: string;
  /** Render as the shared small pill button (same as Generate PDF / Edit /
   *  Remove) instead of the inline text link used by Completed Prior Care. */
  asButton?: boolean;
}) {
  return (
    <button
      className={
        asButton
          ? "btn btn-secondary btn-sm whitespace-nowrap"
          : "whitespace-nowrap text-[var(--brand-primary)] underline-offset-2 hover:underline"
      }
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      + Findings
    </button>
  );
}

/**
 * Saved findings on a referral card: "Findings: …" with Edit and Remove,
 * where Remove clears only the findings text (the referral stays).
 */
export function ReferralFindingsLine({
  findings,
  onEdit,
  onRemove,
  testId,
}: {
  findings: string;
  onEdit: (event: MouseEvent<HTMLButtonElement>) => void;
  onRemove: () => void;
  testId?: string;
}) {
  return (
    <div className="mt-1" data-testid={testId}>
      <p className="whitespace-pre-wrap text-[var(--text-muted)]">
        <span className="font-semibold text-[var(--text-strong)]">Findings:</span> {findings.trim()}
      </p>
      <div className="mt-1 flex gap-2">
        <button className="btn btn-secondary btn-sm" onClick={onEdit} type="button">
          Edit Findings
        </button>
        <button className="btn btn-secondary btn-sm" onClick={onRemove} type="button">
          Remove Findings
        </button>
      </div>
    </div>
  );
}
