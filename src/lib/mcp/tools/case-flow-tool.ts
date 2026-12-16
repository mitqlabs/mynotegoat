/**
 * goat_case_flow: the Patient List → Case List → Case Flow screen, office-wide,
 * in ONE read-only call, filtered by category and/or Follow Up value.
 *
 * The rows come from the SAME shared code the screen uses (caseFlowItems →
 * buildFollowUpItems with caseFlowOptions, the office's Case Flow settings,
 * overrides, cleared rows, the schedule and the Initial Exam rule), so the
 * tool returns exactly the rows the screen shows. Only Age is recomputed from
 * the office's local date, because the server clock may be in another zone.
 *
 * goat_mri_due is a thin alias: goat_case_flow with category MRI / CT.
 */
import { z } from "zod";
import { normalizeDashboardWorkspaceSettings } from "@/lib/dashboard-workspace-settings";
import { extractLeadingDatePart, formatUsDateDisplay, type FollowUpCategory, type FollowUpItem } from "@/lib/follow-up-queue";
import { CANT_VERIFY } from "@/lib/mcp/session";
import type { McpCaller } from "@/lib/mcp/session";
import { KEYS } from "@/lib/mcp/records";
import { locationArg, patientSummary } from "@/lib/mcp/tools/read-tools";
import { caseFlowItems, loadCaseWorld } from "@/lib/mcp/tools/case-context";
import { attorneyWords, displayName, inScope, isoDateInZone, resolveLocation, type ToolDef } from "@/lib/mcp/tools/shared";

export const CASE_FLOW_CATEGORIES = ["Initial Visit", "Lien / LOP", "X-Ray", "MRI / CT", "Specialist"] as const;

const CATEGORY_ALIASES: Record<string, FollowUpCategory> = {
  "initial visit": "Initial Visit",
  "initial": "Initial Visit",
  "lien": "Lien / LOP",
  "lop": "Lien / LOP",
  "lien / lop": "Lien / LOP",
  "lien/lop": "Lien / LOP",
  "x-ray": "X-Ray",
  "xray": "X-Ray",
  "x ray": "X-Ray",
  "mri": "MRI / CT",
  "mri-ct": "MRI / CT",
  "mri / ct": "MRI / CT",
  "mri/ct": "MRI / CT",
  "mri ct": "MRI / CT",
  "ct": "MRI / CT",
  "specialist": "Specialist",
  "specialists": "Specialist",
};

export function caseFlowCategoryOf(raw: string | undefined): FollowUpCategory | null | undefined {
  const v = (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!v || v === "all") return undefined;
  return CATEGORY_ALIASES[v] ?? null;
}

/** Whole days from the Anchor Date to the office's local today (same math as the screen's Age). */
export function ageOnOfficeDay(anchorDate: string, todayIso: string): number | null {
  const us = extractLeadingDatePart(anchorDate);
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso);
  if (!m || !t) return null;
  const a = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  const b = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((b - a) / 86400000);
}

/** Same words as the Case Flow "Age" column. */
export function ageLabel(days: number | null, staleDaysThreshold: number): string {
  if (days === null) return "No date";
  if (days < 0) return `In ${Math.abs(days)}d`;
  return days >= staleDaysThreshold ? `Stale ${days}d` : `${days}d`;
}

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

const caseFlowInput = z.object({
  category: z
    .union([z.string().max(40), z.array(z.string().max(40)).max(5)])
    .optional()
    .describe("One category or a list: X-Ray, MRI-CT, Specialist, Lien, Initial Visit. Leave out for every category."),
  follow_up: z
    .union([z.string().max(60), z.array(z.string().max(60)).max(10)])
    .optional()
    .describe("Only rows whose Follow Up value matches, e.g. Needs Referral, Appt Not Scheduled, Report Not Received, Waiting for Report, Schedule Initial Visit, Initial Exam Pending, Not sent yet."),
  min_age_days: z.number().int().min(0).max(3650).optional().describe("Only rows whose Age is at least this many days."),
  location: locationArg,
  limit: z.number().int().min(1).max(2000).optional().describe("Most rows to return (default 500)."),
});

const asList = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

async function runCaseFlow(caller: McpCaller, args: z.infer<typeof caseFlowInput>, now: Date) {
  const wanted: FollowUpCategory[] = [];
  for (const c of asList(args.category)) {
    const cat = caseFlowCategoryOf(c);
    if (cat === null) return { ok: false as const, reason: "input" as const, refusal: `There is no Case Flow category called "${c}". The categories are: X-Ray, MRI-CT, Specialist, Lien, Initial Visit.` };
    if (cat) wanted.push(cat);
  }
  if (caller.access.sectionHidden("reExam")) return { ok: false as const, reason: "area" as const, refusal: "The Case Flow & To-Do panel is hidden for your NoteGoat role, so G.O.A.T. can't show Case Flow for you." };
  const loc = resolveLocation(caller, args.location);
  if (!loc.ok) return { ok: false as const, refusal: loc.refusal };

  const started = Date.now();
  const world = await loadCaseWorld(caller, { appointments: true });
  if (!world) return { ok: false as const, refusal: CANT_VERIFY };
  const today = isoDateInZone(now, caller.timezone);

  // The Case Flow screen lists PI cases only (cash / Non-PI cases are left out).
  const scoped = world.patients.filter((p) => !p.is_cash_patient && inScope(caller, loc.scope, p.location_id));
  const items: FollowUpItem[] = caseFlowItems(caller, world, scoped);
  const byId = new Map(world.patients.map((p) => [p.id, p]));
  const stale = normalizeDashboardWorkspaceSettings(world.kv.get(KEYS.dashboard)).patientFollowUp.staleDaysThreshold;

  const followUps = asList(args.follow_up).map(norm).filter(Boolean);
  const rows = items
    .filter((i) => !wanted.length || wanted.includes(i.category))
    .filter((i) => !followUps.length || followUps.some((f) => norm(i.stage) === f))
    .map((i) => {
      const age = i.anchorDate ? ageOnOfficeDay(i.anchorDate, today) : null;
      const p = byId.get(i.patientId);
      return {
        patient_id: i.patientId,
        patient: displayName(i.patientName),
        stored_name: i.patientName,
        case_number: i.caseNumber || "",
        attorney: attorneyWords(i.attorney).attorney,
        category: i.category,
        follow_up: i.stage,
        anchor_date: i.anchorDate ? formatUsDateDisplay(i.anchorDate) : "",
        age_days: age,
        age: ageLabel(age, stale),
        case_status: i.caseStatus || "Active",
        note: i.note || "",
        location: p ? patientSummary(caller, p).location : "",
      };
    })
    .filter((r) => args.min_age_days === undefined || (r.age_days !== null && r.age_days >= args.min_age_days))
    .sort((a, b) => (b.age_days ?? -Infinity) - (a.age_days ?? -Infinity) || a.patient.localeCompare(b.patient));

  const counts: Record<string, number> = {};
  for (const c of CASE_FLOW_CATEGORIES) counts[c] = items.filter((i) => i.category === c).length;
  const limit = args.limit ?? 500;
  return {
    ok: true as const,
    data: {
      today: formatUsDateDisplay(today),
      location_scope: loc.scope.words,
      category: wanted.length ? wanted : "all",
      follow_up: followUps.length ? asList(args.follow_up) : "all",
      count: rows.length,
      returned: Math.min(rows.length, limit),
      counts_by_category: counts,
      schedule_known: world.appts !== null,
      rows: rows.slice(0, limit),
      took_ms: Date.now() - started,
    },
  };
}

export const caseFlowTool: ToolDef<typeof caseFlowInput> = {
  name: "goat_case_flow",
  title: "Case Flow",
  description:
    "The office's Patient List → Case List → Case Flow screen in one read-only call: every open follow-up row, with patient, patient_id, case number, attorney, category (Initial Visit, Lien / LOP, X-Ray, MRI / CT, Specialist), the Follow Up value (Needs Referral, Appt Not Scheduled, Report Not Received, Waiting for Report, Schedule Initial Visit, Initial Exam Pending, lien stage), Anchor Date, Age, case status and note. Filter with category (one or a list) and follow_up (one or a list), plus min_age_days. Sorted by Age, oldest first. Same rules and rows as the screen.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: caseFlowInput,
  run: runCaseFlow,
};

const mriDueInput = z.object({
  follow_up: caseFlowInput.shape.follow_up,
  min_age_days: caseFlowInput.shape.min_age_days,
  location: locationArg,
  limit: caseFlowInput.shape.limit,
});

export const mriDueTool: ToolDef<typeof mriDueInput> = {
  name: "goat_mri_due",
  title: "MRI / CT Case Flow",
  description:
    "The MRI / CT rows of the Case List → Case Flow screen for the whole office, in one read-only call (same as goat_case_flow with category MRI-CT). Shows who still needs an MRI referral, an MRI appointment, or an MRI report. Optional follow_up filter (Needs Referral, Appt Not Scheduled, Report Not Received) and min_age_days.",
  kind: "read",
  area: "patients",
  heavy: true,
  input: mriDueInput,
  async run(caller, args, now) {
    const r = await runCaseFlow(caller, { ...args, category: "MRI / CT" }, now);
    if (r.ok) (r.data as Record<string, unknown>).alias_of = "goat_case_flow";
    return r;
  },
};

