/**
 * G.O.A.T. Connector (remote MCP server), Streamable HTTP, stateless.
 * OFF by default: unless MCP_CONNECTOR_ENABLED is on, every method is 404.
 * Read tools always; the Phase 2 confirmed-write tools only when MCP_CONNECTOR_WRITES_ENABLED is on, and the
 * MRI referral save only when MCP_CONNECTOR_REFERRAL_WRITES_ENABLED is on. See docs/mcp-connector-spec.md.
 */
import { createMcpHandler } from "mcp-handler";
import {
  mcpConfirmSecret,
  mcpConnectorEnabled,
  mcpDemoOnly,
  mcpReferralWritesEnabled,
  mcpSupabaseConfig,
  mcpWritesEnabled,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from "@/lib/mcp/config";
import { supabaseBackend } from "@/lib/mcp/reader";
import { bearerToken, resolveSession } from "@/lib/mcp/session";
import { mcpInstructions, registerGoatServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The MRI referral prints a PDF with headless Chromium (a cold start takes a few seconds).
export const maxDuration = 60;
/** Run next to the database (Supabase is in us-west-1, Oregon). Without this the function runs in iad1, across the country. */
export const preferredRegion = "pdx1";

function notFound() {
  return new Response("Not Found", { status: 404 });
}

/** RFC 9728 challenge so the AI app knows where to sign in. */
function resourceMetadataUrl(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? url.host;
  const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}/.well-known/oauth-protected-resource/api/mcp`;
}

function refuse(req: Request, status: 401 | 403, message: string, hadToken: boolean) {
  const challenge = !hadToken
    ? `Bearer resource_metadata="${resourceMetadataUrl(req)}"`
    : status === 401
      ? `Bearer error="invalid_token", error_description="${message.replace(/"/g, "'")}", resource_metadata="${resourceMetadataUrl(req)}"`
      : `Bearer error="insufficient_scope", error_description="${message.replace(/"/g, "'")}", resource_metadata="${resourceMetadataUrl(req)}"`;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
    { status, headers: { "WWW-Authenticate": challenge, "Cache-Control": "no-store" } },
  );
}

async function handle(req: Request): Promise<Response> {
  if (!mcpConnectorEnabled()) return notFound();
  const cfg = mcpSupabaseConfig();
  if (!cfg) return notFound();
  const token = bearerToken(req.headers.get("authorization"));
  const writesEnabled = mcpWritesEnabled();
  const referralWrites = mcpReferralWritesEnabled();
  const session = await resolveSession(token, supabaseBackend(cfg), {
    demoOnly: mcpDemoOnly(),
    confirmSecret: writesEnabled || referralWrites ? mcpConfirmSecret() : "",
    referralWrites,
  });
  if (!session.ok) {
    if (session.status === 404) return notFound();
    return refuse(req, session.status, session.message, Boolean(token));
  }
  const handler = createMcpHandler(
    (server) => registerGoatServer(server, session.caller, { writesEnabled, referralWrites }),
    { serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, instructions: mcpInstructions(writesEnabled, referralWrites) },
  );
  const res = await handler(req);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export { handle as GET, handle as POST, handle as DELETE };
