"use client";

import { logSignOut } from "@/lib/activity-log";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { resolveAuthAccessState } from "@/lib/auth-access";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { PendingApprovalView } from "@/components/pending-approval-view";

export default function PendingApprovalPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [approvalStatus, setApprovalStatus] = useState("pending");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refreshStatus = async () => {
    setLoading(true);
    setError("");

    const access = await resolveAuthAccessState();

    if (access.state === "signed-out") {
      router.replace("/auth/login");
      return;
    }

    if (access.state === "access-granted") {
      router.replace("/");
      return;
    }

    if (access.state === "email-unverified") {
      router.replace("/auth/login?verify=1");
      return;
    }

    if (access.state === "pending-approval") {
      setEmail(access.email ?? "");
      setApprovalStatus(access.approvalStatus ?? "pending");
      setLoading(false);
      return;
    }

    setError(access.errorMessage || "Could not read your approval status.");
    setLoading(false);
  };

  useEffect(() => {
    void refreshStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signOut = async () => {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      await logSignOut();
      await supabase.auth.signOut({ scope: "local" });
    }
    router.replace("/auth/login");
  };

  return (
    <PendingApprovalView
      email={email}
      approvalStatus={approvalStatus}
      loading={loading}
      error={error}
      onRefresh={() => void refreshStatus()}
      onSignOut={() => void signOut()}
    />
  );
}
