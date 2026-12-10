"use client";

import { useMemo, useState } from "react";
import { CollapsibleSection } from "@/components/collapsible-section";
import { Button } from "@/components/ui/button";
import type { ApprovalStatus } from "@/lib/auth-access";
import {
  adminMatchesSearch,
  countOffices,
  isOfficeCardOpen,
  groupAccountsByOffice,
  officeMatchesSearch,
  officeMatchesStatus,
  titleCaseStatus,
  type AccountRow,
  type OfficeDirectory,
  type OfficeGroup,
  type StatusFilter,
  type TeamUser,
} from "@/lib/admin-offices";

const subscriptionStatusColors: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  trialing: "bg-blue-100 text-blue-800",
  past_due: "bg-amber-100 text-amber-800",
  canceled: "bg-red-100 text-red-800",
  unpaid: "bg-red-100 text-red-800",
  incomplete: "bg-gray-200 text-gray-700",
};

const statusColors: Record<ApprovalStatus, string> = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  rejected: "bg-red-100 text-red-800",
  suspended: "bg-gray-200 text-gray-700",
};

/**
 * The filter tabs. A later Members / billing upgrade adds its tab here ("Not Paying")
 * and its own matcher in admin-offices.ts. Nothing else on the page has to change.
 */
const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "suspended", label: "Suspended" },
];

const PLAN_LABELS: Record<string, string> = {
  tracking: "Tracking",
  track_schedule: "Track + Schedule",
  complete: "Complete",
};

const chip = "rounded-full px-2 py-0.5 text-xs font-semibold";

function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

export interface AdminAccountsViewProps {
  accounts: AccountRow[];
  /** null while loading or when it could not be loaded (see directoryError). */
  directory: OfficeDirectory | null;
  directoryError?: string;
  loading: boolean;
  error: string;
  actionLoading: string | null;
  onRefresh: () => void;
  onStatus: (userId: string, status: ApprovalStatus) => void;
  onPlan: (userId: string, tier: string) => void;
}

function StatusChip({ status }: { status: ApprovalStatus | null }) {
  if (!status) return <span className={`${chip} bg-gray-100 text-gray-500`}>No Login Record</span>;
  return <span className={`${chip} ${statusColors[status]}`}>{titleCaseStatus(status)}</span>;
}

function PaymentChip({ account }: { account: AccountRow }) {
  if (account.stripe_subscription_status) {
    return (
      <span className={`${chip} ${subscriptionStatusColors[account.stripe_subscription_status] ?? "bg-gray-200 text-gray-700"}`}>
        Payment: {titleCaseStatus(account.stripe_subscription_status)}
      </span>
    );
  }
  if (!account.stripe_customer_id) {
    return <span className={`${chip} bg-gray-100 text-gray-500`}>No Payment</span>;
  }
  return null;
}

/** The owner's actions. They change ONLY this login. */
function OwnerActions({
  account,
  label,
  teamCount,
  disabled,
  onStatus,
  onPlan,
}: {
  account: AccountRow;
  label: string;
  teamCount: number;
  disabled: boolean;
  onStatus: AdminAccountsViewProps["onStatus"];
  onPlan: AdminAccountsViewProps["onPlan"];
}) {
  const confirmThenSet = (status: ApprovalStatus, verb: string) => {
    if (teamCount > 0) {
      const ok = window.confirm(
        `${verb} ${label}?\n\nThis changes only the owner login (${account.email}). Its ${teamCount} team ${
          teamCount === 1 ? "login keeps its" : "logins keep their"
        } own status.`,
      );
      if (!ok) return;
    }
    onStatus(account.user_id, status);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`Plan For ${label}`}
        className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm"
        value={account.plan_tier ?? "complete"}
        onChange={(e) => onPlan(account.user_id, e.target.value)}
        disabled={disabled}
      >
        <option value="tracking">Tracking</option>
        <option value="track_schedule">Track + Schedule</option>
        <option value="complete">Complete</option>
      </select>
      {account.approval_status !== "approved" && (
        <button
          type="button"
          onClick={() => onStatus(account.user_id, "approved")}
          disabled={disabled}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
        >
          Approve
        </button>
      )}
      {account.approval_status !== "rejected" && (
        <Button variant="danger" size="sm" disabled={disabled} onClick={() => confirmThenSet("rejected", "Reject")}>
          Reject
        </Button>
      )}
      {account.approval_status === "approved" && (
        <Button size="sm" disabled={disabled} onClick={() => confirmThenSet("suspended", "Suspend")}>
          Suspend
        </Button>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">{label}</dt>
      <dd className="text-sm text-[var(--text-main)]">{value}</dd>
    </div>
  );
}

function TeamRow({ user }: { user: TeamUser }) {
  return (
    <li className="grid gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1.2fr)_290px] sm:items-center">
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold text-[var(--text-main)]">{user.name || user.email}</div>
        {user.name && <div className="truncate text-xs text-[var(--text-muted)]">{user.email}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
        <span className="text-sm text-[var(--text-main)]">{user.role || "Team Member"}</span>
        {user.access && <span className={`${chip} bg-blue-100 text-blue-800`}>{user.access}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)] sm:justify-end">
        <StatusChip status={user.status} />
        {user.disabled && <span className={`${chip} bg-gray-200 text-gray-700`}>Deactivated</span>}
        {formatDate(user.createdAt) && <span>Added {formatDate(user.createdAt)}</span>}
      </div>
    </li>
  );
}

function OfficeCard({
  group,
  open,
  disabled,
  onToggle,
  onStatus,
  onPlan,
}: {
  group: OfficeGroup;
  open: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  onStatus: AdminAccountsViewProps["onStatus"];
  onPlan: AdminAccountsViewProps["onPlan"];
}) {
  const owner = group.owner!;
  const plan = PLAN_LABELS[owner.plan_tier ?? "complete"] ?? titleCaseStatus(owner.plan_tier ?? "");
  const teamCount = group.team.length;
  const testId = `office-${owner.user_id}`;
  return (
    <CollapsibleSection
      bodyClassName="!p-0"
      className="bg-white"
      onToggle={onToggle}
      open={open}
      testId={testId}
      summary={
        <>
          <span className="min-w-0 text-base font-semibold text-[var(--text-main)] sm:w-64 sm:truncate">{group.officeName}</span>
          <span className="min-w-0 text-sm text-[var(--text-muted)] sm:w-72 sm:truncate">{owner.email}</span>
          <StatusChip status={owner.approval_status} />
          <span className="text-sm text-[var(--text-main)] sm:w-36">{plan}</span>
          <span className="text-sm text-[var(--text-muted)] sm:ml-auto">
            {teamCount} {teamCount === 1 ? "Team User" : "Team Users"}
          </span>
        </>
      }
    >
      <div data-office={owner.user_id}>
        <div className="p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Main Office</div>
              <h3 className="text-lg font-semibold text-[var(--text-main)]">{group.officeName}</h3>
              <div className="mt-0.5 text-sm text-[var(--text-main)]">
                <span className="text-[var(--text-muted)]">Owner: </span>
                {group.ownerName ? <span className="font-semibold">{group.ownerName} · </span> : null}
                <span className="font-semibold">{owner.email}</span>
              </div>
              {group.doctorName && (
                <div className="text-xs text-[var(--text-muted)]">Doctor On File: {group.doctorName}</div>
              )}
            </div>
            <OwnerActions
              account={owner}
              label={group.officeName}
              teamCount={teamCount}
              disabled={disabled}
              onStatus={onStatus}
              onPlan={onPlan}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatusChip status={owner.approval_status} />
            <PaymentChip account={owner} />
          </div>
          {/* Add Member Since / Last Paid / Next Bill / VIP here later: one <Fact> each. */}
          <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
            <Fact label="Signed Up" value={formatDate(owner.created_at)} />
            <Fact label="Approved" value={formatDate(owner.approved_at)} />
            <Fact label="Plan" value={plan} />
          </dl>
        </div>

        <div className="border-t border-[var(--line-soft)] bg-[var(--bg-soft)]/60">
          <div className="px-4 py-2 text-sm font-semibold text-[var(--text-main)]">Team Users ({teamCount})</div>
          {teamCount === 0 ? (
            <p className="px-4 pb-3 text-sm text-[var(--text-muted)]">No team users yet.</p>
          ) : (
            <ul className="mx-4 mb-4 divide-y divide-[var(--line-soft)] overflow-hidden rounded-xl border border-[var(--line-soft)] bg-white">
              {group.team.map((user) => (
                <TeamRow key={user.userId} user={user} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </CollapsibleSection>
  );
}

function UnassignedCard({
  group,
  actionLoading,
  note,
  onStatus,
  onPlan,
}: {
  group: OfficeGroup;
  actionLoading: string | null;
  note: string;
  onStatus: AdminAccountsViewProps["onStatus"];
  onPlan: AdminAccountsViewProps["onPlan"];
}) {
  return (
    <article className="overflow-hidden rounded-2xl border border-dashed border-[var(--line-soft)] bg-white" data-office="unassigned">
      <div className="p-4">
        <h3 className="text-lg font-semibold text-[var(--text-main)]">Unassigned ({group.loose.length})</h3>
        <p className="text-sm text-[var(--text-muted)]">{note}</p>
      </div>
      <ul className="divide-y divide-[var(--line-soft)] border-t border-[var(--line-soft)]">
        {group.loose.map((account) => (
          <li key={account.user_id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
            <div>
              <div className="font-semibold text-[var(--text-main)]">{account.email}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <StatusChip status={account.approval_status} />
                <PaymentChip account={account} />
                <span>Signed Up {formatDate(account.created_at)}</span>
              </div>
            </div>
            <OwnerActions
              account={account}
              label={account.email}
              teamCount={0}
              disabled={actionLoading === account.user_id}
              onStatus={onStatus}
              onPlan={onPlan}
            />
          </li>
        ))}
      </ul>
    </article>
  );
}

function SummaryCard({ value, label, tone }: { value: number | null; label: string; tone?: string }) {
  return (
    <div className="panel-card p-4 text-center">
      <div className={`text-2xl font-bold ${tone ?? "text-[var(--text-main)]"}`}>{value ?? "—"}</div>
      <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">{label}</div>
    </div>
  );
}

export function AdminAccountsView({
  accounts,
  directory,
  directoryError,
  loading,
  error,
  actionLoading,
  onRefresh,
  onStatus,
  onPlan,
}: AdminAccountsViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  /** Offices the admin opened or closed by hand (or with Expand All / Collapse All). Page state only. */
  const [openChoice, setOpenChoice] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => groupAccountsByOffice(accounts, directory), [accounts, directory]);
  const counts = useMemo(() => countOffices(groups), [groups]);

  // Without the office details nothing is grouped, so office counts would read 0. Show a dash instead.
  const known = directory !== null;
  const searching = search.trim().length > 0;
  const visibleOffices = groups.offices.filter(
    (g) => officeMatchesStatus(g, statusFilter) && officeMatchesSearch(g, search),
  );
  const unassigned =
    groups.unassigned && officeMatchesStatus(groups.unassigned, statusFilter) && officeMatchesSearch(groups.unassigned, search)
      ? groups.unassigned
      : null;
  const visibleAdmins = statusFilter === "all" ? groups.siteAdmins.filter((a) => adminMatchesSearch(a, search)) : [];
  // Collapsed by default; a pending office starts open so it gets noticed; a search match opens its office.
  const isOfficeOpen = (group: OfficeGroup) => isOfficeCardOpen(group, openChoice, searching);
  const allOpen = visibleOffices.length > 0 && visibleOffices.every(isOfficeOpen);
  const setAllOpen = (open: boolean) =>
    setOpenChoice((current) => {
      const next = { ...current };
      for (const group of visibleOffices) next[group.key] = open;
      return next;
    });

  const nothingShown = visibleOffices.length === 0 && !unassigned && visibleAdmins.length === 0;

  return (
    <div className="space-y-5">
      <section className="panel-card p-4">
        <h2 className="text-xl font-semibold">Account Management</h2>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Each office is one card: the owner who signed up, with the team users they added underneath.
          Approve, Reject or Suspend applies to the owner login only.
        </p>
      </section>

      <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <SummaryCard value={known ? counts.offices : null} label="Offices" />
        <SummaryCard value={known ? counts.teamUsers : null} label="Team Users" />
        <SummaryCard value={known ? counts.pending : null} label="Pending Offices" tone="text-amber-600" />
        <SummaryCard value={known ? counts.approved : null} label="Approved Offices" tone="text-emerald-600" />
        <SummaryCard value={known ? counts.rejectedOrSuspended : null} label="Rejected / Suspended" tone="text-red-600" />
      </section>

      <section className="panel-card p-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                onClick={() => setStatusFilter(filter.value)}
                className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                  statusFilter === filter.value
                    ? "bg-[var(--brand-primary)] text-white"
                    : "bg-[var(--bg-soft)] text-[var(--text-main)] hover:bg-[var(--bg-soft)]/80"
                }`}
              >
                {filter.label}
                {filter.value === "pending" && counts.pending > 0 ? ` (${counts.pending})` : ""}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Offices Or People…"
              aria-label="Search Offices Or People"
              className="w-72 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 text-sm"
            />
            <Button disabled={visibleOffices.length === 0 || searching} onClick={() => setAllOpen(!allOpen)}>
              {allOpen ? "Collapse All" : "Expand All"}
            </Button>
            <Button disabled={loading} onClick={onRefresh}>
              {loading ? "Loading..." : "Refresh"}
            </Button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
        )}
        {directoryError && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Could not load office details ({directoryError}). Logins are shown under Unassigned until it loads. Tap Refresh to try again.
          </div>
        )}

        {loading && (accounts.length === 0 || !directory) ? (
          <p className="py-8 text-center text-sm text-[var(--text-muted)]">Loading accounts...</p>
        ) : nothingShown ? (
          <p className="py-8 text-center text-sm text-[var(--text-muted)]">
            {searching ? "No offices match this search." : "No accounts match this filter."}
          </p>
        ) : (
          <div className="space-y-4">
            {visibleAdmins.map((admin) => (
              <article
                key={admin.user_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-purple-200 bg-purple-50/60 px-4 py-3"
                data-site-admin={admin.user_id}
              >
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-purple-700">Site Admin</div>
                  <div className="font-semibold text-[var(--text-main)]">{admin.email}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span className={`${chip} bg-purple-100 text-purple-700`}>Site Admin</span>
                  <StatusChip status={admin.approval_status} />
                  <span>Signed Up {formatDate(admin.created_at)}</span>
                </div>
              </article>
            ))}

            {visibleOffices.map((group) => (
              <OfficeCard
                key={group.key}
                group={group}
                open={isOfficeOpen(group)}
                onToggle={(next) => setOpenChoice((current) => ({ ...current, [group.key]: next }))}
                disabled={actionLoading === group.owner!.user_id}
                onStatus={onStatus}
                onPlan={onPlan}
              />
            ))}

            {unassigned && (
              <UnassignedCard
                group={unassigned}
                actionLoading={actionLoading}
                note={
                  directory
                    ? "These logins could not be matched to an office."
                    : "Office details are not loaded, so these logins are not grouped yet."
                }
                onStatus={onStatus}
                onPlan={onPlan}
              />
            )}
          </div>
        )}
      </section>
    </div>
  );
}
