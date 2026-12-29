/**
 * Live NoteGoat macro pop-up choices (questions / options) for EVERY macro
 * prompt present on an exam, across Subjective, Objective, Assessment and Plan.
 *
 * Used by goat_report_session_plan and goat_copy_forward_reexam so G.O.A.T.+
 * can show Mike the exact choices NoteGoat's macro pop-up offers (e.g.
 * Headaches Duration = "0-30 mins" / "30-60 mins" / "60-120 mins" /
 * "More than 2 hours", Frequency = "Intermittent" / "Constant") instead of
 * guessing. Options are read from the office's macro library (workspace
 * custom / edited macros), which falls back to NoteGoat's built-in macros
 * when the office has none.
 *
 * Each inserted macro leaves chips: <span class="macro-prompt"
 * data-macro-run-id="emr-..." data-prompt-id="frequency">Constant</span>.
 * The encounter's macro_runs map each run id to the macro it came from, so
 * repeated prompt ids (frequency, pain_scale, ...) resolve to the right
 * region macro.
 *
 * Pure, zero I/O.
 */
import { formatMacroAnswerValue, type MacroLibraryConfig, type MacroQuestion, type MacroTemplate } from "@/lib/macro-templates";
import { indexHtmlText } from "@/lib/objective-rom-html";
import { collapseResolvedSubjective, RESOLVED_VALUE } from "@/lib/subjective-resolved";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { isDecompressionSegmentQuestion, orderDecompressionSegments } from "@/lib/decompression-segments";

export type MacroChoiceSection = "subjective" | "objective" | "assessment" | "plan";

export type MacroChoiceKind =
  | "subjective"
  | "orthopedic"
  | "musculature"
  | "neurological"
  | "side"
  | "rom"
  | "history"
  | "assessment"
  | "plan"
  | "other";

export interface MacroChoiceField {
  /** Macro question id (same as the data-prompt-id chip in the note). */
  id: string;
  label: string;
  section: MacroChoiceSection;
  kind: MacroChoiceKind;
  /** Exact pop-up choices, in NoteGoat's order ([] = free-text / typed prompt). */
  options: string[];
  multi_select: boolean;
  /** Answer currently written in the note, when it can be read. */
  current?: string | string[];
  /** Macro run (chip group) id, used to target updates to this exact prompt. */
  run_id?: string;
}

export interface MacroChoiceRegion {
  section: MacroChoiceSection;
  region: string;
  macro_id: string;
  run_id?: string;
  fields: MacroChoiceField[];
}

export interface MacroChoicesCatalog {
  /** "office" = the office's saved macro library; "built_in" = NoteGoat's built-in macros. */
  source: "office" | "built_in";
  regions: MacroChoiceRegion[];
}

export interface MacroRunLite {
  id: string;
  section?: string;
  macroId?: string;
  macroName?: string;
}

export interface ExamSoapLite {
  subjective?: string;
  objective?: string;
  assessment?: string;
  plan?: string;
}

const SECTIONS: MacroChoiceSection[] = ["subjective", "objective", "assessment", "plan"];

const MUSC_FIELD = /\b(?:muscle|muscles|musculature|tenderness|trigger|spasm|spasms)\b/i;
const ROM_FIELD = /\bnorm\b/i;
const NEURO_FIELD = /\b(?:dermatome|reflex|reflexes|motor|sensory)\b/i;
const SIDE_FIELD = /^(?:left_right|which_)/i;

function objectiveKind(q: MacroQuestion): MacroChoiceKind {
  const text = q.id.replace(/_/g, " ") + " " + q.label;
  if (SIDE_FIELD.test(q.id) || /^which\b/i.test(q.label)) return "side";
  if (MUSC_FIELD.test(text)) return "musculature";
  if (NEURO_FIELD.test(text)) return "neurological";
  if (ROM_FIELD.test(text) || /\b(?:flexion|extension|rotation|abduction|adduction|dorsiflexion)\b/i.test(text)) return "rom";
  if (/\b(?:test|compression|distraction|spurling|drawer|stability|depression|scratch|sign)\b/i.test(text)) return "orthopedic";
  return "other";
}

function kindFor(section: MacroChoiceSection, q: MacroQuestion, macro: MacroTemplate): MacroChoiceKind {
  if (section === "subjective") return "subjective";
  if (section === "assessment") return "assessment";
  if (section === "plan") return "plan";
  if (/hx|history|vitals|complaints|limitation|gap in care/i.test(macro.buttonName)) {
    const k = objectiveKind(q);
    return k === "other" || k === "rom" ? "history" : k;
  }
  return objectiveKind(q);
}

function decode(s: string): string {
  return s
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export interface PromptChip {
  section: MacroChoiceSection;
  runId: string;
  promptId: string;
  text: string;
  /** Offset of the chip's inner text start in the section HTML. */
  innerStart: number;
  innerEnd: number;
}

/** Every macro prompt chip in one section's HTML, in document order. */
export function findPromptChips(html: string, section: MacroChoiceSection): PromptChip[] {
  const out: PromptChip[] = [];
  const re = /<span\b([^>]*\bmacro-prompt\b[^>]*)>([\s\S]*?)<\/span>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html ?? ""))) {
    const attrs = m[1];
    const promptId = /\bdata-prompt-id="([^"]*)"/i.exec(attrs)?.[1] ?? "";
    const runId = /\bdata-macro-run-id="([^"]*)"/i.exec(attrs)?.[1] ?? "";
    if (!promptId) continue;
    const innerStart = m.index + m[0].indexOf(">") + 1;
    out.push({ section, runId, promptId, text: decode(m[2].replace(/<[^>]*>/g, "")), innerStart, innerEnd: innerStart + m[2].length });
  }
  return out;
}

function escapeRegExp(v: string): string {
  return v.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&");
}

function labelPattern(q: MacroQuestion): RegExp | null {
  const words = q.label
    .replace(/\(.*?\)/g, " ")
    .replace(/[^A-Za-z' ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return null;
  return new RegExp("\\b" + words.map((w) => escapeRegExp(w).replace(/'?s$/i, "'?s?")).join("[\\s']*") + "\\b", "i");
}

function splitCurrent(value: string): string[] {
  return value
    .split(/\s*,\s*|\s+and\s+/i)
    .map((s) => s.trim().replace(/^and\s+/i, "").trim())
    .filter(Boolean);
}

function sidePrefix(fields: MacroChoiceField[], region: string): string {
  const side = fields.find((f) => (f.kind === "side" || SIDE_FIELD.test(f.id)) && typeof f.current === "string");
  const v = typeof side?.current === "string" ? side.current.trim().toLowerCase() : "";
  if ((v === "left" || v === "right") && !new RegExp("\\b" + v + "\\b", "i").test(region)) {
    return v.charAt(0).toUpperCase() + v.slice(1) + " " + region;
  }
  return region;
}

function makeField(
  section: MacroChoiceSection,
  macro: MacroTemplate,
  q: MacroQuestion,
  current: string | undefined,
  runId?: string,
): MacroChoiceField {
  const multi = q.multiSelect === true;
  const f: MacroChoiceField = {
    id: q.id,
    label: q.label,
    section,
    kind: kindFor(section, q, macro),
    options: [...(q.options ?? [])],
    multi_select: multi,
  };
  if (current) f.current = multi ? splitCurrent(current) : current;
  if (runId) f.run_id = runId;
  return f;
}

/**
 * Build the catalog for an exam. Pass every SOAP section of the exam(s) whose
 * prompts should be listed (e.g. the baseline exam and the re-exam itself) and
 * their macro_runs. Objective orthopedic / musculature fields whose chips were
 * lost by later editing are still matched by their written label.
 */
export function buildMacroChoicesForExam(
  exams: ReadonlyArray<{ soap: ExamSoapLite; macroRuns?: readonly MacroRunLite[] | null }>,
  library: MacroLibraryConfig,
  source: "office" | "built_in",
  opts?: { includeSubjectiveFallback?: boolean; originalDecompressionOrder?: boolean },
): MacroChoicesCatalog {
  const templates = (library.templates ?? []).filter((t) => t.active !== false);
  const byId = new Map(templates.map((t) => [t.id, t]));
  const runMacro = new Map<string, MacroRunLite>();
  for (const ex of exams) for (const r of ex.macroRuns ?? []) if (r && r.id) runMacro.set(r.id, r);

  const groups = new Map<string, { section: MacroChoiceSection; macro: MacroTemplate; runId: string; chips: Map<string, string>; order: number }>();
  let order = 0;
  const sectionHtml: Record<MacroChoiceSection, string[]> = { subjective: [], objective: [], assessment: [], plan: [] };

  for (const ex of exams) {
    for (const section of SECTIONS) {
      const html = ex.soap?.[section] ?? "";
      if (!html) continue;
      sectionHtml[section].push(html);
      for (const chip of findPromptChips(html, section)) {
        const run = runMacro.get(chip.runId);
        let macro = run?.macroId ? byId.get(run.macroId) : undefined;
        if (!macro) {
          // Unknown run: pick the macro in this section that owns the prompt id (only if unambiguous).
          const owners = templates.filter((t) => t.section === section && (t.questions ?? []).some((q) => q.id === chip.promptId));
          if (owners.length === 1) macro = owners[0];
          else if (owners.length > 1) {
            // Prefer the owner whose button name appears right before the chip.
            const before = indexHtmlText(html.slice(0, chip.innerStart)).plain.slice(-200).toLowerCase();
            const named = owners.filter((t) => before.includes(t.buttonName.toLowerCase()));
            macro = named.length ? named[named.length - 1] : undefined;
          }
        }
        if (!macro) continue;
        const key = section + "|" + (chip.runId || macro.id);
        let g = groups.get(key);
        if (!g) {
          g = { section, macro, runId: chip.runId, chips: new Map(), order: order++ };
          groups.set(key, g);
        }
        if (!g.chips.has(chip.promptId)) g.chips.set(chip.promptId, chip.text);
      }
    }
  }

  const regions: MacroChoiceRegion[] = [];
  const sorted = [...groups.values()].sort(
    (a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || a.order - b.order,
  );
  const listedObjectiveMacros = new Set<string>();
  for (const g of sorted) {
    const fields: MacroChoiceField[] = [];
    for (const q of g.macro.questions ?? []) {
      if (!g.chips.has(q.id)) continue;
      fields.push(makeField(g.section, g.macro, q, g.chips.get(q.id), g.runId || undefined));
    }
    // Chips whose prompt is no longer in the macro definition: still report id + current.
    for (const [pid, text] of g.chips) {
      if ((g.macro.questions ?? []).some((q) => q.id === pid)) continue;
      fields.push({ id: pid, label: pid.replace(/_/g, " "), section: g.section, kind: g.section === "objective" ? "other" : (g.section as MacroChoiceKind), options: [], multi_select: false, current: text, ...(g.runId ? { run_id: g.runId } : {}) });
    }
    if (!fields.length) continue;
    if (g.section === "objective") listedObjectiveMacros.add(g.macro.id);
    regions.push({
      section: g.section,
      region: sidePrefix(fields, g.macro.buttonName),
      macro_id: g.macro.id,
      ...(g.runId ? { run_id: g.runId } : {}),
      fields,
    });
  }

  // Objective fallback: macro chips lost by later editing -> match written labels.
  const objectivePlain = sectionHtml.objective.map((h) => indexHtmlText(h).plain.replace(/\s+/g, " ")).join(" ");
  const objectiveHasChips = sectionHtml.objective.some((h) => findPromptChips(h, "objective").length > 0);
  if (objectivePlain.trim() && !objectiveHasChips) {
    for (const t of templates.filter((x) => x.section === "objective")) {
      if (listedObjectiveMacros.has(t.id)) continue;
      const fields: MacroChoiceField[] = [];
      for (const q of t.questions ?? []) {
        if (!q.options || !q.options.length) continue;
        const kind = objectiveKind(q);
        if (kind !== "orthopedic" && kind !== "musculature") continue;
        const lp = labelPattern(q);
        if (!lp || !lp.test(objectivePlain)) continue;
        let current: string | undefined;
        if (kind === "orthopedic") {
          const after = new RegExp(lp.source + "\\s*(?:test)?\\s*:\\s*([^.<\\n]+?)\\s*(?:\\.|$)", "i").exec(objectivePlain);
          if (after) current = after[1].trim();
        }
        fields.push(makeField("objective", t, q, current));
      }
      if (fields.length) {
        listedObjectiveMacros.add(t.id);
        regions.push({ section: "objective", region: t.buttonName, macro_id: t.id, fields });
      }
    }
  }

  // If requested (e.g. upcoming Re-Exam/Discharge in session plan whose baseline
  // exam doesn't have Subjective chips yet), include the office's active Subjective
  // macros so G.O.A.T.+ still receives exact pop-up choices and never guesses.
  if (opts?.includeSubjectiveFallback && !regions.some((r) => r.section === "subjective")) {
    const subjFallback: MacroChoiceRegion[] = [];
    for (const t of templates.filter((x) => x.section === "subjective")) {
      const qs = (t.questions ?? []).filter((q) => (q.options?.length ?? 0) > 0);
      if (!qs.length) continue;
      subjFallback.push({
        section: "subjective",
        region: t.buttonName,
        macro_id: t.id,
        fields: qs.map((q) => makeField("subjective", t, q, undefined)),
      });
    }
    regions.unshift(...subjFallback);
  }

  // The same macro can appear on both the re-exam and its baseline (different run ids): list it once.
  const seen = new Set<string>();
  const deduped = regions.filter((r) => {
    const k = r.section + "|" + r.macro_id + "|" + r.region;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  if (!opts?.originalDecompressionOrder) {
    for (const region of deduped) {
      const macro = byId.get(region.macro_id);
      if (!macro) continue;
      for (const field of region.fields) {
        if (isDecompressionSegmentQuestion(macro.buttonName ?? "", field.label)) {
          field.options = orderDecompressionSegments(field.options);
        }
      }
    }
  }
  return { source, regions: deduped };
}

/** Back-compat helper: Objective-only catalog. */
export function buildMacroChoicesForObjective(
  objectiveHtml: string,
  library: MacroLibraryConfig,
  source: "office" | "built_in",
): MacroChoicesCatalog {
  return buildMacroChoicesForExam([{ soap: { objective: objectiveHtml } }], library, source);
}

// ---------------------------------------------------------------------------
// In-place macro prompt chip updates (any section)
// ---------------------------------------------------------------------------

export interface MacroPromptUpdateInput {
  section?: MacroChoiceSection;
  /** Region / macro name, e.g. "Headaches", "Cervical", "Left Ankle/Foot". */
  region?: string;
  /** Macro question id, e.g. "duration", "frequency", "palliative". */
  prompt_id?: string;
  /** Macro question label, e.g. "Duration". Used when prompt_id is omitted. */
  label?: string;
  /** Macro run id from macro_choices (targets one exact chip group). */
  run_id?: string;
  /** New value: one option, or several options for a multi-select prompt. */
  to: string | string[];
}

export interface MacroPromptChange {
  section: MacroChoiceSection;
  region: string;
  prompt_id: string;
  label: string;
  run_id?: string;
  before: string;
  after: string;
  changed: boolean;
}

export interface MacroPromptNotApplied {
  section?: string;
  region?: string;
  prompt_id?: string;
  label?: string;
  to: string | string[];
  reason: string;
  /** Exact allowed options when the value was not one of them. */
  options?: string[];
  /** Candidate regions when the prompt was ambiguous. */
  candidates?: string[];
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function normLabel(v: string): string {
  return (v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function regionMatches(want: string, region: string, macroName: string): boolean {
  const w = normLabel(want);
  if (!w) return true;
  const r = normLabel(region);
  const m = normLabel(macroName);
  if (w === r || w === m) return true;
  const sideWant = /\b(left|right)\b/.exec(w)?.[1] ?? "";
  const sideHave = /\b(left|right)\b/.exec(r)?.[1] ?? "";
  if (sideWant && sideHave && sideWant !== sideHave) return false;
  const strip = (s: string) => s.replace(/\b(left|right|bilateral)\b/g, " ").replace(/\s+/g, " ").trim();
  const a = strip(w).replace(/\b(spine|foot)\b/g, "").trim();
  const b = strip(m).replace(/\b(spine|foot)\b/g, "").trim();
  return Boolean(a) && (a === b || b.startsWith(a) || a.startsWith(b));
}

/**
 * Update macro prompt chips in place across SOAP sections, keeping the
 * <span class="macro-prompt"> chip (and its ids) intact. Values for prompts
 * with options must be one of the macro's exact options (case-insensitive;
 * the macro's own spelling is written). Nothing is reported as changed unless
 * the HTML really changed.
 */
export function applyMacroPromptUpdates(
  soap: ExamSoapLite,
  macroRuns: readonly MacroRunLite[] | null | undefined,
  updates: readonly MacroPromptUpdateInput[],
  library: MacroLibraryConfig,
): {
  soap: Record<MacroChoiceSection, string>;
  macroRuns: MacroRunLite[] | null;
  changes: MacroPromptChange[];
  notApplied: MacroPromptNotApplied[];
  changedCount: number;
} {
  const next: Record<MacroChoiceSection, string> = {
    subjective: soap.subjective ?? "",
    objective: soap.objective ?? "",
    assessment: soap.assessment ?? "",
    plan: soap.plan ?? "",
  };
  const runs: MacroRunLite[] | null = macroRuns ? macroRuns.map((r) => ({ ...r, answers: (r as { answers?: unknown }).answers })) as MacroRunLite[] : null;
  const catalog = buildMacroChoicesForExam([{ soap: next, macroRuns }], library, "office", { originalDecompressionOrder: true });
  const templates = new Map((library.templates ?? []).map((t) => [t.id, t]));
  const changes: MacroPromptChange[] = [];
  const notApplied: MacroPromptNotApplied[] = [];
  let changedCount = 0;

  // SUBJ-03: once a complaint's Pain is Resolved, nothing else is written for it.
  const resolvedKeys = new Set<string>();
  const resolvedRunIds = new Set<string>();
  const isResolvedUpdate = (u: MacroPromptUpdateInput) => !Array.isArray(u.to) && RESOLVED_VALUE.test(String(u.to ?? ""));
  const ordered = [...updates].sort((a, b) => Number(isResolvedUpdate(b)) - Number(isResolvedUpdate(a)));

  for (const u of ordered) {
    const base = { section: u.section, region: u.region, prompt_id: u.prompt_id, label: u.label, to: u.to };
    const wantId = normLabel(u.prompt_id ?? "");
    const wantLabel = normLabel(u.label ?? "");
    if (!wantId && !wantLabel) {
      notApplied.push({ ...base, reason: "Say which prompt to change (prompt_id or label)." });
      continue;
    }
    type Cand = { region: MacroChoiceRegion; field: MacroChoiceField };
    const cands: Cand[] = [];
    for (const region of catalog.regions) {
      if (u.section && region.section !== u.section) continue;
      if (u.run_id && region.run_id !== u.run_id) continue;
      const macroName = templates.get(region.macro_id)?.buttonName ?? region.region;
      if (u.region && !regionMatches(u.region, region.region, macroName)) continue;
      for (const field of region.fields) {
        const idHit = wantId && normLabel(field.id) === wantId;
        const labelHit = wantLabel && normLabel(field.label) === wantLabel;
        const idAsLabel = wantLabel && normLabel(field.id) === wantLabel;
        const labelAsId = wantId && normLabel(field.label) === wantId;
        // "Pain" means the Pain Scale prompt.
        const painAlias = (wantLabel === "pain" || wantId === "pain") && field.id === "pain_scale";
        if (idHit || labelHit || idAsLabel || labelAsId || painAlias) cands.push({ region, field });
      }
    }
    if (!cands.length) {
      notApplied.push({ ...base, reason: "That macro prompt is not on this exam." });
      continue;
    }
    const distinct = new Set(cands.map((c) => (c.region.run_id ?? c.region.macro_id) + "|" + c.field.id));
    if (distinct.size > 1) {
      notApplied.push({
        ...base,
        reason: "More than one matching prompt is on this exam. Say which region (and section) to change.",
        candidates: [...new Set(cands.map((c) => c.region.section + ": " + c.region.region + " / " + c.field.label))],
      });
      continue;
    }
    const { region, field } = cands[0];
    const section = region.section;
    const html = next[section];
    const chips = findPromptChips(html, section).filter(
      (c) => c.promptId === field.id && (!region.run_id || c.runId === region.run_id),
    );
    if (chips.length !== 1) {
      notApplied.push({ ...base, reason: chips.length ? "That prompt appears more than once in the note." : "That prompt's macro chip is no longer in the note, so it was not changed." });
      continue;
    }
    const chip = chips[0];

    const complaintKey = section + "|" + (region.run_id ?? region.macro_id);
    const resolving = field.id === "pain_scale" && isResolvedUpdate(u);
    if (resolvedKeys.has(complaintKey)) continue;
    if (resolving) {
      next[section] = html.slice(0, chip.innerStart) + "Resolved" + html.slice(chip.innerEnd);
      resolvedKeys.add(complaintKey);
      if (region.run_id) resolvedRunIds.add(region.run_id);
      changedCount += 1;
      changes.push({ section, region: region.region, prompt_id: field.id, label: field.label, ...(region.run_id ? { run_id: region.run_id } : {}), before: chip.text, after: "Resolved", changed: true });
      continue;
    }

    // Resolve the new value.
    let values: string[] = Array.isArray(u.to) ? u.to.map((v) => String(v).trim()).filter(Boolean) : [String(u.to ?? "").trim()];
    if (!values.length || (values.length === 1 && !values[0])) {
      notApplied.push({ ...base, reason: "No new value was given." });
      continue;
    }
    if (field.options.length) {
      const resolved: string[] = [];
      let bad: string | null = null;
      for (const v of values) {
        const hit = field.options.find((o) => o.trim().toLowerCase() === v.toLowerCase());
        if (!hit) {
          bad = v;
          break;
        }
        resolved.push(hit);
      }
      noteTitsRule("CARD-01");
      if (bad !== null && !field.multi_select) {
        notApplied.push({ ...base, reason: '"' + bad + '" is not one of NoteGoat\'s choices for ' + field.label + ".", options: [...field.options] });
        continue;
      }
      if (bad !== null && field.multi_select && values.length === 1) {
        // A joined multi-select answer such as "ADL's and Work".
        const parts = splitCurrent(values[0]);
        const mapped = parts.map((p) => field.options.find((o) => o.trim().toLowerCase() === p.toLowerCase()));
        if (parts.length > 1 && mapped.every(Boolean)) {
          values = mapped as string[];
        } else {
          notApplied.push({ ...base, reason: '"' + bad + '" is not one of NoteGoat\'s choices for ' + field.label + ".", options: [...field.options] });
          continue;
        }
      } else if (bad !== null) {
        notApplied.push({ ...base, reason: '"' + bad + '" is not one of NoteGoat\'s choices for ' + field.label + ".", options: [...field.options] });
        continue;
      } else {
        values = resolved;
      }
      if (!field.multi_select && values.length > 1) {
        notApplied.push({ ...base, reason: field.label + " takes only one choice.", options: [...field.options] });
        continue;
      }
    }
    const after = field.multi_select || values.length > 1 ? formatMacroAnswerValue(values) : values[0];
    const before = chip.text;
    if (before === after) {
      changes.push({ section, region: region.region, prompt_id: field.id, label: field.label, ...(region.run_id ? { run_id: region.run_id } : {}), before, after, changed: false });
      continue;
    }
    next[section] = html.slice(0, chip.innerStart) + escapeHtml(after) + html.slice(chip.innerEnd);
    changedCount += 1;
    field.current = field.multi_select ? values : after;
    if (runs && region.run_id) {
      const run = runs.find((r) => r.id === region.run_id) as (MacroRunLite & { answers?: Record<string, unknown> }) | undefined;
      if (run && run.answers && typeof run.answers === "object") {
        run.answers = { ...run.answers, [field.id]: field.multi_select || values.length > 1 ? values : after };
      }
    }
    changes.push({ section, region: region.region, prompt_id: field.id, label: field.label, ...(region.run_id ? { run_id: region.run_id } : {}), before, after, changed: true });
  }

  const collapsed = collapseResolvedSubjective(next.subjective);
  next.subjective = collapsed.html;
  const keptRuns = runs && resolvedRunIds.size ? runs.filter((r) => !resolvedRunIds.has(r.id)) : runs;

  return { soap: next, macroRuns: keptRuns, changes, notApplied, changedCount };
}
