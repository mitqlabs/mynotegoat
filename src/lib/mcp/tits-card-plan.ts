/**
 * The Re-Exam / Discharge pop-up card plan, built by T.I.T.S. so G.O.A.T.+
 * never writes its own choices. Every option is a live macro choice (or a 5°
 * ROM step), already filtered by Mike's card rules. Pure, zero I/O.
 */
import { extractObjectiveRom, extractObjectiveOrthopedic } from "@/lib/encounter-copy-forward";
import type { MacroLibraryConfig } from "@/lib/macro-templates";
import type { MacroChoiceField, MacroChoiceRegion, MacroChoicesCatalog } from "@/lib/mcp/macro-choices";
import { RESOLVED_VALUE } from "@/lib/subjective-resolved";
import { improvingRomOptions } from "@/lib/tits-rom-progression";
import { noteTitsRule } from "@/lib/tits-rule-hits";

export const CARD_MAX_QUESTIONS = 8;
const DID_NOT_PERFORM = /did\s+not\s+perform/i;
const NO_CHANGE = /^\s*no\s+change\s*$/i;
const CARRY_FORWARD = /^(?:provocative|palliative)/i;

export interface PromptWrite {
  section: "subjective" | "objective" | "plan";
  region: string;
  prompt_id: string;
  run_id?: string;
  to: string;
}

export interface CardOption {
  label: string;
  /** prompt_updates to send when this option is tapped (combined Pain & Frequency). */
  prompt_updates?: PromptWrite[];
}

export interface CardQuestion {
  rule: string;
  section: "subjective" | "objective" | "plan";
  region: string;
  prompt: string;
  /** "remove" = tapped items are dropped; everything else stays. Skip always means no change. */
  mode: "choose" | "remove";
  multi_select: boolean;
  options: CardOption[];
  previous?: string;
  /** How to send the answer back. */
  apply?: { prompt_id?: string; run_id?: string; rom?: { region: string; movement: string } };
  /** Drop this question if the named complaint's Pain was just answered Resolved. */
  skip_if_resolved?: string;
}

export interface Card {
  card: number;
  section: "subjective" | "objective" | "plan";
  regions: string[];
  questions: CardQuestion[];
}

export interface RomAutoValue {
  region: string;
  movement: string;
  degrees: number;
}

export interface CardPlan {
  max_questions_per_card: number;
  cards: Card[];
  /** ROM-02: send as rom_updates; these movements have no card. */
  auto_rom_updates: RomAutoValue[];
  left_out: { resolved_complaints: string[]; did_not_perform: string[]; intermittent_frequency: string[] };
}

const key = (v: string) => v.toLowerCase().replace(/\b(spine|foot)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const text = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim();
const plain = (labels: string[]): CardOption[] => labels.map((label) => ({ label }));
const live = (field: MacroChoiceField) => field.options.filter((o) => !NO_CHANGE.test(o));

/** CARD-04: a single-select never re-offers the current value (Skip keeps it). */
function remaining(field: MacroChoiceField): string[] {
  const current = text(field.current).toLowerCase();
  return live(field).filter((o) => field.multi_select || o.trim().toLowerCase() !== current);
}

function currentItems(field: MacroChoiceField): string[] {
  const list = Array.isArray(field.current) ? field.current : field.current ? [field.current] : [];
  return list.map((s) => s.trim()).filter((s) => s && !RESOLVED_VALUE.test(s) && !DID_NOT_PERFORM.test(s));
}

/** "Cervical" + "Cervical Muscle Tenderness" reads once. */
function promptName(region: string, label: string): string {
  const clean = label.replace(/:\s*$/, "");
  const part = region.replace(/^(?:left|right|bilateral)\s+/i, "");
  return clean.toLowerCase().startsWith(part.toLowerCase() + " ") ? `${region} ${clean.slice(part.length + 1)}` : `${region} ${clean}`;
}

function choiceQuestion(rule: string, section: CardQuestion["section"], region: string, field: MacroChoiceField): CardQuestion | null {
  const remove = field.multi_select && (field.kind === "musculature" || CARRY_FORWARD.test(field.label) || CARRY_FORWARD.test(field.id));
  const items = remove ? currentItems(field) : remaining(field);
  if (!items.length) return null;
  const previous = text(field.current);
  return {
    rule: remove ? (field.kind === "musculature" ? "MUSC-01" : "SUBJ-05") : rule,
    section,
    region,
    prompt: `${promptName(region, field.label)}${remove ? " (tap any to REMOVE)" : ""} — was: ${previous || "(blank)"}`,
    mode: remove ? "remove" : "choose",
    multi_select: field.multi_select,
    options: plain(items),
    ...(previous ? { previous } : {}),
    apply: { prompt_id: field.id, ...(field.run_id ? { run_id: field.run_id } : {}) },
  };
}

/** SUBJ-01 / SUBJ-02: 3 steps down, Constant first then Intermittent; Intermittent stays Intermittent. */
function painQuestion(region: MacroChoiceRegion, pain: MacroChoiceField, frequency: MacroChoiceField | undefined): CardQuestion | null {
  const previous = Number.parseInt(text(pain.current), 10);
  const options = live(pain);
  const steps = Number.isFinite(previous)
    ? [previous - 1, previous - 2, previous - 3].map(String).filter((v) => options.includes(v))
    : options;
  const now = text(frequency?.current);
  const frequencies = frequency
    ? ["Constant", "Intermittent"]
        .filter((f) => !(f === "Constant" && /intermittent/i.test(now)))
        .map((f) => frequency.options.find((o) => o.toLowerCase() === f.toLowerCase()))
        .filter((f): f is string => Boolean(f))
    : [];
  const write = (field: MacroChoiceField, to: string): PromptWrite => ({ section: "subjective", region: region.region, prompt_id: field.id, ...(field.run_id ? { run_id: field.run_id } : {}), to });
  const cards: CardOption[] = frequencies.length
    ? frequencies.flatMap((f) => steps.map((s) => ({ label: `${s} ${f}`, prompt_updates: [write(pain, s), write(frequency!, f)] })))
    : steps.map((s) => ({ label: s, prompt_updates: [write(pain, s)] }));
  const resolved = options.find((o) => RESOLVED_VALUE.test(o));
  if (resolved) cards.push({ label: resolved, prompt_updates: [write(pain, resolved)] });
  if (!cards.length) return null;
  const was = `${text(pain.current)}/10${now ? " " + now : ""}`;
  return {
    rule: "SUBJ-01",
    section: "subjective",
    region: region.region,
    prompt: `${region.region} Pain${frequency ? " & Frequency" : ""} — was: ${was}`,
    mode: "choose",
    multi_select: false,
    options: cards,
    previous: was,
  };
}

/** CARD-05: whole groups stay together, at most 8 questions per card. */
export function packCards(groups: Array<{ region: string; questions: CardQuestion[] }>, section: Card["section"]): Array<Omit<Card, "card">> {
  const cards: Array<Omit<Card, "card">> = [];
  let open: Omit<Card, "card"> | null = null;
  for (const group of groups) {
    for (let i = 0; i < group.questions.length; i += CARD_MAX_QUESTIONS) {
      const chunk = group.questions.slice(i, i + CARD_MAX_QUESTIONS);
      if (!open || open.questions.length + chunk.length > CARD_MAX_QUESTIONS) {
        open = { section, regions: [], questions: [] };
        cards.push(open);
      }
      if (!open.regions.includes(group.region)) open.regions.push(group.region);
      open.questions.push(...chunk);
    }
  }
  return cards;
}

/** ORTHO-01: tests whose latest earlier answer is Did Not Perform. `history` is oldest first. */
export function didNotPerformTests(history: readonly MacroChoicesCatalog[]): Set<string> {
  const latest = new Map<string, string>();
  for (const catalog of history) {
    for (const region of catalog.regions) {
      if (region.section !== "objective") continue;
      for (const field of region.fields) {
        const value = text(field.current);
        if (value) latest.set(key(region.region) + "|" + field.id, value);
      }
    }
  }
  return new Set([...latest].filter(([, v]) => DID_NOT_PERFORM.test(v)).map(([k]) => k));
}

function planFrequencyQuestion(library: MacroLibraryConfig, previousPlan: string): CardQuestion | null {
  for (const t of library.templates ?? []) {
    if (t.section !== "plan" || t.active === false) continue;
    const q = (t.questions ?? []).find((x) => {
      const o = (x.options ?? []).map((v) => v.replace(/\s+/g, ""));
      return o.includes("1-2") && o.includes("2-3");
    });
    if (!q) continue;
    return {
      rule: "EXAM-06",
      section: "plan",
      region: "Plan",
      prompt: `Re-Exam Plan ${q.label}${previousPlan ? " — was: " + previousPlan : ""}`,
      mode: "choose",
      multi_select: false,
      options: plain(q.options ?? []),
      apply: { prompt_id: q.id },
    };
  }
  return null;
}

export function buildReExamCardPlan(input: {
  /** Catalog of the exam being copied from (previous values), without fallback regions. */
  previous: MacroChoicesCatalog;
  previousObjectiveHtml: string;
  /** Catalogs of every earlier exam, oldest first (ORTHO-01). */
  history: readonly MacroChoicesCatalog[];
  /** Orthopedic tests of the Initial Exam, to catch tests missing from the latest exam. */
  initial?: MacroChoicesCatalog | null;
  visitKind: "re_exam" | "discharge";
  library: MacroLibraryConfig;
  /** ROM-02 values for this exam, one per targeted movement. */
  autoRom?: readonly RomAutoValue[];
}): CardPlan {
  const left = { resolved_complaints: [] as string[], did_not_perform: [] as string[], intermittent_frequency: [] as string[] };
  const gates: Array<{ region: string; questions: CardQuestion[] }> = [];
  const details: Array<{ region: string; questions: CardQuestion[] }> = [];

  for (const region of input.previous.regions.filter((r) => r.section === "subjective")) {
    const pain = region.fields.find((f) => f.id === "pain_scale" || /^pain\b/i.test(f.label));
    const frequency = region.fields.find((f) => /frequency/i.test(f.id));
    if (pain && RESOLVED_VALUE.test(text(pain.current))) {
      left.resolved_complaints.push(region.region);
      noteTitsRule("SUBJ-03");
      continue;
    }
    const gate = pain ? painQuestion(region, pain, frequency) : null;
    if (gate) gates.push({ region: region.region, questions: [gate] });
    if (frequency && /intermittent/i.test(text(frequency.current))) {
      left.intermittent_frequency.push(region.region);
      noteTitsRule("SUBJ-02");
    }
    const questions: CardQuestion[] = [];
    for (const field of region.fields) {
      if (field === pain) continue;
      if (field === frequency && (pain || /intermittent/i.test(text(field.current)))) continue;
      const q = choiceQuestion("SUBJ-04", "subjective", region.region, field);
      if (q) questions.push({ ...q, ...(pain ? { skip_if_resolved: region.region } : {}) });
    }
    if (questions.length) details.push({ region: region.region, questions });
  }

  // ---- Objective: region by region, ROM then Orthopedic Tests then Musculature ----
  const dnp = didNotPerformTests(input.history);
  const objective = new Map<string, { region: string; rom: CardQuestion[]; ortho: CardQuestion[]; musc: CardQuestion[]; other: CardQuestion[] }>();
  const bucket = (name: string) => {
    let b = objective.get(key(name));
    if (!b) {
      b = { region: name, rom: [], ortho: [], musc: [], other: [] };
      objective.set(key(name), b);
    }
    return b;
  };

  // Card order follows the note: Cervical, Thoracic, Lumbar, then extremities.
  for (const region of input.previous.regions) if (region.section === "objective") bucket(region.region);

  const auto = input.autoRom ?? [];
  for (const rom of extractObjectiveRom(input.previousObjectiveHtml)) {
    for (const m of rom.measures) {
      if (auto.some((a) => key(a.region) === key(rom.region) && key(a.movement) === key(m.movement))) continue;
      if (typeof m.degrees !== "number" || typeof m.normal !== "number") continue;
      const options = improvingRomOptions(m.degrees, m.normal);
      if (!options.length) continue;
      const movement = m.movement.replace(/\b[a-z]/g, (c) => c.toUpperCase());
      const was = `${m.degrees}/${m.normal}°`;
      bucket(rom.region).rom.push({
        rule: "ROM-01",
        section: "objective",
        region: rom.region,
        prompt: `${rom.region} ${movement} — Prev: ${was}`,
        mode: "choose",
        multi_select: false,
        options: plain(options.map((v) => `${v}°${v === m.normal ? " (WNL)" : ""}`)),
        previous: was,
        apply: { rom: { region: rom.region, movement: m.movement } },
      });
    }
  }

  const seen = new Set<string>();
  const addField = (region: MacroChoiceRegion, field: MacroChoiceField) => {
    if (field.kind === "rom" || field.kind === "side" || field.kind === "history") return;
    const id = key(region.region) + "|" + field.id;
    if (seen.has(id)) return;
    seen.add(id);
    const isTest = field.kind === "orthopedic" || field.options.some((o) => DID_NOT_PERFORM.test(o));
    if (isTest && dnp.has(id)) {
      left.did_not_perform.push(`${region.region} ${field.label}`);
      noteTitsRule("ORTHO-01");
      return;
    }
    const rule = isTest ? "ORTHO-01" : "CARD-01";
    const q = choiceQuestion(rule, "objective", region.region, field);
    if (!q) return;
    const b = bucket(region.region);
    (isTest ? b.ortho : field.kind === "musculature" ? b.musc : b.other).push(q);
  };
  for (const region of input.previous.regions) if (region.section === "objective") for (const f of region.fields) addField(region, f);
  // Every Initial Exam test stays on the card even if the latest exam no longer lists it.
  for (const region of input.initial?.regions ?? []) {
    if (region.section === "objective") for (const f of region.fields) if (f.kind === "orthopedic") addField(region, f);
  }

  const objectiveGroups = [...objective.values()]
    .map((b) => ({ region: b.region, questions: [...b.rom, ...b.ortho, ...b.musc, ...b.other] }))
    .filter((g) => g.questions.length);

  const cards: Array<Omit<Card, "card">> = [
    ...packCards(gates, "subjective"),
    ...packCards(details, "subjective"),
    ...packCards(objectiveGroups, "objective"),
  ];
  if (input.visitKind === "re_exam") {
    const freq = planFrequencyQuestion(input.library, "");
    if (freq) {
      const last = cards.at(-1);
      if (last && last.section === "objective" && last.questions.length < CARD_MAX_QUESTIONS) last.questions.push(freq);
      else cards.push({ section: "plan", regions: ["Plan"], questions: [freq] });
      noteTitsRule("EXAM-06");
    }
  }

  const asked = cards.flatMap((c) => c.questions);
  if (cards.length) noteTitsRule("CARD-01", "CARD-02", "CARD-03", "CARD-04", "CARD-05");
  for (const rule of new Set(asked.map((q) => q.rule))) noteTitsRule(rule);
  if (extractObjectiveOrthopedic(input.previousObjectiveHtml).length) noteTitsRule("ORTHO-01");

  return {
    max_questions_per_card: CARD_MAX_QUESTIONS,
    cards: cards.map((c, i) => ({ card: i + 1, ...c })),
    auto_rom_updates: [...auto],
    left_out: left,
  };
}
