/**
 * G.O.A.T.+ Reopen, Edit & Re-Sign Encounters (T.I.T.S. fast path):
 *
 *   goat_edit_signed_encounters          Step 1 of 2 (preview, saves nothing):
 *                                        applies targeted HTML-preserving find &
 *                                        replace and/or full section overrides to
 *                                        one or more signed or unsigned encounters
 *                                        for a single patient, reports exact
 *                                        before/after snippets and any unmatched
 *                                        find strings, and returns a confirm_token.
 *   goat_confirm_edit_signed_encounters  Step 2 of 2 (confirm & apply):
 *                                        applies the exact previewed SOAP changes
 *                                        with CAS on updated_at, never altering
 *                                        charges, diagnoses, macro_runs, or
 *                                        untouched SOAP sections; defaults to
 *                                        re-signing (signed = true, fresh signed_at)
 *                                        and preserving/restoring Check Out on
 *                                        the linked appointment.
 *
 * Uses src/lib/server-html-dom.ts (zero jsdom) so /api/mcp never crashes on Vercel.
 */
import { z } from "zod";
import { findLinkedAppointment } from "@/lib/encounter-link";
import type { EncounterSection } from "@/lib/encounter-notes";
import { toUsDateString } from "@/lib/price-schedules";
import { parseServerHtmlDocument } from "@/lib/server-html-dom";
import type { MacroLibraryConfig } from "@/lib/macro-templates";
import { normalizeMacroLibrary } from "@/lib/macro-templates";
import { loadKv } from "@/lib/mcp/data";
import {
  applyPlanChipAwareReplacements,
  rebuildPlanOverrideWithChips,
} from "@/lib/mcp/plan-macro-chip-edit";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatients } from "@/lib/mcp/data";
import type { EncounterFullRow } from "@/lib/mcp/encounter-writer";
import type { AppointmentRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { statusLabel } from "@/lib/mcp/tools/bulk-check-in-tools";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const KIND = "edit_signed_encounters" as const;
const MACRO_LIBRARY_KEY = "casemate.macro-library.v1";
const MAX_ENCOUNTERS = 50;
const SOAP_SECTIONS: readonly EncounterSection[] = ["subjective", "objective", "assessment", "plan"];

const BLOCK_TAGS = new Set([
  "P", "DIV", "LI", "UL", "OL", "TR", "TD", "TH", "TABLE", "THEAD", "TBODY",
  "H1", "H2", "H3", "H4", "H5", "H6", "BR", "HR", "BLOCKQUOTE", "PRE",
  "SECTION", "ARTICLE", "HEADER", "FOOTER",
]);

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

/** Same write switches as other G.O.A.T.+ saves, plus Encounters + Schedule edit permissions. */
export function editSignedEncounterGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return { reason: "off", message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved." };
  }
  if (caller.access.access("encounters") !== "edit") {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit Encounters in NoteGoat, so G.O.A.T.+ can't edit notes either. Nothing was saved." };
  }
  if (caller.access.access("appointments") !== "edit") {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit the Schedule in NoteGoat, so G.O.A.T.+ can't preserve appointment status either. Nothing was saved." };
  }
  return null;
}

// ---- HTML-preserving text replacement (zero jsdom) --------------------------------

export interface TextReplacementRule {
  section: EncounterSection;
  find: string;
  replace: string;
  case_sensitive?: boolean;
  replace_all?: boolean;
}

export interface HtmlReplacementResult {
  html: string;
  changed: boolean;
  totalMatches: number;
  perRuleMatches: number[];
}

interface TextNodeLike {
  nodeType: number;
  data: string;
}

interface ElementLike {
  nodeType: number;
  tagName: string;
  childNodes: ArrayLike<Node>;
}

/** Collect runs of contiguous text nodes split at block boundaries (<p>, <div>, <br>, etc.). */
function collectTextRuns(root: Node): TextNodeLike[][] {
  const runs: TextNodeLike[][] = [];
  let current: TextNodeLike[] = [];

  function flush() {
    if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }

  function walk(node: Node) {
    if (node.nodeType === 3) {
      current.push(node as unknown as TextNodeLike);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    const isBlock = node.nodeType === 1 && BLOCK_TAGS.has((node as unknown as ElementLike).tagName);
    if (isBlock) flush();
    const children = (node as unknown as ElementLike).childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i]);
    }
    if (isBlock) flush();
  }

  walk(root);
  flush();
  return runs;
}

function normalizeForSearch(text: string, caseSensitive: boolean): string {
  // Normalize NBSP to regular space (1:1 character length preserved) so contentEditable &nbsp; matches normal spaces.
  const norm = text.replace(/\u00a0/g, " ");
  return caseSensitive ? norm : norm.toLowerCase();
}

function applyOneRuleToRun(
  run: TextNodeLike[],
  find: string,
  replace: string,
  caseSensitive: boolean,
  replaceAll: boolean,
): number {
  const needle = normalizeForSearch(find, caseSensitive);
  if (!needle) return 0;

  // Build flat string + per-node offsets.
  const offsets: Array<{ node: TextNodeLike; start: number; end: number }> = [];
  let pos = 0;
  let joined = "";
  for (const node of run) {
    const len = node.data.length;
    offsets.push({ node, start: pos, end: pos + len });
    joined += node.data;
    pos += len;
  }

  const haystack = normalizeForSearch(joined, caseSensitive);
  const ranges: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;
  while (searchFrom <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + needle.length });
    searchFrom = idx + needle.length;
    if (!replaceAll) break;
  }

  if (ranges.length === 0) return 0;

  // Apply replacements from right to left so earlier offsets remain valid.
  for (let r = ranges.length - 1; r >= 0; r--) {
    const { start, end } = ranges[r];
    let inserted = false;
    for (const seg of offsets) {
      if (seg.end <= start || seg.start >= end) continue;
      const localStart = Math.max(0, start - seg.start);
      const localEnd = Math.min(seg.node.data.length, end - seg.start);
      const prefix = seg.node.data.slice(0, localStart);
      const suffix = seg.node.data.slice(localEnd);
      if (!inserted) {
        seg.node.data = prefix + replace + suffix;
        inserted = true;
      } else {
        seg.node.data = prefix + suffix;
      }
    }
  }

  return ranges.length;
}

/**
 * Apply one or more text find & replace rules to a NoteGoat SOAP HTML string,
 * preserving all HTML tags (<p>, <strong>, macro chips, attributes, line breaks).
 * Returns the original HTML string untouched if zero rules matched.
 */
export function applyTextReplacementsToHtml(
  html: string,
  rules: ReadonlyArray<Pick<TextReplacementRule, "find" | "replace" | "case_sensitive" | "replace_all">>,
): HtmlReplacementResult {
  if (!html || rules.length === 0) {
    return { html, changed: false, totalMatches: 0, perRuleMatches: rules.map(() => 0) };
  }

  const doc = parseServerHtmlDocument(html);
  const perRuleMatches: number[] = [];
  let totalMatches = 0;

  for (const rule of rules) {
    const caseSensitive = rule.case_sensitive !== false;
    const replaceAll = rule.replace_all !== false;
    const runs = collectTextRuns(doc.body);
    let ruleMatches = 0;
    for (const run of runs) {
      const m = applyOneRuleToRun(run, rule.find, rule.replace, caseSensitive, replaceAll);
      ruleMatches += m;
      if (m > 0 && !replaceAll) break;
    }
    perRuleMatches.push(ruleMatches);
    totalMatches += ruleMatches;
  }

  if (totalMatches === 0) {
    return { html, changed: false, totalMatches: 0, perRuleMatches };
  }

  const nextHtml = doc.body.innerHTML;
  return {
    html: nextHtml,
    changed: nextHtml !== html,
    totalMatches,
    perRuleMatches,
  };
}

/** Convert NoteGoat HTML into clean plain text for compact preview snippets. */
function htmlToPlainText(html: string): string {
  if (!html) return "";
  const doc = parseServerHtmlDocument(html);
  const runs = collectTextRuns(doc.body);
  return runs
    .map((run) => run.map((n) => n.data).join("").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function excerptAroundDiff(beforeText: string, afterText: string, maxLen = 240): { before: string; after: string } {
  if (beforeText.length <= maxLen && afterText.length <= maxLen) {
    return { before: beforeText, after: afterText };
  }
  let prefix = 0;
  const minLen = Math.min(beforeText.length, afterText.length);
  while (prefix < minLen && beforeText[prefix] === afterText[prefix]) prefix++;

  const contextBefore = 60;
  const start = Math.max(0, prefix - contextBefore);
  const lead = start > 0 ? "…" : "";

  const bSlice = beforeText.slice(start, start + maxLen);
  const aSlice = afterText.slice(start, start + maxLen);
  const bTail = start + maxLen < beforeText.length ? "…" : "";
  const aTail = start + maxLen < afterText.length ? "…" : "";

  return {
    before: lead + bSlice + bTail,
    after: lead + aSlice + aTail,
  };
}

// ---- Pure planning (unit-tested) --------------------------------------------------

export interface PlannedSectionChange {
  section: EncounterSection;
  mode: "replace" | "override";
  match_count: number;
  before_snippet: string;
  after_snippet: string;
}

export interface PlannedEncounterEdit {
  encounter_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  expected_updated_at: string;
  signed_before: boolean;
  signed_after: boolean;
  appointment_id: string | null;
  appointment_status_before: string | null;
  appointment_status_after: string | null;
  will_check_out_appointment: boolean;
  changed_soap: Partial<Record<EncounterSection, string>>;
  changes: PlannedSectionChange[];
  unmatched_replacements: Array<{ section: EncounterSection; find: string }>;
  preserved: {
    charge_count: number;
    diagnosis_count: number;
    macro_run_count: number;
    untouched_sections: EncounterSection[];
  };
}

export interface UnchangedEncounterReport {
  encounter_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  signed: boolean;
  appointment_status: string | null;
  reason: string;
  unmatched_replacements: Array<{ section: EncounterSection; find: string }>;
}

export interface EditSignedEncountersPlan {
  will_edit: PlannedEncounterEdit[];
  no_match_encounters: UnchangedEncounterReport[];
  unmatched_encounter_ids: string[];
}

function encounterDateToIso(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = parseDateInput(trimmed, "2026-01-01");
  return parsed ?? trimmed;
}

export function planEditSignedEncounters(input: {
  encounters: readonly EncounterFullRow[];
  appointments: readonly AppointmentRowLite[];
  patientId: string;
  encounterIds: readonly string[];
  replacements?: readonly TextReplacementRule[];
  sectionOverrides?: Partial<Record<EncounterSection, string>>;
  resign: boolean;
  preserveCheckout: boolean;
  /** Office macro library, used to rebuild native Plan macro chips. */
  macroLibrary?: MacroLibraryConfig | null;
}): EditSignedEncountersPlan {
  const {
    encounters,
    appointments,
    patientId,
    encounterIds,
    replacements = [],
    sectionOverrides = {},
    resign,
    preserveCheckout,
    macroLibrary,
  } = input;

  const dedupedIds: string[] = [];
  const seenReq = new Set<string>();
  for (const id of encounterIds) {
    if (!seenReq.has(id)) {
      seenReq.add(id);
      dedupedIds.push(id);
    }
  }

  const byId = new Map<string, EncounterFullRow>();
  for (const enc of encounters) {
    if (enc.patient_id === patientId) byId.set(enc.id, enc);
  }

  const linkAppointments = appointments.map((a) => ({
    id: a.id,
    patientId: a.patient_id,
    date: a.date,
    appointmentType: a.appointment_type,
    status: a.status,
  }));

  const unmatchedEncounterIds: string[] = [];
  const matchedRows: EncounterFullRow[] = [];
  for (const id of dedupedIds) {
    const row = byId.get(id);
    if (!row) unmatchedEncounterIds.push(id);
    else matchedRows.push(row);
  }

  matchedRows.sort((a, b) => {
    const da = encounterDateToIso(a.encounter_date);
    const db = encounterDateToIso(b.encounter_date);
    return da.localeCompare(db) || (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.id.localeCompare(b.id);
  });

  const rulesBySection = new Map<EncounterSection, TextReplacementRule[]>();
  for (const rule of replacements) {
    const list = rulesBySection.get(rule.section) ?? [];
    list.push(rule);
    rulesBySection.set(rule.section, list);
  }

  const willEdit: PlannedEncounterEdit[] = [];
  const noMatchEncounters: UnchangedEncounterReport[] = [];

  for (const enc of matchedRows) {
    const dateIso = encounterDateToIso(enc.encounter_date);
    const dateUs = toUsDateString(enc.encounter_date) || usDate(dateIso) || enc.encounter_date;
    const linked = findLinkedAppointment(
      {
        id: enc.id,
        patientId: enc.patient_id,
        encounterDate: dateUs,
        appointmentType: enc.appointment_type,
      },
      linkAppointments,
    );
    const linkedStatusRaw = linked?.status ?? null;
    const linkedLabel = linked ? statusLabel(linked.status ?? "") : null;

    const changedSoap: Partial<Record<EncounterSection, string>> = {};
    const changes: PlannedSectionChange[] = [];
    const unmatchedReplacements: Array<{ section: EncounterSection; find: string }> = [];

    for (const section of SOAP_SECTIONS) {
      const beforeHtml = enc.soap[section] ?? "";
      const overrideHtml = sectionOverrides[section];
      const sectionRules = rulesBySection.get(section);

      if (overrideHtml !== undefined) {
        // Plan overrides written as plain text / plain HTML get NoteGoat's live
        // Plan macro chips rebuilt (left_right, treatments_performed, exercises_performed).
        const effectiveOverride =
          section === "plan"
            ? rebuildPlanOverrideWithChips(overrideHtml, beforeHtml, macroLibrary, enc.macro_runs)
            : overrideHtml;
        if (effectiveOverride !== beforeHtml) {
          changedSoap[section] = effectiveOverride;
          const snippets = excerptAroundDiff(htmlToPlainText(beforeHtml), htmlToPlainText(effectiveOverride));
          changes.push({
            section,
            mode: "override",
            match_count: 1,
            before_snippet: snippets.before,
            after_snippet: snippets.after,
          });
        }
        continue;
      }

      if (sectionRules && sectionRules.length > 0) {
        const res =
          section === "plan"
            ? applyPlanChipAwareReplacements(beforeHtml, sectionRules, macroLibrary)
            : applyTextReplacementsToHtml(beforeHtml, sectionRules);
        sectionRules.forEach((rule, idx) => {
          if ((res.perRuleMatches[idx] ?? 0) === 0) {
            unmatchedReplacements.push({ section, find: rule.find });
          }
        });
        if (res.changed) {
          changedSoap[section] = res.html;
          const snippets = excerptAroundDiff(htmlToPlainText(beforeHtml), htmlToPlainText(res.html));
          changes.push({
            section,
            mode: "replace",
            match_count: res.totalMatches,
            before_snippet: snippets.before,
            after_snippet: snippets.after,
          });
        }
      }
    }

    const signedStateChanging = enc.signed !== resign;
    const hasSoapChanges = changes.length > 0;
    const canPreserveCheckout =
      resign &&
      preserveCheckout &&
      linked !== null &&
      linkedLabel === "Checked In";

    if (!hasSoapChanges && !signedStateChanging && !canPreserveCheckout) {
      const reason =
        unmatchedReplacements.length > 0
          ? `None of the find strings matched (${unmatchedReplacements.map((u) => `${u.section}: "${u.find}"`).join(", ")}) — encounter left untouched.`
          : "No text or signed-status changes would result — encounter left untouched.";
      noMatchEncounters.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        signed: enc.signed,
        appointment_status: linkedStatusRaw,
        reason,
        unmatched_replacements: unmatchedReplacements,
      });
      continue;
    }

    // If replacements were requested (with no overrides) and NONE matched on this encounter,
    // do not silently re-sign or touch the encounter when resign === enc.signed.
    if (replacements.length > 0 && Object.keys(sectionOverrides).length === 0 && !hasSoapChanges && !signedStateChanging) {
      noMatchEncounters.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        signed: enc.signed,
        appointment_status: linkedStatusRaw,
        reason: `None of the find strings matched (${unmatchedReplacements.map((u) => `${u.section}: "${u.find}"`).join(", ")}) — encounter left untouched.`,
        unmatched_replacements: unmatchedReplacements,
      });
      continue;
    }

    const willCheckOutAppointment = canPreserveCheckout;
    const appointmentStatusAfter = willCheckOutAppointment
      ? "Check Out"
      : linkedStatusRaw;

    const untouchedSections = SOAP_SECTIONS.filter((s) => !(s in changedSoap));

    willEdit.push({
      encounter_id: enc.id,
      date_iso: dateIso,
      date_us: dateUs,
      appointment_type: enc.appointment_type,
      expected_updated_at: enc.updated_at,
      signed_before: enc.signed,
      signed_after: resign,
      appointment_id: linked?.id ?? null,
      appointment_status_before: linkedStatusRaw,
      appointment_status_after: appointmentStatusAfter,
      will_check_out_appointment: willCheckOutAppointment,
      changed_soap: changedSoap,
      changes,
      unmatched_replacements: unmatchedReplacements,
      preserved: {
        charge_count: enc.charges.length,
        diagnosis_count: enc.diagnoses.length,
        macro_run_count: enc.macro_runs.length,
        untouched_sections: untouchedSections,
      },
    });
  }

  return {
    will_edit: willEdit,
    no_match_encounters: noMatchEncounters,
    unmatched_encounter_ids: unmatchedEncounterIds,
  };
}

// ---- Confirm token payload --------------------------------------------------------

interface EditSignedEncountersClaims {
  patient_id: string;
  patient_name: string;
  resign: boolean;
  preserve_checkout: boolean;
  targets: Array<{
    encounter_id: string;
    date_us: string;
    expected_updated_at: string;
    changed_soap: Partial<Record<EncounterSection, string>>;
    appointment_id: string | null;
    appointment_status_before: string | null;
    will_check_out_appointment: boolean;
  }>;
}

// ---- Tool 1: Preview --------------------------------------------------------------

const sectionEnum = z.enum(["subjective", "objective", "assessment", "plan"]);

const replacementInputSchema = z.object({
  section: sectionEnum.describe("SOAP section to edit: subjective, objective, assessment, or plan."),
  find: z.string().min(1).max(2000).describe("Exact text to find inside this SOAP section."),
  replace: z.string().max(10_000).describe("Replacement text (preserves surrounding HTML tags such as <p>, <strong>, and macro chips)."),
  case_sensitive: z.boolean().optional().default(true).describe("Default true. Set false for case-insensitive matching."),
  replace_all: z.boolean().optional().default(true).describe("Default true (replaces every match in the section). Set false to replace only the first match."),
});

const sectionOverridesSchema = z.object({
  subjective: z.string().max(100_000).optional(),
  objective: z.string().max(100_000).optional(),
  assessment: z.string().max(100_000).optional(),
  plan: z.string().max(100_000).optional(),
});

const prepareInput = z.object({
  ...patientLookupShape,
  encounter_ids: z
    .array(z.string().trim().min(1).max(120))
    .min(1)
    .max(MAX_ENCOUNTERS)
    .describe("One or more encounter IDs belonging to this patient (signed or unsigned)."),
  replacements: z
    .array(replacementInputSchema)
    .max(50)
    .optional()
    .describe("Targeted text find & replace rules applied to specific SOAP sections while preserving all NoteGoat HTML structure (<p>, <strong>, macro chips, line breaks). On Plan region lines, a find that includes the region heading (e.g. 'Cervical: LLLT and EMS' or 'Left Shoulder: LLLT and EMS') updates the treatments_performed chip and keeps the heading and Left/Right chip intact."),
  section_overrides: sectionOverridesSchema
    .optional()
    .describe("Optional full-section NoteGoat HTML overrides for one or more SOAP sections. A plan override written as plain text or plain HTML (e.g. 'Cervical: LLLT and EMS') is rebuilt with NoteGoat's live Plan macro chips."),
  resign: z
    .boolean()
    .optional()
    .default(true)
    .describe("Default true: re-signs each edited encounter (signed = true, fresh signed_at). Set false to leave the encounter reopened/unsigned."),
  preserve_checkout: z
    .boolean()
    .optional()
    .default(true)
    .describe("Default true (when resign is true): keeps Checked Out appointments Checked Out and checks out any linked Checked In appointment so it is never left stuck on Check In."),
});

export const editSignedEncountersTool: ToolDef = {
  name: "goat_edit_signed_encounters",
  title: "Preview Edit Signed/Unsigned Encounters",
  description:
    "Step 1 of 2 (preview — saves NOTHING). Previews targeted HTML-preserving find & replace and/or full SOAP section edits on one or more signed or unsigned encounters for a single patient, without touching charges, diagnoses, macro_runs, or untouched SOAP sections. Shows exact before/after snippets, flags any unmatched find strings, and returns a confirm_token for goat_confirm_edit_signed_encounters. Defaults to re-signing (resign: true) and preserving Check Out status (preserve_checkout: true).",
  area: "encounters",
  kind: "prepare",
  gate: editSignedEncounterGate,
  input: prepareInput,
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = prepareInput.parse(rawArgs);
    const patientQuery = patientArgOf(args);
    if (!patientQuery) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const replacements = args.replacements ?? [];
    const overrides = args.section_overrides ?? {};
    const overrideSections = SOAP_SECTIONS.filter((s) => overrides[s] !== undefined);

    if (replacements.length === 0 && overrideSections.length === 0 && args.resign !== false) {
      return {
        ok: false,
        reason: "input",
        refusal: "Provide at least one replacement in replacements or a full-section override in section_overrides (or set resign: false to reopen without text edits).",
      };
    }

    // Disallow mixing replacements and section_overrides on the same SOAP section.
    for (const r of replacements) {
      if (overrides[r.section] !== undefined) {
        return {
          ok: false,
          reason: "input",
          refusal: `Cannot combine replacements and section_overrides on the same section ("${r.section}"). Use one or the other for that section.`,
        };
      }
    }

    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, patientQuery);
    if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, saved: false } } : picked;
    const patient = picked.patient;

    const [encRes, apptRes] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
    ]);
    if (!encRes.ok || !apptRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };

    const needsPlanLibrary =
      overrides.plan !== undefined || replacements.some((r) => r.section === "plan");
    let macroLibrary: MacroLibraryConfig | null = null;
    if (needsPlanLibrary) {
      const kv = await loadKv(caller, [MACRO_LIBRARY_KEY]);
      macroLibrary = normalizeMacroLibrary(kv?.get(MACRO_LIBRARY_KEY));
    }

    const plan = planEditSignedEncounters({
      macroLibrary,
      encounters: encRes.data,
      appointments: apptRes.data,
      patientId: patient.id,
      encounterIds: args.encounter_ids,
      replacements,
      sectionOverrides: overrides,
      resign: args.resign,
      preserveCheckout: args.preserve_checkout,
    });

    const pName = displayName(patient.full_name);

    if (plan.will_edit.length === 0) {
      return {
        ok: true,
        data: {
          no_change: true,
          saved: false,
          patient: { id: patient.id, name: pName },
          will_edit: [],
          no_match_encounters: plan.no_match_encounters,
          ...(plan.unmatched_encounter_ids.length ? { unmatched_encounter_ids: plan.unmatched_encounter_ids } : {}),
          summary:
            plan.no_match_encounters.length > 0
              ? `0 encounters matched the requested edits for ${pName} (${plan.no_match_encounters.length} had no matching text or change). Nothing was saved.`
              : `None of the requested encounter IDs were found for ${pName}. Nothing was saved.`,
        },
      };
    }

    const claims: EditSignedEncountersClaims = {
      patient_id: patient.id,
      patient_name: pName,
      resign: args.resign,
      preserve_checkout: args.preserve_checkout,
      targets: plan.will_edit.map((item) => ({
        encounter_id: item.encounter_id,
        date_us: item.date_us,
        expected_updated_at: item.expected_updated_at,
        changed_soap: item.changed_soap,
        appointment_id: item.appointment_id,
        appointment_status_before: item.appointment_status_before,
        will_check_out_appointment: item.will_check_out_appointment,
      })),
    };

    const confirmToken = mintConfirmToken(
      caller.confirmSecret,
      { k: KIND, u: caller.userId, w: caller.workspaceId, p: claims },
      now.getTime(),
    );

    const previewItems = plan.will_edit.map((item) => ({
      encounter_id: item.encounter_id,
      date_iso: item.date_iso,
      date_us: item.date_us,
      appointment_type: item.appointment_type,
      signed_before: item.signed_before,
      signed_after: item.signed_after,
      appointment_id: item.appointment_id,
      appointment_status_before: item.appointment_status_before,
      appointment_status_after: item.appointment_status_after,
      will_check_out_appointment: item.will_check_out_appointment,
      changes: item.changes,
      ...(item.unmatched_replacements.length ? { unmatched_replacements: item.unmatched_replacements } : {}),
      preserved: item.preserved,
    }));

    return {
      ok: true,
      data: {
        preview: true,
        saved: false,
        patient: { id: patient.id, name: pName },
        resign: args.resign,
        preserve_checkout: args.preserve_checkout,
        will_edit_count: previewItems.length,
        will_edit: previewItems,
        ...(plan.no_match_encounters.length ? { no_match_encounters: plan.no_match_encounters } : {}),
        ...(plan.unmatched_encounter_ids.length ? { unmatched_encounter_ids: plan.unmatched_encounter_ids } : {}),
        confirm_token: confirmToken,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        summary:
          `Ready to update ${previewItems.length} encounter${previewItems.length === 1 ? "" : "s"} for ${pName} (${args.resign ? "re-signed & Check Out preserved" : "left reopened/unsigned"})` +
          (plan.no_match_encounters.length ? `; ${plan.no_match_encounters.length} had no matching text` : "") +
          `. Charges, diagnoses, macro runs, and untouched SOAP sections remain intact. Nothing saved yet — confirm with goat_confirm_edit_signed_encounters.`,
      },
    };
  },
};

// ---- Tool 2: Confirm --------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z
    .string()
    .trim()
    .min(10)
    .max(500_000)
    .describe("The exact confirm_token returned by goat_edit_signed_encounters."),
});

export const confirmEditSignedEncountersTool: ToolDef = {
  name: "goat_confirm_edit_signed_encounters",
  title: "Confirm Edit Signed/Unsigned Encounters",
  description:
    "Step 2 of 2 (confirmed write). Applies the exact previewed SOAP edits from goat_edit_signed_encounters with compare-and-swap on updated_at, preserving all charges, diagnoses, macro_runs, and untouched SOAP sections. Re-signs each encounter when resign is true and keeps/restores Check Out on the linked appointment when preserve_checkout is true.",
  area: "encounters",
  kind: "confirm",
  gate: editSignedEncounterGate,
  input: confirmInput,
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = confirmInput.parse(rawArgs);
    const opened = openConfirmToken<EditSignedEncountersClaims>(
      caller.confirmSecret,
      args.confirm_token,
      { k: KIND, u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: "input", refusal: TOKEN_REFUSAL[opened.why] };

    if (!caller.encounters.updateEncounterAllowSigned) {
      return {
        ok: false,
        reason: "other",
        refusal: "Editing signed encounters is not enabled on this backend, so nothing was saved.",
      };
    }

    const p = opened.claims.p;
    const nowIso = now.toISOString();

    const updated: Array<{
      encounter_id: string;
      date_us: string;
      signed: boolean;
      signed_at: string;
      sections_updated: EncounterSection[];
      appointment_id: string | null;
      appointment_status: string | null;
      appointment_checked_out: boolean;
      note?: string;
    }> = [];
    const failed: Array<{ encounter_id: string; date_us: string; reason: string }> = [];

    for (const target of p.targets) {
      const fresh = await caller.encounters.encounterById(caller.workspaceId, target.encounter_id);
      if (!fresh.ok || !fresh.data) {
        failed.push({
          encounter_id: target.encounter_id,
          date_us: target.date_us,
          reason: "Encounter could not be read before saving.",
        });
        continue;
      }
      const enc = fresh.data;
      if (enc.patient_id !== p.patient_id) {
        failed.push({
          encounter_id: target.encounter_id,
          date_us: target.date_us,
          reason: "Encounter belongs to a different patient.",
        });
        continue;
      }
      if (target.expected_updated_at && enc.updated_at !== target.expected_updated_at) {
        failed.push({
          encounter_id: target.encounter_id,
          date_us: target.date_us,
          reason: "Encounter was modified in NoteGoat after preview — run a fresh preview before saving.",
        });
        continue;
      }

      const mergedSoap: Record<EncounterSection, string> = {
        subjective: target.changed_soap.subjective ?? enc.soap.subjective,
        objective: target.changed_soap.objective ?? enc.soap.objective,
        assessment: target.changed_soap.assessment ?? enc.soap.assessment,
        plan: target.changed_soap.plan ?? enc.soap.plan,
      };
      const signedAt = p.resign ? nowIso : "";

      const saveRes = await caller.encounters.updateEncounterAllowSigned(
        caller.workspaceId,
        enc.id,
        enc.updated_at,
        {
          soap: mergedSoap,
          signed: p.resign,
          signed_at: signedAt,
          updated_at_record: nowIso,
        },
      );
      if (!saveRes.ok) {
        failed.push({
          encounter_id: enc.id,
          date_us: target.date_us,
          reason: saveRes.conflict
            ? "Encounter changed in NoteGoat while saving — run a fresh preview."
            : `Could not save encounter (${saveRes.error || "save failed"}).`,
        });
        continue;
      }

      let appointmentCheckedOut = false;
      let appointmentStatus = target.appointment_status_before;
      let note: string | undefined;

      if (
        p.resign &&
        p.preserve_checkout &&
        target.will_check_out_appointment &&
        target.appointment_id &&
        caller.appointmentStatus.checkOutAppointment
      ) {
        const coRes = await caller.appointmentStatus.checkOutAppointment(
          caller.workspaceId,
          p.patient_id,
          target.appointment_id,
        );
        if (coRes.ok) {
          appointmentCheckedOut = true;
          appointmentStatus = "Check Out";
        } else if (coRes.conflict) {
          note = "Encounter saved; linked appointment was no longer Checked In so its status was left unchanged.";
        } else {
          note = `Encounter saved; linked appointment check-out failed (${coRes.error || "save failed"}).`;
        }
      }

      const sectionsUpdated = SOAP_SECTIONS.filter((s) => target.changed_soap[s] !== undefined);
      updated.push({
        encounter_id: enc.id,
        date_us: target.date_us,
        signed: p.resign,
        signed_at: signedAt,
        sections_updated: sectionsUpdated,
        appointment_id: target.appointment_id,
        appointment_status: appointmentStatus,
        appointment_checked_out: appointmentCheckedOut,
        ...(note ? { note } : {}),
      });
    }

    return {
      ok: true,
      recordId: updated[0]?.encounter_id ?? p.patient_id,
      data: {
        saved: updated.length > 0,
        patient: { id: p.patient_id, name: p.patient_name },
        updated_count: updated.length,
        failed_count: failed.length,
        updated,
        ...(failed.length ? { failed } : {}),
        summary:
          `Updated ${updated.length} encounter${updated.length === 1 ? "" : "s"} for ${p.patient_name} (${p.resign ? "signed" : "reopened/unsigned"})` +
          (failed.length ? `; ${failed.length} could not be saved` : "") +
          ".",
      },
    };
  },
};

export const EDIT_SIGNED_ENCOUNTER_WRITE_TOOLS: ToolDef[] = [
  editSignedEncountersTool,
  confirmEditSignedEncountersTool,
];
