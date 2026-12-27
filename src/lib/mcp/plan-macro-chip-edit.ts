/**
 * Plan-section macro-chip awareness for goat_edit_signed_encounters.
 *
 * NoteGoat Plan region lines are native macro HTML, e.g.
 *   <p><strong><u>Cervical:</u></strong>&nbsp;<span class="macro-prompt" ... data-prompt-id="treatments_performed">LLLT and EMS</span></p>
 *   <p><strong><u><span class="macro-prompt" ... data-prompt-id="left_right">Left</span> Shoulder:</u></strong>&nbsp;<span ... data-prompt-id="treatments_performed">LLLT and EMS</span></p>
 *   <p><u style="font-weight: bold;">Exercises:</u> <span ... data-prompt-id="exercises_performed">Elastic Bands and Foam Roller</span></p>
 *
 * Plain find & replace walks visible text across tags, so a find string that
 * includes the region heading ("Cervical: LLLT and EMS") wrote the whole new
 * line into the heading (or into the Left/Right chip) and emptied the
 * treatments chip. And a plain-text / plain-HTML section_overrides.plan was
 * stored verbatim, losing the live chips.
 *
 * These helpers keep (replacements) or rebuild (overrides) the native chips,
 * rendering new lines with NoteGoat's own renderMacroPromptSpan.
 */
import {
  normalizeMacroLibrary,
  renderMacroPromptSpan,
  type MacroLibraryConfig,
  type MacroTemplate,
} from "@/lib/macro-templates";
import { pluralizeRegionName } from "@/lib/plan-region-lines";
import { parseServerHtmlDocument } from "@/lib/server-html-dom";
import { normalizeEditorBlocks } from "@/lib/soap-html-normalize";

export interface PlanChipRule {
  find: string;
  replace: string;
  case_sensitive?: boolean;
  replace_all?: boolean;
}

export interface PlanChipReplacementResult {
  html: string;
  changed: boolean;
  totalMatches: number;
  perRuleMatches: number[];
}

export interface PlanRunLite {
  id: string;
  section: string;
  macroId?: string;
  macroName?: string;
  generatedText?: string;
}

interface TextNodeLike {
  nodeType: number;
  data: string;
  parentElement: ElementLike | null;
}

interface ElementLike {
  nodeType: number;
  tagName: string;
  childNodes: ArrayLike<Node>;
  parentElement: ElementLike | null;
  innerHTML: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ElementLike[];
  appendChild(node: Node): Node;
}

const BLOCK_TAGS = new Set([
  "P", "DIV", "LI", "UL", "OL", "TR", "TD", "TH", "TABLE", "THEAD", "TBODY",
  "H1", "H2", "H3", "H4", "H5", "H6", "BR", "HR", "BLOCKQUOTE", "PRE",
  "SECTION", "ARTICLE", "HEADER", "FOOTER",
]);

const LINE_CONTAINER_TAGS = new Set(["P", "DIV", "LI", "TD", "BLOCKQUOTE"]);

const FALLBACK_REGIONS = [
  "Head", "Cervical", "Thoracic", "Lumbar", "Shoulder", "Arm/Forearm", "Elbow",
  "Wrist/Hand", "Hip", "Thigh", "Knee", "Lower Leg", "Ankle/Foot",
];

const el = (n: Node | null | undefined): ElementLike | null =>
  n && (n as unknown as ElementLike).nodeType === 1 ? (n as unknown as ElementLike) : null;

function chipPromptId(node: ElementLike | null): string | null {
  let cur = node;
  while (cur) {
    if (cur.tagName === "SPAN" && /\bmacro-prompt\b/.test(cur.getAttribute("class") ?? "")) {
      return cur.getAttribute("data-prompt-id") ?? "";
    }
    cur = cur.parentElement;
  }
  return null;
}

function promptOf(chip: ElementLike): string {
  return chip.getAttribute("data-prompt-id") ?? "";
}

// ---- Line segments ---------------------------------------------------------------

interface Segment {
  container: ElementLike;
  /** Top-level children of container that make up this visual line (empty for a bare container line). */
  nodes: Node[];
  texts: TextNodeLike[];
  wholeContainer: boolean;
}

function collectSegments(root: ElementLike): Segment[] {
  const segments: Segment[] = [];

  const visitContainer = (container: ElementLike) => {
    let nodes: Node[] = [];
    let texts: TextNodeLike[] = [];
    const flush = () => {
      if (texts.length) segments.push({ container, nodes, texts, wholeContainer: false });
      nodes = [];
      texts = [];
    };
    const gatherText = (node: Node, out: TextNodeLike[]) => {
      if (node.nodeType === 3) {
        out.push(node as unknown as TextNodeLike);
        return;
      }
      const e = el(node);
      if (!e) return;
      for (let i = 0; i < e.childNodes.length; i++) gatherText(e.childNodes[i], out);
    };
    const children = container.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const e = el(child);
      if (e && e.tagName === "BR") {
        flush();
        continue;
      }
      if (e && BLOCK_TAGS.has(e.tagName)) {
        flush();
        if (LINE_CONTAINER_TAGS.has(e.tagName) || e.tagName === "BLOCKQUOTE") visitContainer(e);
        else {
          const t: TextNodeLike[] = [];
          gatherText(child, t);
          if (t.length) segments.push({ container: e, nodes: [], texts: t, wholeContainer: true });
        }
        continue;
      }
      nodes.push(child);
      gatherText(child, texts);
    }
    flush();
  };

  visitContainer(root);
  return segments;
}

function segmentChips(seg: Segment): ElementLike[] {
  const out: ElementLike[] = [];
  const seen = new Set<ElementLike>();
  for (const t of seg.texts) {
    let cur = t.parentElement;
    while (cur) {
      if (cur.tagName === "SPAN" && /\bmacro-prompt\b/.test(cur.getAttribute("class") ?? "")) {
        if (!seen.has(cur)) {
          seen.add(cur);
          out.push(cur);
        }
        break;
      }
      cur = cur.parentElement;
    }
  }
  return out;
}

function visibleText(seg: Segment): string {
  return seg.texts.map((t) => t.data).join("");
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function decodeText(v: string): string {
  return v
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\u00a0/g, " ");
}

// ---- Region catalog ----------------------------------------------------------------

interface RegionMacro {
  macro: MacroTemplate | null;
  name: string;
  sided: boolean;
  body: string;
}

interface Catalog {
  regions: RegionMacro[];
  exercises: MacroTemplate | null;
}

function buildCatalog(library?: MacroLibraryConfig | null): Catalog {
  const lib = library ?? normalizeMacroLibrary(undefined);
  const plan = lib.templates.filter((t) => t.section === "plan" && t.active !== false);
  const regions: RegionMacro[] = [];
  let exercises: MacroTemplate | null = null;
  for (const m of plan) {
    if (/\[\[\s*exercises_performed\s*\]\]/.test(m.body)) {
      exercises = exercises ?? m;
      continue;
    }
    if (!/\[\[\s*treatments_performed\s*\]\]/.test(m.body)) continue;
    if (/decompression/i.test(m.buttonName)) continue;
    regions.push({
      macro: m,
      name: m.buttonName.trim(),
      sided: /\[\[\s*left_right\s*\]\]/.test(m.body),
      body: m.body,
    });
  }
  for (const name of FALLBACK_REGIONS) {
    if (regions.some((r) => r.name.toLowerCase() === name.toLowerCase())) continue;
    const sided = !["Head", "Cervical", "Thoracic", "Lumbar"].includes(name);
    regions.push({
      macro: null,
      name,
      sided,
      body: sided
        ? `<strong><u>[[left_right]] ${name}:</u></strong>&nbsp;[[treatments_performed]]`
        : `<strong><u>${name}:</u></strong>&nbsp;[[treatments_performed]]`,
    });
  }
  // Longest names first so "Lower Leg" wins over "Leg"-like partials.
  regions.sort((a, b) => b.name.length - a.name.length);
  return { regions, exercises };
}

// ---- Line parsing ------------------------------------------------------------------

interface ParsedLine {
  kind: "region" | "exercises";
  region?: RegionMacro;
  side?: "Left" | "Right" | "Bilateral";
  /** Plural label written without a side chip, e.g. "Shoulders". */
  pluralLabel?: string;
  label: string;
  items: string;
}

const norm = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

function parsePlanLine(text: string, catalog: Catalog): ParsedLine | null {
  const t = norm(text);
  const ex = /^exercises\s*:\s*(.*)$/i.exec(t);
  if (ex) return { kind: "exercises", label: "Exercises", items: ex[1].trim() };
  const m = /^(?:(left|right|bilateral)\s+)?(.+?)\s*:\s*(.*)$/i.exec(t);
  if (!m) return null;
  const sideRaw = m[1]?.toLowerCase();
  const side = sideRaw ? ((sideRaw[0].toUpperCase() + sideRaw.slice(1)) as "Left" | "Right" | "Bilateral") : undefined;
  const label = m[2].trim();
  const items = m[3].trim();
  const lower = label.toLowerCase();
  for (const r of catalog.regions) {
    if (r.name.toLowerCase() === lower) {
      if (side && !r.sided) return null;
      return { kind: "region", region: r, side, label: r.name, items };
    }
    if (r.sided && pluralizeRegionName(r.name).toLowerCase() === lower) {
      if (side && side !== "Bilateral") return null;
      return { kind: "region", region: r, side, pluralLabel: label, label: r.name, items };
    }
  }
  return null;
}

// ---- Rendering native lines --------------------------------------------------------

interface LineShape {
  runId: string;
  hasSideChip: boolean;
  sideChipText?: string;
  exercisesStyle: boolean;
}

function renderRegionLine(parsed: ParsedLine, shape: LineShape): string {
  const region = parsed.region!;
  const chip = (prompt: string, value: string) => renderMacroPromptSpan(shape.runId, prompt, value);
  const items = chip("treatments_performed", parsed.items);
  if (parsed.pluralLabel && !parsed.side) {
    return `<strong><u>${escapeHtml(parsed.pluralLabel)}:</u></strong>&nbsp;${items}`;
  }
  if (region.sided) {
    if (parsed.side === "Bilateral") {
      const plural = pluralizeRegionName(region.name);
      if (shape.hasSideChip || !parsed.pluralLabel) {
        return `<strong><u>${chip("left_right", "Bilateral")} ${escapeHtml(plural)}:</u></strong>&nbsp;${items}`;
      }
      return `<strong><u>${escapeHtml(plural)}:</u></strong>&nbsp;${items}`;
    }
    if (parsed.side) {
      return `<strong><u>${chip("left_right", parsed.side)} ${escapeHtml(region.name)}:</u></strong>&nbsp;${items}`;
    }
    // Sided region written without a side: keep the region's plain heading.
    return `<strong><u>${escapeHtml(region.name)}:</u></strong>&nbsp;${items}`;
  }
  return `<strong><u>${escapeHtml(region.name)}:</u></strong>&nbsp;${items}`;
}

function renderExercisesLine(parsed: ParsedLine, shape: LineShape): string {
  return `<u style="font-weight: bold;">Exercises:</u> ${renderMacroPromptSpan(shape.runId, "exercises_performed", parsed.items)}`;
}

function newRunId(): string {
  return `emr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function replaceSegmentNodes(seg: Segment, html: string): void {
  const doc = parseServerHtmlDocument(html);
  const fresh = Array.from(doc.body.childNodes) as Node[];
  const container = seg.container as unknown as { childNodes: Node[]; insertBefore(n: Node, ref: Node | null): Node; appendChild(n: Node): Node };
  if (seg.wholeContainer) {
    for (const c of [...container.childNodes]) (c as unknown as { remove(): void }).remove();
    for (const f of fresh) container.appendChild(f);
    return;
  }
  const first = seg.nodes[0] ?? null;
  const idx = first ? container.childNodes.indexOf(first) : -1;
  const next = idx >= 0 ? container.childNodes[idx + seg.nodes.length] ?? null : null;
  for (const n of seg.nodes) (n as unknown as { remove(): void }).remove();
  for (const f of fresh) {
    if (next) container.insertBefore(f, next);
    else container.appendChild(f);
  }
  seg.nodes = fresh;
}

// ---- Replacements ------------------------------------------------------------------

function normalizeForSearch(text: string, caseSensitive: boolean): string {
  const n = text.replace(/\u00a0/g, " ");
  return caseSensitive ? n : n.toLowerCase();
}

function findRanges(joined: string, find: string, caseSensitive: boolean, replaceAll: boolean) {
  const needle = normalizeForSearch(find, caseSensitive);
  const ranges: Array<{ start: number; end: number }> = [];
  if (!needle) return ranges;
  const haystack = normalizeForSearch(joined, caseSensitive);
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    ranges.push({ start: idx, end: idx + needle.length });
    from = idx + needle.length;
    if (!replaceAll) break;
  }
  return ranges;
}

function applyRangesToText(joined: string, ranges: Array<{ start: number; end: number }>, replace: string): string {
  let out = joined;
  for (let i = ranges.length - 1; i >= 0; i--) {
    out = out.slice(0, ranges[i].start) + replace + out.slice(ranges[i].end);
  }
  return out;
}

/** Same in-place text-node replacement as applyTextReplacementsToHtml. */
function replaceInTextNodes(texts: TextNodeLike[], ranges: Array<{ start: number; end: number }>, replace: string) {
  const offsets: Array<{ node: TextNodeLike; start: number; end: number }> = [];
  let pos = 0;
  for (const node of texts) {
    offsets.push({ node, start: pos, end: pos + node.data.length });
    pos += node.data.length;
  }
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
}

/** Which "slot" of the line a character range touches. */
function rangeCrossesChipBoundary(seg: Segment, range: { start: number; end: number }): boolean {
  const slots = new Set<string>();
  let pos = 0;
  for (const t of seg.texts) {
    const start = pos;
    const end = pos + t.data.length;
    pos = end;
    if (end <= range.start || start >= range.end) continue;
    // Ignore pure whitespace nodes between heading and chip.
    if (!t.data.replace(/[\s\u00a0]/g, "")) continue;
    const prompt = chipPromptId(t.parentElement);
    slots.add(prompt === null ? "text" : `chip:${prompt}`);
  }
  if (slots.size > 1) return true;
  // A match wholly inside the Left/Right chip that is not just a side word would corrupt it.
  return false;
}

function lineShape(seg: Segment, chips: ElementLike[]): LineShape {
  const side = chips.find((c) => promptOf(c) === "left_right");
  const any = chips[0];
  return {
    runId: any?.getAttribute("data-macro-run-id") || newRunId(),
    hasSideChip: Boolean(side),
    sideChipText: side ? norm(decodeText(side.innerHTML)) : undefined,
    exercisesStyle: chips.some((c) => promptOf(c) === "exercises_performed"),
  };
}

function isPlanChipLine(chips: ElementLike[]): boolean {
  return chips.some((c) => ["treatments_performed", "exercises_performed", "left_right"].includes(promptOf(c)));
}

/**
 * Chip-aware find & replace for a Plan section. Matches that stay inside one
 * chip (or outside chips) are replaced exactly as before. A match that spans
 * the region heading / Left-Right chip and the treatments chip rewrites the
 * whole line back into native NoteGoat chip HTML.
 */
export function applyPlanChipAwareReplacements(
  html: string,
  rules: ReadonlyArray<PlanChipRule>,
  library?: MacroLibraryConfig | null,
): PlanChipReplacementResult {
  if (!html || rules.length === 0) {
    return { html, changed: false, totalMatches: 0, perRuleMatches: rules.map(() => 0) };
  }
  const catalog = buildCatalog(library);
  const doc = parseServerHtmlDocument(html);
  const body = doc.body as unknown as ElementLike;
  const perRuleMatches: number[] = [];
  let totalMatches = 0;

  for (const rule of rules) {
    const caseSensitive = rule.case_sensitive !== false;
    const replaceAll = rule.replace_all !== false;
    let ruleMatches = 0;
    for (const seg of collectSegments(body)) {
      const joined = visibleText(seg);
      const ranges = findRanges(joined, rule.find, caseSensitive, replaceAll);
      if (!ranges.length) continue;
      ruleMatches += ranges.length;
      const chips = segmentChips(seg);
      const crosses = isPlanChipLine(chips) && ranges.some((r) => rangeCrossesChipBoundary(seg, r));
      if (!crosses) {
        replaceInTextNodes(seg.texts, ranges, rule.replace);
      } else {
        const desired = applyRangesToText(joined, ranges, rule.replace);
        rebuildLine(seg, chips, joined, desired, catalog);
      }
      if (!replaceAll) break;
    }
    perRuleMatches.push(ruleMatches);
    totalMatches += ruleMatches;
  }

  if (totalMatches === 0) return { html, changed: false, totalMatches: 0, perRuleMatches };
  const nextHtml = doc.body.innerHTML;
  return { html: nextHtml, changed: nextHtml !== html, totalMatches, perRuleMatches };
}

function rebuildLine(
  seg: Segment,
  chips: ElementLike[],
  before: string,
  desired: string,
  catalog: Catalog,
): void {
  const shape = lineShape(seg, chips);
  const beforeParsed = parsePlanLine(before, catalog);
  let parsed = parsePlanLine(desired, catalog);

  if (!parsed && beforeParsed) {
    // The replacement dropped the "Region:" heading: treat the result as the items.
    parsed = { ...beforeParsed, items: norm(desired) };
  }
  if (!parsed) {
    // Not a recognizable region line: fall back to putting the new text in the items chip.
    replaceInTextNodes(seg.texts, [], "");
    const itemsChip = chips.find((c) => ["treatments_performed", "exercises_performed"].includes(promptOf(c)));
    if (itemsChip) setChipText(itemsChip, norm(desired));
    return;
  }
  if (parsed.kind === "region" && beforeParsed?.kind === "region" && !parsed.side && beforeParsed.side && shape.hasSideChip) {
    // Side omitted in the new text: keep the existing Left/Right chip.
    parsed = { ...parsed, side: beforeParsed.side };
  }
  if (parsed.kind === "region" && parsed.region?.sided && !parsed.side && shape.sideChipText && /^(left|right|bilateral)$/i.test(shape.sideChipText)) {
    const s = shape.sideChipText.toLowerCase();
    parsed = { ...parsed, side: (s[0].toUpperCase() + s.slice(1)) as "Left" | "Right" | "Bilateral" };
  }
  if (parsed.kind === "region" && beforeParsed?.pluralLabel && !parsed.pluralLabel && !parsed.side) {
    parsed = { ...parsed, pluralLabel: beforeParsed.pluralLabel };
  }
  const html = parsed.kind === "exercises" ? renderExercisesLine(parsed, shape) : renderRegionLine(parsed, shape);
  replaceSegmentNodes(seg, html);
}

function setChipText(chip: ElementLike, value: string): void {
  const c = chip as unknown as { childNodes: Node[]; appendChild(n: Node): Node };
  for (const n of [...c.childNodes]) (n as unknown as { remove(): void }).remove();
  const doc = parseServerHtmlDocument(escapeHtml(value) || "&nbsp;");
  for (const n of Array.from(doc.body.childNodes) as Node[]) c.appendChild(n);
}

// ---- Section overrides -------------------------------------------------------------

interface RunIndex {
  runs: PlanRunLite[];
  used: Set<string>;
}

function runIdFromExisting(existingPlanHtml: string, parsed: ParsedLine): string | null {
  if (!existingPlanHtml) return null;
  const doc = parseServerHtmlDocument(existingPlanHtml);
  const body = doc.body as unknown as ElementLike;
  for (const seg of collectSegments(body)) {
    const chips = segmentChips(seg);
    if (!isPlanChipLine(chips)) continue;
    const p = parsePlanLine(visibleText(seg), buildCatalogForExisting);
    if (!p || p.kind !== parsed.kind) continue;
    if (p.kind === "region" && (p.label.toLowerCase() !== parsed.label.toLowerCase() || (p.side ?? "") !== (parsed.side ?? ""))) continue;
    const id = chips[0].getAttribute("data-macro-run-id");
    if (id) return id;
  }
  return null;
}

let buildCatalogForExisting: Catalog = buildCatalog(undefined);

function runIdFromMacroRuns(index: RunIndex, parsed: ParsedLine, catalog: Catalog): string | null {
  const wantName = parsed.kind === "exercises" ? (catalog.exercises?.buttonName ?? "Exercises") : parsed.region?.name ?? parsed.label;
  for (const run of index.runs) {
    if (run.section !== "plan" || index.used.has(run.id)) continue;
    const name = (run.macroName ?? "").trim().toLowerCase();
    if (name !== wantName.trim().toLowerCase()) continue;
    if (parsed.kind === "region" && parsed.side && run.generatedText) {
      const gen = norm(decodeText(run.generatedText)).toLowerCase();
      if (!gen.startsWith(parsed.side.toLowerCase())) continue;
    }
    return run.id;
  }
  return null;
}

/**
 * Rebuild a Plan section override into native NoteGoat Plan HTML with live
 * macro chips. Lines that already carry chips, and lines that are not Plan
 * region / Exercises lines, are kept exactly as written.
 */
export function rebuildPlanOverrideWithChips(
  overrideHtml: string,
  existingPlanHtml: string,
  library?: MacroLibraryConfig | null,
  macroRuns?: readonly PlanRunLite[] | null,
): string {
  if (!overrideHtml || !overrideHtml.trim()) return overrideHtml;
  const catalog = buildCatalog(library);
  buildCatalogForExisting = catalog;
  const looksLikeHtml = /<[a-z!/][^>]*>/i.test(overrideHtml);
  const source = looksLikeHtml
    ? overrideHtml
    : overrideHtml
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join("");

  const doc = parseServerHtmlDocument(source);
  const body = doc.body as unknown as ElementLike;
  const index: RunIndex = { runs: [...(macroRuns ?? [])], used: new Set() };
  let rebuiltAny = false;
  let inlineLines = false;

  for (const seg of collectSegments(body)) {
    const chips = segmentChips(seg);
    const text = visibleText(seg);
    const parsed = parsePlanLine(text, catalog);
    if (chips.length) {
      for (const c of chips) {
        const id = c.getAttribute("data-macro-run-id");
        if (id) index.used.add(id);
      }
      continue;
    }
    if (!parsed) continue;
    let runId = runIdFromExisting(existingPlanHtml, parsed);
    if (runId && index.used.has(runId)) runId = null;
    if (!runId) runId = runIdFromMacroRuns(index, parsed, catalog);
    if (!runId) runId = newRunId();
    index.used.add(runId);
    const shape: LineShape = {
      runId,
      hasSideChip: Boolean(parsed.side),
      exercisesStyle: parsed.kind === "exercises",
    };
    if (parsed.kind === "region" && parsed.side === "Bilateral") shape.hasSideChip = true;
    const html = parsed.kind === "exercises" ? renderExercisesLine(parsed, shape) : renderRegionLine(parsed, shape);
    if (!seg.wholeContainer && seg.container === body) inlineLines = true;
    replaceSegmentNodes(seg, html);
    rebuiltAny = true;
  }

  if (!rebuiltAny) return overrideHtml;
  let out = doc.body.innerHTML;
  if (!looksLikeHtml || inlineLines) out = normalizeEditorBlocks(out);
  return out;
}
