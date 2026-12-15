"use client";

/**
 * Local screenshot page for Settings → G.O.A.T. → G.O.A.T. Connector.
 * Demo words only, no data calls, nothing saved. Not linked from the app.
 * ?view=owner (default) | member | empty, plus &saves=1 to show G.O.A.T.+ Can Save Changes.
 */
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { McpConnectorSettingsView } from "@/components/mcp-connector-settings";
import { BRAND_STORAGE_KEY, TONE_STORAGE_KEY } from "@/lib/brand";
import type { OfficeConnectorSwitch } from "@/lib/mcp/config";

const DEMO_APPS = [
  { clientId: "00000000-0000-4000-8000-000000000001", name: "Claude", website: "", connectedOn: "2026-12-08T18:00:00Z" },
  { clientId: "00000000-0000-4000-8000-000000000002", name: "Demo AI App", website: "", connectedOn: "2026-12-01T17:00:00Z" },
];

function Preview() {
  const params = useSearchParams();
  const view = params.get("view") ?? "owner";
  const [office, setOffice] = useState<OfficeConnectorSwitch>({ enabled: view !== "empty", timezone: "America/Los_Angeles", soapText: false, allowWrites: false });
  const [apps, setApps] = useState(view === "empty" ? [] : DEMO_APPS);
  useEffect(() => {
    window.localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({ theme: "blue" }));
    window.localStorage.setItem(TONE_STORAGE_KEY, "dark");
    const root = document.documentElement;
    root.setAttribute("data-brand", "blue");
    root.setAttribute("data-tone", "dark");
    root.setAttribute("data-theme-lock", "1");
  }, []);
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] px-4 py-6 text-[var(--text-main)]">
      <style>{`nextjs-portal{display:none !important}`}</style>
      <div className="mx-auto grid w-full max-w-3xl gap-5">
        <McpConnectorSettingsView
          address="https://demo.example/api/mcp"
          apps={{ state: "ready", apps }}
          copied={false}
          office={office}
          onCopy={() => {}}
          onDisconnect={(app) => setApps((list) => list.filter((a) => a.clientId !== app.clientId))}
          onSave={(patch) => setOffice((o) => ({ ...o, ...patch }))}
          owner={view !== "member"}
          saveError=""
          saves={params.get("saves") === "1"}
          saving={false}
        />
      </div>
    </div>
  );
}

export default function GoatConnectorPreviewPage() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
