"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminAccountsView } from "@/components/admin-accounts-view";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import type { ApprovalStatus } from "@/lib/auth-access";
import type { AccountRow, OfficeDirectory } from "@/lib/admin-offices";

type LoadResult =
  | { error: string }
  | { accounts: AccountRow[]; directory: OfficeDirectory | null; directoryError: string };

export default function AdminAccountsPage() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [directory, setDirectory] = useState<OfficeDirectory | null>(null);
  const [directoryError, setDirectoryError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // Reads everything first, then sets state once, so the first load needs no "start" state change.
  const fetchAll = useCallback(async (): Promise<LoadResult | null> => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return null;

    const { data, error: fetchError } = await supabase
      .from("account_profiles")
      .select("user_id, email, approval_status, plan_tier, is_admin, created_at, approved_at, stripe_customer_id, stripe_subscription_status")
      .order("created_at", { ascending: false });

    if (fetchError) return { error: fetchError.message };

    const result: LoadResult = { accounts: (data ?? []) as AccountRow[], directory: null, directoryError: "" };

    // Who belongs to which office. Read-only, admins only. If it fails the page still works:
    // logins show under Unassigned instead of being hidden or wrongly split into offices.
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const response = await fetch("/api/admin/office-directory", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
      });
      const body = (await response.json().catch(() => ({}))) as Partial<OfficeDirectory> & { error?: string };
      if (!response.ok || !Array.isArray(body.members)) {
        result.directoryError = body.error || `HTTP ${response.status}`;
      } else {
        result.directory = { members: body.members, names: body.names ?? {}, offices: body.offices ?? {} };
      }
    } catch (e) {
      result.directoryError = e instanceof Error ? e.message : "Network error";
    }
    return result;
  }, []);

  const applyLoad = useCallback((result: LoadResult | null) => {
    setLoading(false);
    if (!result) return;
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setAccounts(result.accounts);
    setDirectory(result.directory);
    setDirectoryError(result.directoryError);
  }, []);

  const refresh = () => {
    setLoading(true);
    setError("");
    setDirectoryError("");
    void fetchAll().then(applyLoad);
  };

  useEffect(() => {
    let live = true;
    void fetchAll().then((result) => {
      if (live) applyLoad(result);
    });
    return () => {
      live = false;
    };
  }, [fetchAll, applyLoad]);

  // Both actions change ONE login (the owner). They never touch that office's team users.
  const updateAccountStatus = async (userId: string, status: ApprovalStatus) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    setActionLoading(userId);

    const updatePayload: Record<string, unknown> = { approval_status: status };
    if (status === "approved") {
      updatePayload.approved_at = new Date().toISOString();
    }

    const { error: updateError } = await supabase
      .from("account_profiles")
      .update(updatePayload)
      .eq("user_id", userId);

    setActionLoading(null);

    if (updateError) {
      setError(updateError.message);
      return;
    }

    setAccounts((current) =>
      current.map((account) =>
        account.user_id === userId
          ? {
              ...account,
              approval_status: status,
              approved_at: status === "approved" ? new Date().toISOString() : account.approved_at,
            }
          : account,
      ),
    );
  };

  const updatePlanTier = async (userId: string, tier: string) => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;

    setActionLoading(userId);

    const { error: updateError } = await supabase
      .from("account_profiles")
      .update({ plan_tier: tier })
      .eq("user_id", userId);

    setActionLoading(null);

    if (updateError) {
      setError(updateError.message);
      return;
    }

    setAccounts((current) =>
      current.map((account) => (account.user_id === userId ? { ...account, plan_tier: tier } : account)),
    );
  };

  return (
    <AdminAccountsView
      accounts={accounts}
      directory={directory}
      directoryError={directoryError}
      loading={loading}
      error={error}
      actionLoading={actionLoading}
      onRefresh={refresh}
      onStatus={(userId, status) => void updateAccountStatus(userId, status)}
      onPlan={(userId, tier) => void updatePlanTier(userId, tier)}
    />
  );
}
