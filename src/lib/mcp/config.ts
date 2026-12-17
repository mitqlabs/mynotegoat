/**
 * G.O.A.T. Connector (MCP) switches. Server-only. Everything defaults OFF.
 *
 *   MCP_CONNECTOR_ENABLED   "1" / "true" turns the /api/mcp route on. Anything
 *                           else (including unset) means every connector URL
 *                           answers 404, so merging this code exposes nothing.
 *   MCP_CONNECTOR_DEMO_ONLY Defaults ON. While on, only the Demo Office login
 *                           (fake patients) can use the connector, even when the
 *                           route is on. Set to "0" only with Mike's OK.
 *
 *   MCP_CONNECTOR_WRITES_ENABLED + MCP_CONFIRM_SECRET
 *                           Both needed to turn on the Phase 2 confirmed-write
 *                           tools. Default OFF (read-only connector).
 *
 *   MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + MCP_CONFIRM_SECRET
 *                           Both needed to offer the referral saves
 *                           (goat_add_referral / goat_confirm_add_referral,
 *                           goat_update_referral_sent_date /
 *                           goat_confirm_update_referral_sent_date).
 *                           Default OFF. Even when on, an office saves nothing
 *                           until its owner turns on "G.O.A.T.+ Can Save
 *                           Changes" (allowWrites, off by default), and only
 *                           roles that can edit cases may use it.
 *
 * A real office also needs its own owner switch (casemate.mcp-connector.v1),
 * which no screen can set yet, so real offices stay refused in this phase.
 */

function flagOn(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

function flagOff(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v === "0" || v === "false" || v === "off" || v === "no";
}

type Env = Record<string, string | undefined>;

/** Direct process.env reads so Next.js can inline the public values at build time. */
function liveEnv(): Env {
  return {
    MCP_CONNECTOR_ENABLED: process.env.MCP_CONNECTOR_ENABLED,
    MCP_CONNECTOR_DEMO_ONLY: process.env.MCP_CONNECTOR_DEMO_ONLY,
    MCP_CONNECTOR_WRITES_ENABLED: process.env.MCP_CONNECTOR_WRITES_ENABLED,
    MCP_CONFIRM_SECRET: process.env.MCP_CONFIRM_SECRET,
    MCP_CONNECTOR_REFERRAL_WRITES_ENABLED: process.env.MCP_CONNECTOR_REFERRAL_WRITES_ENABLED,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };
}

export function mcpConnectorEnabled(env: Env = liveEnv()): boolean {
  return flagOn(env.MCP_CONNECTOR_ENABLED);
}

/** Demo-only unless someone explicitly turns it off. */
export function mcpDemoOnly(env: Env = liveEnv()): boolean {
  return !flagOff(env.MCP_CONNECTOR_DEMO_ONLY);
}

/**
 * Phase 2 write tools (Add New Patient, Book Appointment) are registered only
 * when this is on AND a confirm secret is set. Default OFF: with it off the
 * connector is exactly the read-only Phase 1 connector.
 */
export function mcpWritesEnabled(env: Env = liveEnv()): boolean {
  return flagOn(env.MCP_CONNECTOR_WRITES_ENABLED) && mcpConfirmSecret(env) !== "";
}

/**
 * Referral saves (preview + confirm). Its own switch, separate from the
 * Phase 2 writes, and default OFF. Needs the confirm secret too.
 */
export function mcpReferralWritesEnabled(env: Env = liveEnv()): boolean {
  return flagOn(env.MCP_CONNECTOR_REFERRAL_WRITES_ENABLED) && mcpConfirmSecret(env) !== "";
}

/** Server secret that signs the confirm tokens. "" (writes stay off) unless it's at least 24 characters. */
export function mcpConfirmSecret(env: Env = liveEnv()): string {
  const v = (env.MCP_CONFIRM_SECRET ?? "").trim();
  return v.length >= 24 ? v : "";
}

/** Supabase Auth is the OAuth 2.1 sign-in server: https://<ref>.supabase.co/auth/v1 */
export function mcpAuthServerUrl(env: Env = liveEnv()): string | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  return url ? `${url}/auth/v1` : null;
}

export function mcpSupabaseConfig(env: Env = liveEnv()): { url: string; anonKey: string } | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return url && anonKey ? { url, anonKey } : null;
}

/** Office switch row (owner controls it; read-only here). */
export const MCP_CONNECTOR_KEY = "casemate.mcp-connector.v1";

export interface OfficeConnectorSwitch {
  enabled: boolean;
  /** IANA zone, e.g. "America/Los_Angeles". "Today" and the greeting use it. */
  timezone: string;
  /** Owner's SOAP text switch. Off by default; not used by any Phase 1A tool. */
  soapText: boolean;
  /** Owner's "G.O.A.T.+ Can Save Changes" switch. Off by default; needed for any G.O.A.T.+ save that changes a case (referrals). */
  allowWrites: boolean;
}

export const DEFAULT_OFFICE_TIMEZONE = "America/Los_Angeles";

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function normalizeConnectorSwitch(value: unknown): OfficeConnectorSwitch {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const tz = typeof raw.timezone === "string" && isValidTimeZone(raw.timezone) ? raw.timezone : DEFAULT_OFFICE_TIMEZONE;
  const enabled = raw.enabled === true;
  return { enabled, timezone: tz, soapText: enabled && raw.soapText === true, allowWrites: enabled && raw.allowWrites === true };
}

/** Display name reported to AI apps (Claude) when they connect. */
export const MCP_SERVER_NAME = "NoteGoat G.O.A.T.+";
export const MCP_SERVER_VERSION = "0.1.0";
