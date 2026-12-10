"use client";

/**
 * Local screenshot page for /admin grouped by office. DEMO DATA ONLY: made-up offices and people.
 * It never calls Supabase, so it can't touch any account. Buttons only change this page's own state.
 * Not linked from the app. Works on localhost only.
 * ?state=loaded | failed (office details could not load)
 */

import { Suspense, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { AdminAccountsView } from "@/components/admin-accounts-view";
import type { ApprovalStatus } from "@/lib/auth-access";
import type { AccountRow, OfficeDirectory } from "@/lib/admin-offices";

const profile = (id: string, email: string, over: Partial<AccountRow> = {}): AccountRow => ({
  user_id: id,
  email,
  approval_status: "approved",
  plan_tier: "complete",
  is_admin: false,
  created_at: "2026-04-10T12:00:00Z",
  approved_at: "2026-04-10T12:00:00Z",
  stripe_customer_id: null,
  stripe_subscription_status: null,
  ...over,
});

const DEMO_ACCOUNTS: AccountRow[] = [
  profile("a-new", "new.signup@demo.example", { approval_status: "pending", approved_at: null, created_at: "2026-12-10T09:00:00Z" }),
  profile("a-lee", "front.desk@demo.example", { created_at: "2026-12-10T10:00:00Z" }),
  profile("a-ruiz", "dr.ruiz@demo.example", { created_at: "2026-09-08T10:00:00Z" }),
  profile("a-kim", "dr.kim@demo.example", { created_at: "2026-09-08T10:00:00Z" }),
  profile("a-lopez", "ana.lopez@demo.example", { created_at: "2026-10-05T10:00:00Z" }),
  profile("a-park", "sam.park@demo.example", { created_at: "2026-11-11T10:00:00Z", approval_status: "suspended" }),
  profile("a-owner", "owner@demo-spine.example", { created_at: "2026-04-10T10:00:00Z", stripe_customer_id: "x", stripe_subscription_status: "active" }),
  profile("a-solo", "solo@demo-chiro.example", { created_at: "2026-04-16T10:00:00Z", plan_tier: "tracking", stripe_customer_id: "x", stripe_subscription_status: "past_due" }),
  profile("a-site", "site.admin@demo.example", { is_admin: true, created_at: "2026-03-31T10:00:00Z" }),
  profile("a-stray", "stray.login@demo.example", { created_at: "2026-08-01T10:00:00Z" }),
];

const member = (userId: string, email: string, label: string, perms: Record<string, unknown>, createdAt: string) => ({
  ownerId: "a-owner",
  userId,
  email,
  label,
  role: typeof perms.role === "string" ? perms.role : "",
  roleTier: (perms.roleTier as "admin" | "manager" | "staff" | undefined) ?? ("" as const),
  officeAdmin: perms.officeAdmin === true,
  disabled: perms.disabled === true,
  createdAt,
});

const DEMO_DIRECTORY: OfficeDirectory = {
  members: [
    member("a-ruiz", "dr.ruiz@demo.example", "Dr. Ruiz", { officeAdmin: true }, "2026-09-08T10:00:00Z"),
    member("a-kim", "dr.kim@demo.example", "Dr. Kim", {}, "2026-09-08T10:00:00Z"),
    member("a-lopez", "ana.lopez@demo.example", "Ana Lopez", { roleTier: "admin" }, "2026-10-05T10:00:00Z"),
    member("a-park", "sam.park@demo.example", "Sam Park", { role: "Regional Manager", roleTier: "manager" }, "2026-11-11T10:00:00Z"),
    member("a-lee", "front.desk@demo.example", "Jamie Lee", { role: "Front Desk", roleTier: "staff", disabled: true }, "2026-12-10T10:00:00Z"),
    { ownerId: "a-missing-owner", userId: "a-stray", email: "stray.login@demo.example", label: "", role: "", roleTier: "", officeAdmin: false, disabled: false, createdAt: "2026-08-01T10:00:00Z" },
  ],
  names: {
    "a-owner": { fullName: "Dr. Pat Morgan", practiceName: "Demo Spine & Wellness" },
    "a-new": { fullName: "Taylor Quinn", practiceName: "Quinn Family Chiropractic" },
  },
  offices: {
    "a-owner": { officeName: "Demo Spine & Wellness", doctorName: "Dr. Pat Morgan" },
    "a-solo": { officeName: "Solo Chiropractic", doctorName: "Dr. Alex Solo" },
  },
};

function Preview() {
  const params = useSearchParams();
  const failed = params.get("state") === "failed";
  const [accounts, setAccounts] = useState(DEMO_ACCOUNTS);
  // null on the server and first paint, then true/false once the browser's host is known.
  const isLocal = useSyncExternalStore(
    () => () => undefined,
    () => ["localhost", "127.0.0.1"].includes(window.location.hostname),
    () => null,
  );

  if (isLocal === null) return null;
  if (!isLocal) return <p className="p-6">This page only works on localhost.</p>;

  const patch = (id: string, change: Partial<AccountRow>) =>
    setAccounts((cur) => cur.map((a) => (a.user_id === id ? { ...a, ...change } : a)));

  return (
    <div className="mx-auto max-w-[1200px] p-5">
      <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900">
        Demo Data: made-up offices and people. Nothing here is real or saved.
      </div>
      <AdminAccountsView
        accounts={accounts}
        directory={failed ? null : DEMO_DIRECTORY}
        directoryError={failed ? "HTTP 500" : ""}
        loading={false}
        error=""
        actionLoading={null}
        onRefresh={() => undefined}
        onStatus={(id, status: ApprovalStatus) => patch(id, { approval_status: status })}
        onPlan={(id, tier) => patch(id, { plan_tier: tier })}
      />
    </div>
  );
}

export default function AdminOfficesPreviewPage() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
