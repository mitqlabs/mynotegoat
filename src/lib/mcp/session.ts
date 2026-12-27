/**
 * G.O.A.T. Connector: turn a Bearer token into a checked caller.
 *
 * The token is a Supabase Auth access token for one NoteGoat login. Once the
 * Supabase OAuth 2.1 server is switched on (needs Mike's OK; not done), Claude
 * gets that token through the normal NoteGoat sign-in and consent screen.
 *
 * Refusals are plain sentences the AI can repeat. Every lookup error fails
 * CLOSED ("I can't verify your access"), never "owner".
 */
import { isDemoPrincipal, DEMO_OFFICE_ID } from "@/lib/demo-office";
import { STORAGE_KEY_MODULE_VISIBILITY } from "@/lib/module-visibility";
import { normalizeOfficeSettings, type OfficeSettings } from "@/lib/office-settings";
import { buildAccess, type McpAccess } from "@/lib/mcp/access";
import { DEFAULT_OFFICE_TIMEZONE, MCP_CONNECTOR_KEY, normalizeConnectorSwitch } from "@/lib/mcp/config";
import type { McpAuditSink, McpBackend, McpReader } from "@/lib/mcp/reader";
import type { McpWriter } from "@/lib/mcp/writer";
import { NO_REFERRAL_WRITER, type McpReferralWriter } from "@/lib/mcp/referral-writer";
import { NO_FILE_WRITER, type McpFileWriter } from "@/lib/mcp/file-writer";
import { NO_ENCOUNTER_WRITER, type McpEncounterWriter } from "@/lib/mcp/encounter-writer";
import { NO_APPOINTMENT_STATUS_WRITER, type McpAppointmentStatusWriter } from "@/lib/mcp/appointment-status-writer";

import type { TitsRuleUsageStore } from "@/lib/mcp/tits-rule-usage";
import type { McpTempStore } from "@/lib/mcp/temp-store";

export const OFFICE_SETTINGS_KEY = "casemate.office-settings.v1";
export const ADMIN_ACCESS_KEY = "casemate.admin-access.v1";
export const ROLE_SETTINGS_KEY = "casemate.role-settings.v1";
export const PATIENT_PAGE_PREFS_KEY = "casemate.patient-page-prefs.v1";
export const CASE_STATUSES_KEY = "casemate.case-statuses.v1";

export interface McpCaller {
  userId: string;
  email: string;
  /** Display name (team label, or the login email). */
  label: string;
  ownerId: string;
  workspaceId: string;
  demo: boolean;
  access: McpAccess;
  /** Office settings with the delete password removed. */
  office: Omit<OfficeSettings, "deletePassword" | "logoDataUrl">;
  timezone: string;
  mainLocationId: string;
  /** Case statuses that count as closed (from Settings → Case Statuses). */
  closedStatuses: string[];
  reader: McpReader;
  audit: McpAuditSink;
  /** Phase 2: insert-only writes (new patient, new appointment). */
  writer: McpWriter;
  /** MCP_CONNECTOR_DEMO_ONLY was on for this request: write tools also refuse any non-Demo office. */
  demoOnly: boolean;
  /** Signs the confirm tokens. "" = write tools can't confirm. */
  confirmSecret: string;
  /** MCP_CONNECTOR_REFERRAL_WRITES_ENABLED was on for this request. */
  referralWrites: boolean;
  /** The office owner's "G.O.A.T.+ Write" switch (off by default). */
  officeWrites: boolean;
  /** Referral saves: update one case's referral list (compare-and-swap on updated_at). */
  referrals: McpReferralWriter;
  /** Referral PDF: upload one new PDF, list it in Patient Files, the saved Referral signature (compare-and-swap). */
  files: McpFileWriter;
  /** Report-writing fast path: read/save unsigned encounter_notes rows (compare-and-swap on updated_at). */
  encounters: McpEncounterWriter;
  /** Bulk check-in: ONE still-Scheduled appointment -> "Check In" (compare-and-swap on status). */
  appointmentStatus: McpAppointmentStatusWriter;
  /** T.I.T.S. rule usage counter (rule IDs and timestamps only). */
  ruleUsage?: TitsRuleUsageStore;
  /** Short-lived confirm previews and preview PDFs, shared across server instances. */
  tempStore?: McpTempStore;
  /** OAuth client that got the token (e.g. Claude), when Supabase says so. */
  clientId: string;
}

export type SessionResult =
  | { ok: true; caller: McpCaller }
  /** status 401 = sign in again; 403 = signed in but not allowed; 404 = connector off for this office. */
  | { ok: false; status: 401 | 403 | 404; message: string };

export const CANT_VERIFY = "I can't verify your access right now, so I won't read anything. Please try again in a minute.";

export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

function closedStatusNames(value: unknown): string[] {
  const list = value && typeof value === "object" ? (value as { statuses?: unknown }).statuses : null;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s): s is { name: string; isCaseClosed?: boolean } => Boolean(s) && typeof (s as { name?: unknown }).name === "string")
    .filter((s) => s.isCaseClosed === true)
    .map((s) => s.name);
}

/** The client_id claim Supabase's OAuth server puts in the token ("" for a normal sign-in). Display only; never trusted for access. */
export function tokenClientId(token: string): string {
  try {
    const part = token.split(".")[1];
    if (!part) return "";
    const claims = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { client_id?: unknown };
    return typeof claims.client_id === "string" ? claims.client_id.slice(0, 100) : "";
  } catch {
    return "";
  }
}

export async function resolveSession(
  token: string | null,
  backend: McpBackend,
  opts: { demoOnly: boolean; confirmSecret?: string; referralWrites?: boolean },
): Promise<SessionResult> {
  if (!token) return { ok: false, status: 401, message: "Please connect NoteGoat and sign in first." };
  let user;
  try {
    user = await backend.getUser(token);
  } catch {
    return { ok: false, status: 401, message: CANT_VERIFY };
  }
  if (!user?.id) return { ok: false, status: 401, message: "Your NoteGoat sign-in has expired. Please reconnect NoteGoat." };

  const reader = backend.readerFor(token);
  const demo = isDemoPrincipal(user);
  let ownerId = user.id;
  let label = user.email || "Owner";
  let member: { permissions: unknown } | null = null;
  let mainLocationId = "";

  if (!demo) {
    if (opts.demoOnly) {
      return { ok: false, status: 403, message: "G.O.A.T.+ is only switched on for the Demo Office right now." };
    }
    if (!user.email_confirmed_at) return { ok: false, status: 403, message: "Please confirm your email address in NoteGoat first." };
    // Both lookups only need the user id, so they run side by side.
    const [profile, memberRow] = await Promise.all([reader.profile(user.id), reader.memberRow(user.id)]);
    if (!profile.ok) return { ok: false, status: 403, message: CANT_VERIFY };
    const approved = profile.data?.is_admin === true || profile.data?.approval_status === "approved";
    if (!memberRow.ok) return { ok: false, status: 403, message: CANT_VERIFY };
    if (memberRow.data) {
      const perms = (memberRow.data.permissions ?? {}) as Record<string, unknown>;
      if (perms.disabled === true) return { ok: false, status: 403, message: "This NoteGoat login has been turned off by the office owner." };
      ownerId = String(memberRow.data.workspace_owner_id);
      label = String(memberRow.data.label || user.email || "Team Member");
      member = { permissions: memberRow.data.permissions };
      mainLocationId = typeof perms.mainLocationId === "string" ? perms.mainLocationId : "";
    } else if (!approved) {
      // Owners need an approved account. Members ride on their owner's approval.
      return { ok: false, status: 403, message: "This NoteGoat account isn't approved yet." };
    }
  } else {
    label = "Demo Office";
  }

  const workspaceId = `${ownerId}:${demo ? DEMO_OFFICE_ID : "main-office"}`;
  const kv = await reader.kv(workspaceId, [
    MCP_CONNECTOR_KEY,
    OFFICE_SETTINGS_KEY,
    STORAGE_KEY_MODULE_VISIBILITY,
    ADMIN_ACCESS_KEY,
    ROLE_SETTINGS_KEY,
    PATIENT_PAGE_PREFS_KEY,
    CASE_STATUSES_KEY,
  ]);
  if (!kv.ok) return { ok: false, status: 403, message: CANT_VERIFY };

  // The Demo Office counts as switched on (fake patients, Mike's pick for testing).
  // A real office needs its owner's switch, which no screen can set yet.
  // The Demo Office starts switched on (fake patients) until its owner saves the
  // switch in Settings → G.O.A.T. → G.O.A.T. Connector; a saved row always wins.
  const savedSwitch = kv.data.get(MCP_CONNECTOR_KEY);
  const sw =
    demo && savedSwitch === undefined
      ? { enabled: true, timezone: DEFAULT_OFFICE_TIMEZONE, soapText: false, allowWrites: false }
      : { ...normalizeConnectorSwitch(savedSwitch), soapText: false };
  if (!sw.enabled) return { ok: false, status: 404, message: "G.O.A.T.+ isn't turned on for this office." };

  const access = buildAccess({
    member,
    moduleVisibility: kv.data.get(STORAGE_KEY_MODULE_VISIBILITY),
    adminAccessRow: kv.data.get(ADMIN_ACCESS_KEY),
    roleSettingsRow: kv.data.get(ROLE_SETTINGS_KEY),
    patientPagePrefsRow: kv.data.get(PATIENT_PAGE_PREFS_KEY),
  });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { deletePassword, logoDataUrl, ...office } = normalizeOfficeSettings(kv.data.get(OFFICE_SETTINGS_KEY));

  return {
    ok: true,
    caller: {
      userId: user.id,
      email: user.email || "",
      label,
      ownerId,
      workspaceId,
      demo,
      access,
      office,
      timezone: sw.timezone,
      mainLocationId,
      closedStatuses: closedStatusNames(kv.data.get(CASE_STATUSES_KEY)),
      reader,
      audit: backend.auditFor(token),
      writer: backend.writerFor(token),
      demoOnly: opts.demoOnly,
      confirmSecret: opts.confirmSecret ?? "",
      referralWrites: opts.referralWrites === true,
      officeWrites: sw.allowWrites,
      referrals: backend.referralsFor?.(token) ?? NO_REFERRAL_WRITER,
      files: backend.filesFor?.(token) ?? NO_FILE_WRITER,
      encounters: backend.encountersFor?.(token) ?? NO_ENCOUNTER_WRITER,
      appointmentStatus: backend.appointmentStatusFor?.(token) ?? NO_APPOINTMENT_STATUS_WRITER,
      ruleUsage: backend.ruleUsageFor?.(token),
      tempStore: opts.confirmSecret ? backend.tempStoreFor?.(token) : undefined,
      clientId: tokenClientId(token),
    },
  };
}
