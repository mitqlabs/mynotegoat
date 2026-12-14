import { notFound } from "next/navigation";
import { mcpConnectorEnabled, mcpWritesEnabled } from "@/lib/mcp/config";
import { ConnectorConsent } from "./consent-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Connect G.O.A.T.+ | My Note Goat",
  robots: { index: false, follow: false },
};

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Consent screen for the G.O.A.T. Connector (Supabase OAuth 2.1 "authorization path").
 * 404 while MCP_CONNECTOR_ENABLED is off.
 */
export default async function ConnectorConsentPage({ searchParams }: PageProps) {
  if (!mcpConnectorEnabled()) notFound();
  const params = await searchParams;
  const raw = Array.isArray(params.authorization_id) ? params.authorization_id[0] : params.authorization_id;
  const authorizationId = typeof raw === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(raw) ? raw : "";
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-app)] p-6">
      <ConnectorConsent authorizationId={authorizationId} writes={mcpWritesEnabled()} />
    </div>
  );
}
