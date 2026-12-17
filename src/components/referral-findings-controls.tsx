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
 * Saved findings on a referral card: just the "Findings: …" text.
 * The "Edit Findings" button now sits inline right after Remove on the
 * card's action row (Mike 12/17), via EditFindingsButton below.
 * The separate one-click remove button was dropped (Mike 12/17: accidental
 * clicks); to delete findings, open Edit Findings, clear the text and Save.
 */
export function ReferralFindingsLine({
  findings,
  testId,
}: {
  findings: string;
  testId?: string;
}) {
  return (
    <div className="mt-1" data-testid={testId}>
      <p className="whitespace-pre-wrap text-[var(--text-muted)]">
        <span className="font-semibold text-[var(--text-strong)]">Findings:</span> {findings.trim()}
      </p>
    </div>
  );
}

/**
 * Shared "Edit Findings" pill button (same style as Generate PDF / Edit /
 * Remove / + Findings). Shown right after Remove on a referral card that
 * already has saved findings.
 */
export function EditFindingsButton({
  onClick,
  testId,
}: {
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  testId?: string;
}) {
  return (
    <button
      className="btn btn-secondary btn-sm whitespace-nowrap"
      data-testid={testId}
      onClick={onClick}
      type="button"
    >
      Edit Findings
    </button>
  );
}
