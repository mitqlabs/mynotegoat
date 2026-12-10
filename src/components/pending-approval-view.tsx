"use client";

import { pendingCopy } from "@/lib/signup-profile";

const STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  rejected: "Not Approved",
  suspended: "Suspended",
  approved: "Approved",
};

/** The Pending Approval screen. The page feeds it; a local preview can too. */
export function PendingApprovalView({
  email,
  approvalStatus,
  loading,
  error,
  onRefresh,
  onSignOut,
}: {
  email: string;
  approvalStatus: string;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onSignOut: () => void;
}) {
  const copy = pendingCopy(approvalStatus);
  return (
    <div className="space-y-5" data-testid="pending-approval">
      <div>
        <img
          src="/goat-avatar/tablet-256.png"
          alt="My Note Goat"
          className="mx-auto mb-3 h-28 w-28 rounded-full object-cover"
        />
        <p className="text-center text-xl font-semibold text-[var(--text-main)]">My Note Goat</p>
        <h1 className="mt-2 text-3xl font-semibold text-[var(--text-main)]">{copy.heading}</h1>
        <p className="mt-2 text-[15px] text-[var(--text-muted)]">{copy.body}</p>
      </div>

      <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--bg-soft)] px-4 py-3">
        <div className="text-sm text-[var(--text-muted)]">Account</div>
        <div className="text-base font-semibold text-[var(--text-main)]">{email || "Loading..."}</div>
        <div className="mt-1 text-sm text-[var(--text-muted)]">
          Status: <span className="font-semibold text-[var(--text-main)]">{STATUS_LABEL[approvalStatus] ?? approvalStatus}</span>
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-[14px] bg-[var(--brand-primary)] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"
        >
          {loading ? "Checking..." : "Refresh Status"}
        </button>

        <button
          type="button"
          onClick={onSignOut}
          className="rounded-[14px] border border-[var(--line-strong)] bg-white px-5 py-3 text-sm font-semibold text-[var(--text-main)]"
        >
          Sign Out
        </button>
      </div>
    </div>
  );
}
