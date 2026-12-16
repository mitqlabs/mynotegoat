/**
 * Shared bits for G.O.A.T. Connector tools: the tool shape, dates in the
 * office timezone, location scope, patient names, and refusals.
 *
 * Tool kinds: "read" tools only look. "prepare" tools build a preview and save
 * nothing. "confirm" tools save exactly one previewed item after the person
 * says yes (Phase 2: Add New Patient, Book Appointment). The registry refuses
 * non-read tools unless the writes switch is on (see src/lib/mcp/server.ts).
 */
import type { z } from "zod";
import type { PortalFeature } from "@/lib/plan-access";
import { NO_OFFICE_FILTER, NO_OFFICE_LABEL, matchesOfficeFilter } from "@/lib/location-filter";
import { locationLabel, type OfficeLocation } from "@/lib/office-settings";
import { roleLabel } from "@/lib/mcp/access";
import type { McpCaller } from "@/lib/mcp/session";
import type { PatientRowLite } from "@/lib/mcp/reader";

export type ToolKind = "read" | "prepare" | "confirm";

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  /** Page the person must be able to open. null = everyone. */
  area: PortalFeature | null;
  input: S;
  /** Briefing / lists / totals: counts as several calls for the rate limit. */
  heavy?: boolean;
  /** Activity Log wording when it differs from the title (e.g. "Added Patient"). */
  logTitle?: string;
  /**
   * Write tools only: null = this person may use the tool, otherwise why not.
   * A tool with a reason is hidden from that person's tool list AND refused if
   * called anyway (the server never trusts the list).
   */
  gate?: (caller: McpCaller) => { reason: "role" | "demo" | "off"; message: string } | null;
  run: (caller: McpCaller, args: z.infer<S>, now: Date) => Promise<ToolResult>;
}

export type ToolResult =
  | { ok: true; data: Record<string, unknown>; /** Activity Log only: the one patient this was about. */ about?: { id: string; name: string }; /** Confirm tools: the opaque id of the record that was saved (goes in the log details, never a name). */ recordId?: string; /** Confirm tools: this exact preview was already saved, nothing new was written (log says so). */ repeat?: boolean }
  | { ok: false; refusal: string; reason?: "area" | "rate" | "input" | "error" | "other" | "role" | "demo" | "conflict" | "duplicate" | "expired" };

export const AREA_LABEL: Partial<Record<PortalFeature, string>> = {
  patients: "the Patient List",
  appointments: "the Schedule",
  encounters: "Encounters",
  billing: "Billing",
  contacts: "Contacts",
  keyDates: "Key Dates",
  myFiles: "My Files",
};

export function refuseArea(caller: McpCaller, area: PortalFeature): ToolResult {
  return {
    ok: false,
    refusal: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't open ${AREA_LABEL[area] ?? area}, so G.O.A.T. can't answer that for you.`,
    reason: "area",
  };
}

// ---- Dates (office timezone) ----------------------------------------------

/** YYYY-MM-DD for `now` in the office timezone. */
export function isoDateInZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "2026-12-08" → "12/08/2026" (the screens' US dates). */
export function usDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso ?? "";
}

export function weekdayName(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}

/** Accepts YYYY-MM-DD, MM/DD/YYYY, MM/DD/YY, "today", "tomorrow", "yesterday". */
export function parseDateInput(raw: string | undefined, today: string): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v || v === "today") return today;
  if (v === "tomorrow") return addDaysIso(today, 1);
  if (v === "yesterday") return addDaysIso(today, -1);
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return v;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

/** "14:30" → "2:30 PM". */
export function time12(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m) return hhmm ?? "";
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

// ---- Patients --------------------------------------------------------------

/** "Garcia, Maria Elena" → "Maria Elena Garcia". */
export function displayName(fullName: string): string {
  const [last = "", first = ""] = (fullName ?? "").split(",").map((s) => s.trim());
  return first ? `${first} ${last}`.trim() : last;
}

export function attorneyWords(attorney: string): { attorney: string; hasAttorney: boolean } {
  const a = (attorney ?? "").trim();
  if (!a) return { attorney: "", hasAttorney: false };
  if (a.toLowerCase() === "self") return { attorney: "no attorney", hasAttorney: false };
  return { attorney: a, hasAttorney: true };
}

// ---- Locations -------------------------------------------------------------

export interface LocationScope {
  /** "" = all, NO_OFFICE_FILTER, or a location id. */
  id: string;
  /** "all 3 locations", "Glendale only", "No office set", "the office". */
  words: string;
}

export function officeLocations(caller: McpCaller): OfficeLocation[] {
  return caller.office.multiLocation ? caller.office.locations : [];
}

export function locationName(caller: McpCaller, id: string | null | undefined): string {
  const locs = officeLocations(caller);
  if (!locs.length) return "";
  const loc = locs.find((l) => l.id === (id ?? "").trim());
  return loc ? locationLabel(loc) : NO_OFFICE_LABEL;
}

/** `all` (default), a location id, a nickname, or `no-office`. */
export function resolveLocation(caller: McpCaller, raw: string | undefined): { ok: true; scope: LocationScope } | { ok: false; refusal: string } {
  const locs = officeLocations(caller);
  const v = (raw ?? "").trim().toLowerCase();
  if (!locs.length) return { ok: true, scope: { id: "", words: "the office" } };
  if (!v || v === "all" || v === "all locations") {
    return { ok: true, scope: { id: "", words: locs.length === 1 ? "the office" : `all ${locs.length} locations` } };
  }
  if (v === "no-office" || v === "no office" || v === "no office set") return { ok: true, scope: { id: NO_OFFICE_FILTER, words: NO_OFFICE_LABEL } };
  const hit = locs.find((l) => l.id.toLowerCase() === v || l.nickname.trim().toLowerCase() === v || l.name.trim().toLowerCase() === v)
    ?? locs.find((l) => l.nickname.trim().toLowerCase().includes(v) || l.name.trim().toLowerCase().includes(v));
  if (!hit) {
    return { ok: false, refusal: `There is no location called "${raw}". The locations are: ${locs.map((l) => locationLabel(l)).join(", ")}.` };
  }
  return { ok: true, scope: { id: hit.id, words: `${locationLabel(hit)} only` } };
}

/** Same rule as the Patient List and the Schedule: a visit belongs to its patient's location. */
export function inScope(caller: McpCaller, scope: LocationScope, locationId: string | null | undefined): boolean {
  return matchesOfficeFilter(locationId, scope.id, officeLocations(caller).map((l) => l.id));
}

export function patientById(patients: PatientRowLite[]): Map<string, PatientRowLite> {
  return new Map(patients.map((p) => [p.id, p]));
}
