/**
 * G.O.A.T. — "Suggested from MRI" for joints (shoulder), pure, no I/O.
 *
 * The spinal engine (dx-suggest.ts) reads Cervical / Thoracic / Lumbar
 * sections only. An MRI that also covers a shoulder has its own section
 * ("Right Shoulder:" in the Imaging panel, "MRI RIGHT SHOULDER" in an uploaded
 * report). This reads those sections with JOINT_RULES (dx-suggest-map.ts) and
 * returns suggestions next to the spinal ones: `suggestMriDiagnoses`.
 *
 * Same promises as the spinal list: exact official descriptions, the line each
 * suggestion came from, negated / hedged wording never counts, nothing is
 * added unless the user clicks Add, and no AI. The side must come from the
 * report (a heading, the sentence) or the Imaging panel's side picker; with no
 * side the code is held back instead of guessing.
 */

import { plainText } from "@/lib/goat";
import { docUnits, isImagingReport, type GoatFile } from "@/lib/goat-docs";
import { levelsIn, regionsNamedIn, splitFindings } from "@/lib/goat-regions";
import { JOINT_RULES, excludes1, type DxCode, type JointRule, type Side } from "@/lib/dx-suggest-map";
import {
  positiveMatch,
  suggestDiagnosesDetailed,
  type DxEvidence,
  type DxHeldBack,
  type DxSourceText,
  type DxSuggestInput,
  type DxSuggestion,
} from "@/lib/dx-suggest";

/** A suggestion whose region may be a joint ("Right shoulder"), so `segment` is a plain label. */
export type MriSuggestion = Omit<DxSuggestion, "segment"> & { segment: string };

export interface MriDiagnoses {
  list: MriSuggestion[];
  heldBack: DxHeldBack[];
  /** Findings read from the MRI whose code is already on the patient (shown so a region never looks skipped). */
  covered: DxHeldBack[];
}

const raw = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const rx = (terms: string[]) => new RegExp(`(?<![A-Za-z])(?:${terms.join("|")})(?![A-Za-z])`, "gi");
const JOINT_RES = JOINT_RULES.map((rule) => ({ rule, re: rx(rule.terms) }));
const clausesOf = (text: string) => text.split(/(?<!\d)\.(?!\d)|;|\n/).map((s) => s.trim()).filter(Boolean);
const shortLine = (t: string) => {
  const s = t.replace(/\s+/g, " ").replace(/^\s*\(?\d{1,2}[.)]\s+/, "").trim();
  return s.length > 220 ? `${s.slice(0, 217).trimEnd()}…` : s;
};

/** Sides a piece of text names: one side, both ("bilateral"), or null when it names none / is ambiguous. */
export function sidesIn(text: string | null | undefined): Side[] | null {
  const t = (text ?? "").toLowerCase();
  if (!t) return null;
  if (/(?<![a-z])(?:bilateral|bilat|both|b\/l|bl)(?![a-z])/.test(t)) return ["R", "L"];
  const r = /(?<![a-z])(?:right|rt)(?![a-z])/.test(t);
  const l = /(?<![a-z])(?:left|lt)(?![a-z])/.test(t);
  if (r && l) return null;
  return r ? ["R"] : l ? ["L"] : null;
}

interface JointUnit {
  text: string;
  source: string;
  /** Heading / record side context ("Right Shoulder") — wins over a side word inside one sentence. */
  headingSides: Side[] | null;
  /** The Imaging panel's side picker for this record, or a side in the file name. */
  recordSides: Side[] | null;
}

const SHOULDER_WORDS = /(?<![A-Za-z])(?:supraspinatus|infraspinatus|subscapularis|teres minor|acromioclavicular|glenohumeral|humeral head|glenoid|labr(?:al|um)|acromion|subacromial|subdeltoid|rotator cuff)(?![A-Za-z])/i;
const isShoulderText = (text: string) => (regionsNamedIn(text).includes("Shoulder") || SHOULDER_WORDS.test(text)) && levelsIn(text).length === 0;

function lateralityOf(src: DxSourceText): Side[] | null {
  const v = src.laterality?.Shoulder;
  return v === "R" ? ["R"] : v === "L" ? ["L"] : v === "BL" ? ["R", "L"] : null;
}

function panelJointUnits(src: DxSourceText): JointUnit[] {
  const out: JointUnit[] = [];
  const recordSides = lateralityOf(src);
  const sections = splitFindings(plainText(src.text), src.regions ?? []);
  for (const s of sections) {
    const shoulderSection = s.region === "Shoulder";
    for (const item of s.items) {
      // A shoulder heading, or an unlabelled item that names the shoulder.
      if (!shoulderSection && !(s.region === null && isShoulderText(item))) continue;
      out.push({ text: item, source: src.source, headingSides: shoulderSection ? sidesIn(s.label) : null, recordSides });
    }
  }
  return out;
}

function fileJointUnits(file: GoatFile, kinds: Array<"MRI" | "CT" | "X-Ray">): JointUnit[] {
  if (file.status !== "read" || !file.pages?.length) return [];
  if (!isImagingReport(file, kinds)) return [];
  const units = docUnits(file);
  // Side(s) the report's shoulder headings / study lines name ("MRI RIGHT SHOULDER WITHOUT CONTRAST").
  const headSides = new Set<Side>();
  for (const u of units) {
    if ((u.heading || u.section === "boiler") && regionsNamedIn(u.text).includes("Shoulder")) for (const s of sidesIn(u.text) ?? []) headSides.add(s);
  }
  const fileSides = headSides.size ? [...headSides] : sidesIn(file.name.replace(/[_.-]+/g, " "));
  const out: JointUnit[] = [];
  let current: Side[] | null = null;
  for (const u of units) {
    if (u.heading) {
      if (regionsNamedIn(u.text).includes("Shoulder")) current = sidesIn(u.text) ?? current;
      else if (regionsNamedIn(u.text).length) current = null;
      continue;
    }
    if (u.section !== "findings" && u.section !== "impression") continue;
    if (!(u.region === "Shoulder" || isShoulderText(u.text))) continue;
    out.push({ text: u.text, source: `${file.name} (p. ${u.page})`, headingSides: current, recordSides: fileSides && fileSides.length === 1 ? fileSides : null });
  }
  return out;
}

interface Hit {
  rule: JointRule;
  side: Side;
  code: DxCode;
  evidence: DxEvidence;
}

interface JointRun {
  hits: Hit[];
  noSide: DxHeldBack[];
}

function readUnits(units: JointUnit[]): JointRun {
  const hits: Hit[] = [];
  const noSide: DxHeldBack[] = [];
  for (const unit of units) {
    for (const clause of clausesOf(unit.text)) {
      const matched = JOINT_RES.filter(({ re }) => {
        re.lastIndex = 0;
        return positiveMatch(clause, re);
      }).map((m) => m.rule);
      const ids = new Set(matched.map((r) => r.id));
      for (const rule of matched) {
        if (rule.supersededBy?.some((id) => ids.has(id))) continue;
        const evidence = { text: shortLine(unit.text), source: unit.source };
        const sides: Side[] | null = rule.noSide ? ["R"] : unit.headingSides ?? sidesIn(clause) ?? sidesIn(unit.text) ?? unit.recordSides;
        if (!sides) {
          const code = rule.codes.R?.[0]?.code.replace(/\d$/, "-") ?? "";
          noSide.push({
            code,
            description: rule.label,
            reason: `The side isn't stated ("${shortLine(unit.text).slice(0, 60)}"). Unspecified-side codes are often denied, so add the side to the findings (e.g. “Right Shoulder:”) or pick the code by hand.`,
          });
          continue;
        }
        for (const side of sides) {
          const code = rule.codes[side]?.[0];
          if (code) hits.push({ rule, side, code, evidence });
        }
      }
    }
  }
  return { hits, noSide };
}

const SIDE_WORD: Record<Side, string> = { R: "Right", L: "Left" };

/** Shoulder (joint) suggestions from the MRI text and uploaded MRI/CT reports. */
export function suggestJointDiagnoses(input: Pick<DxSuggestInput, "imaging" | "files" | "library" | "existing" | "fileKinds">): MriDiagnoses {
  const kinds = input.fileKinds ?? ["MRI", "CT"];
  const units = [...input.imaging.flatMap(panelJointUnits), ...(input.files ?? []).flatMap((f) => fileJointUnits(f, kinds))];
  const { hits, noSide } = readUnits(units);
  const lib = new Set(input.library.map((d) => raw(d.code)));
  const existing = new Set(input.existing.map((d) => raw(d.code)));
  const existingCodes = input.existing.map((d) => d.code);

  interface Acc {
    code: DxCode;
    side: Side;
    rule: JointRule;
    labels: Set<string>;
    evidence: DxEvidence[];
    others: DxCode[];
    notes: Set<string>;
    order: number;
  }
  const acc = new Map<string, Acc>();
  for (const h of hits) {
    const key = raw(h.code.code);
    let a = acc.get(key);
    if (!a) {
      a = { code: h.code, side: h.side, rule: h.rule, labels: new Set(), evidence: [], others: [], notes: new Set(), order: JOINT_RULES.indexOf(h.rule) };
      acc.set(key, a);
    }
    a.labels.add(h.rule.label);
    if (!a.evidence.some((e) => e.text === h.evidence.text)) a.evidence.push(h.evidence);
    for (const o of h.rule.others?.[h.side] ?? []) if (!a.others.some((x) => x.code === o.code)) a.others.push(o);
    if (h.rule.note) a.notes.add(h.rule.note);
    a.order = Math.min(a.order, JOINT_RULES.indexOf(h.rule));
  }

  const list: MriSuggestion[] = [];
  const heldBack: DxHeldBack[] = [];
  const covered: DxHeldBack[] = [];
  const sorted = [...acc.values()].sort((x, y) => x.order - y.order || (x.side === y.side ? 0 : x.side === "R" ? -1 : 1));
  for (const a of sorted) {
    const key = raw(a.code.code);
    const description = a.code.description;
    if (existing.has(key)) {
      covered.push({ code: a.code.code, description, reason: "Already on this patient." });
      continue;
    }
    // Another form of the same finding is on the patient (e.g. a partial tear code when the report says full-thickness).
    const relatedCodes = (a.rule.relatedRules ?? []).flatMap((id) => JOINT_RULES.find((r) => r.id === id)?.codes[a.side] ?? []);
    const related = relatedCodes.find((rc) => existing.has(raw(rc.code)));
    if (related) {
      covered.push({ code: a.code.code, description, reason: `${related.code} is already on this patient for the same finding.` });
      continue;
    }
    const onPatient = existingCodes.map((c) => ({ c, note: excludes1(a.code.code, c) })).find((x) => x.note);
    if (onPatient) {
      heldBack.push({ code: a.code.code, description, reason: `${onPatient.note}: ${onPatient.c} is already on the patient.` });
      continue;
    }
    const withOther = list.map((o) => ({ o, note: excludes1(a.code.code, o.code) })).find((x) => x.note);
    if (withOther) {
      heldBack.push({ code: a.code.code, description, reason: `${withOther.note}: ${withOther.o.code} is suggested instead.` });
      continue;
    }
    const segment = a.rule.noSide ? "Shoulder" : `${SIDE_WORD[a.side]} shoulder`;
    list.push({
      code: a.code.code,
      description,
      segment,
      labels: [...a.labels],
      evidence: a.evidence,
      inLibrary: lib.has(key),
      others: a.others.filter((o) => !existing.has(raw(o.code))),
      why: a.rule.noSide ? a.rule.why : `${a.rule.why} Side (${SIDE_WORD[a.side].toLowerCase()}) comes from the report.`,
      note: [...a.notes].join(" ") || undefined,
    });
  }
  // Findings with no side (one entry per rule + line).
  const seen = new Set<string>();
  for (const h of noSide) {
    const k = `${h.description}|${h.reason}`;
    if (!seen.has(k)) {
      seen.add(k);
      heldBack.push(h);
    }
  }
  return { list, heldBack, covered };
}

/**
 * Everything "Suggested from MRI": the spinal suggestions (cervical, thoracic,
 * lumbar — every region the MRI covers) followed by the shoulder ones.
 */
export function suggestMriDiagnoses(input: DxSuggestInput): MriDiagnoses {
  const spine = suggestDiagnosesDetailed(input);
  // A custom rule list means a different report type (X-ray); joints are MRI-only here.
  if (input.rules) return { list: spine.list, heldBack: spine.heldBack, covered: spine.covered };
  const joints = suggestJointDiagnoses(input);
  const have = new Set(spine.list.map((s) => raw(s.code)));
  return {
    list: [...spine.list, ...joints.list.filter((s) => !have.has(raw(s.code)))],
    heldBack: [...spine.heldBack, ...joints.heldBack],
    covered: [...spine.covered, ...joints.covered],
  };
}
