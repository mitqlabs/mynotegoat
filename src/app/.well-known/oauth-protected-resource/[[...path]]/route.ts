/**
 * RFC 9728 Protected Resource Metadata for the G.O.A.T. Connector.
 * Points AI apps at Supabase Auth (NoteGoat's OAuth 2.1 sign-in server).
 * 404 while MCP_CONNECTOR_ENABLED is off. Turning Supabase's OAuth server on
 * is a separate prod setting that needs Mike's OK.
 */
import { mcpAuthServerUrl, mcpConnectorEnabled, mcpDemoOnly, mcpReferralWritesEnabled } from "@/lib/mcp/config";

export const dynamic = "force-dynamic";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "*" };

export function GET(req: Request) {
  const auth = mcpAuthServerUrl();
  if (!mcpConnectorEnabled() || !auth) return new Response("Not Found", { status: 404 });
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? url.host;
  const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return Response.json(
    {
      resource: `${proto}://${host}/api/mcp`,
      authorization_servers: [auth],
      bearer_methods_supported: ["header"],
      resource_name: "NoteGoat G.O.A.T.+",
      // Lets the Settings panel stay hidden for real offices while G.O.A.T.+ is Demo-only.
      goat_demo_only: mcpDemoOnly(),
      // Lets the Settings panel show "G.O.A.T.+ Can Save Changes" only where referral saves exist (referral flag on).
      goat_can_save: mcpReferralWritesEnabled(),
    },
    { headers: { ...CORS, "Cache-Control": "no-store" } },
  );
}

export function OPTIONS() {
  if (!mcpConnectorEnabled()) return new Response("Not Found", { status: 404 });
  return new Response(null, { status: 204, headers: CORS });
}
