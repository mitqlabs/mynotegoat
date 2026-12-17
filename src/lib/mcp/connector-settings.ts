/**
 * G.O.A.T. Connector settings (Settings → G.O.A.T. → G.O.A.T. Connector).
 * Pure helpers shared by the settings screen and tests. The office switch is
 * the existing workspace_kv row `casemate.mcp-connector.v1` (no new table).
 */
import { DEFAULT_OFFICE_TIMEZONE, normalizeConnectorSwitch, type OfficeConnectorSwitch } from "@/lib/mcp/config";

export const CONNECTOR_TIMEZONES: { id: string; label: string }[] = [
  { id: "America/Los_Angeles", label: "Pacific Time" },
  { id: "America/Denver", label: "Mountain Time" },
  { id: "America/Phoenix", label: "Arizona Time" },
  { id: "America/Chicago", label: "Central Time" },
  { id: "America/New_York", label: "Eastern Time" },
  { id: "America/Anchorage", label: "Alaska Time" },
  { id: "Pacific/Honolulu", label: "Hawaii Time" },
];

/** The dropdown's choices, keeping a saved zone that isn't in the short list. */
export function timezoneChoices(current: string): { id: string; label: string }[] {
  if (CONNECTOR_TIMEZONES.some((z) => z.id === current)) return CONNECTOR_TIMEZONES;
  return [...CONNECTOR_TIMEZONES, { id: current, label: current.replace(/_/g, " ") }];
}

/**
 * The next saved value. Only the owner switch and timezone change here; SOAP
 * text sharing stays off (not offered in Phase 1).
 */
export function nextConnectorSwitch(current: unknown, patch: Partial<Pick<OfficeConnectorSwitch, "enabled" | "timezone" | "allowWrites">>): OfficeConnectorSwitch {
  const base = normalizeConnectorSwitch(current);
  const merged = normalizeConnectorSwitch({ ...base, ...patch, soapText: false });
  return { ...merged, soapText: false };
}

/** Only the office owner turns the connector on or off for the office. */
export function canChangeConnector(roleTier: string): boolean {
  return roleTier === "owner";
}

export interface ConnectedApp {
  clientId: string;
  name: string;
  website: string;
  connectedOn: string;
}

/** Supabase Auth OAuth grants → rows for the list (newest first). */
export function connectedAppsFrom(grants: unknown): ConnectedApp[] {
  if (!Array.isArray(grants)) return [];
  const rows: ConnectedApp[] = [];
  for (const g of grants) {
    const row = g && typeof g === "object" ? (g as Record<string, unknown>) : {};
    const client = row.client && typeof row.client === "object" ? (row.client as Record<string, unknown>) : {};
    const clientId = typeof client.id === "string" ? client.id : "";
    if (!clientId) continue;
    const at = typeof row.granted_at === "string" ? row.granted_at : "";
    rows.push({
      clientId,
      name: (typeof client.name === "string" && client.name.trim()) || "AI App",
      website: typeof client.uri === "string" ? client.uri : "",
      connectedOn: at,
    });
  }
  return rows.sort((a, b) => b.connectedOn.localeCompare(a.connectedOn));
}

/** "2026-12-08T18:00:00Z" → "12/08/2026" in the office timezone. */
export function connectedOnLabel(iso: string, timeZone: string = DEFAULT_OFFICE_TIMEZONE): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "2-digit", day: "2-digit", year: "numeric" }).format(d);
}

export const CONNECTOR_PROBE_PATH = "/.well-known/oauth-protected-resource/api/mcp";

/**
 * Whether Settings → G.O.A.T. shows the G.O.A.T.+ panel. Hidden while the
 * connector is off here, and while it is Demo-only unless this is the Demo
 * Office, so real offices see no change. Fails closed: an unknown answer
 * (no flag in the reply) is treated as Demo-only.
 */
export function showConnectorPanel(opts: { available: boolean; demoOnly: boolean; demoOffice: boolean }): boolean {
  if (!opts.available) return false;
  return opts.demoOnly ? opts.demoOffice : true;
}
