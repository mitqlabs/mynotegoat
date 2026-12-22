/**
 * Pure clinical rules engine for G.O.A.T.+ diagnosis code suggestions & ordering.
 * No I/O, no Supabase, no localStorage — 100% unit-testable.
 *
 * Implements Mike's NoteGoat diagnosis code workflow rules:
 *   1. Vehicle / MVA role code FIRST (position #1): Driver -> V43.52XA, Passenger -> V43.62XA.
 *   2. Headaches SECOND (position #2): G44.309.
 *   3. Chief Complaints -> dynamically match the office's saved Diagnosis Bundles
 *      (Cervical, Thoracic, Lumbar, Right/Left Shoulder, Right/Left Knee, Right/Left Elbow, etc.)
 *      with source "Bundle: <bundle name>".
 *   4. MRI Findings (non-negated, clause-level negation check):
 *      - Cervical stenosis -> M99.51
 *      - Cervical herniation/bulge/protrusion/extrusion -> M50.10, M50.20
 *      - C7-T1 herniation/bulge/protrusion/extrusion -> M50.93
 *      - Lumbar stenosis -> M99.53
 *      - Lumbar herniation/bulge/protrusion/extrusion -> M51.16, M51.17
 *      Grouped right with that region's bundle codes.
 *   5. Unbundled Chief Complaint regions (e.g. Left/Right Ankle/Foot, Hip, Wrist/Hand):
 *      single best matching code from the office's saved code list with source "Diagnosis Macro",
 *      plus an entry in unbundled_regions.
 *   6. Specialist Report PDFs: extract valid ICD-10 codes (filtering false positives) as
 *      specialist_report_suggestions — never auto-added unless explicitly passed in include_codes.
 *   7. Deduplicate by diagnosisCodeKey; NEVER remove any existing diagnosis code on the patient.
 */

import type { BillingMacroLibraryConfig, DiagnosisBundle, DiagnosisMacro } from "@/lib/billing-macros";
import { plainText } from "@/lib/goat";
import { diagnosisCodeKey, type PatientDiagnosisEntry } from "@/lib/patient-diagnoses";
import { sortBundleDiagnosisIdsSThenM } from "@/lib/diagnosis-code-sort";
import { sortDiagnosisCodes } from "@/lib/mcp/diagnosis-order";

export type MvaRole = "driver" | "passenger";

export type CanonicalRegionKey =
  | "headache"
  | "cervical"
  | "thoracic"
  | "lumbar"
  | "shoulder"
  | "elbow"
  | "wrist_hand"
  | "hip"
  | "knee"
  | "ankle_foot";

export type Laterality = "right" | "left" | "unspecified";

export interface ParsedComplaintRegion {
  region: CanonicalRegionKey;
  laterality: Laterality;
  label: string;
  rawComplaint: string;
}

export interface MvaRoleDetection {
  role: MvaRole;
  code: "V43.52XA" | "V43.62XA";
  source: string;
  quote: string;
}

export interface ImagingReferralInput {
  regions?: string[];
  lateralityByRegion?: Record<string, string>;
  findings?: string;
  modalityLabel?: string;
  study?: string;
  center?: string;
  sentDate?: string;
}

export interface EncounterTextInput {
  id?: string;
  encounterDate?: string;
  appointmentType?: string;
  subjective?: string;
  objective?: string;
  assessment?: string;
  plan?: string;
  macroAnswers?: string[];
}

export interface RegionMriAnalysis {
  hasFindings: boolean;
  stenosis: boolean;
  stenosisQuotes: string[];
  discHerniationOrBulge: boolean;
  discQuotes: string[];
  c7t1DiscHerniationOrBulge: boolean;
  c7t1Quotes: string[];
}

export interface ImagingAnalysis {
  cervical: RegionMriAnalysis;
  lumbar: RegionMriAnalysis;
  regionsWithFindings: string[];
}

export interface ProposedDiagnosisAddition {
  code: string;
  description: string;
  source: string;
  reason: string;
  group: string;
}

export interface FinalOrderDiagnosisItem {
  code: string;
  description: string;
  source: string;
  status: "existing" | "added";
  group: string;
}

export interface UnbundledRegionNote {
  region: string;
  complaint: string;
  fallback_code: string | null;
  fallback_description: string | null;
  note: string;
}

export interface SpecialistIcdSuggestion {
  code: string;
  description: string;
  snippet: string;
  source_file: string;
  already_on_patient: boolean;
  already_proposed: boolean;
}

export interface DiagnosisProposalInput {
  billingLibrary: BillingMacroLibraryConfig;
  existingDiagnoses: PatientDiagnosisEntry[];
  encounters: EncounterTextInput[];
  chiefComplaints: string[];
  mriReferrals?: ImagingReferralInput[];
  xrayReferrals?: ImagingReferralInput[];
  specialistDocuments?: Array<{ fileName: string; text: string }>;
  includeCodes?: Array<string | { code: string; description?: string; source?: string }>;
  excludeCodes?: string[];
}

export interface DiagnosisProposalResult {
  existing_diagnoses: PatientDiagnosisEntry[];
  proposed_additions: ProposedDiagnosisAddition[];
  proposed_final_order: FinalOrderDiagnosisItem[];
  specialist_report_suggestions: SpecialistIcdSuggestion[];
  unbundled_regions: UnbundledRegionNote[];
  detected_inputs: {
    mva_role: MvaRoleDetection | null;
    chief_complaints: string[];
    parsed_regions: ParsedComplaintRegion[];
    mri_analysis: ImagingAnalysis;
  };
}

// ---- Canonical ICD-10 Fallback Descriptions --------------------------------

const CANONICAL_DESCRIPTIONS: Record<string, string> = {
  "V43.52XA": "Car driver injured in collision with other type car in traffic accident, initial encounter",
  "V43.62XA": "Car passenger injured in collision with other type car in traffic accident, initial encounter",
  "G44.309": "Post-traumatic headache, unspecified, not intractable",
  "M99.51": "Intervertebral disc stenosis of neural canal of cervical region",
  "M50.10": "Cervical disc disorder with radiculopathy, unspecified cervical region",
  "M50.20": "Other cervical disc displacement, unspecified cervical region",
  "M50.93": "Cervical disc disorder, unspecified, cervicothoracic region",
  "M99.53": "Intervertebral disc stenosis of neural canal of lumbar region",
  "M51.16": "Intervertebral disc disorders with radiculopathy, lumbar region",
  "M51.17": "Intervertebral disc disorders with radiculopathy, lumbosacral region",
  // Common single-code fallbacks for unbundled regions
  "M25.571": "Pain in right ankle and joints of right foot",
  "M25.572": "Pain in left ankle and joints of left foot",
  "M25.579": "Pain in unspecified ankle and joints of unspecified foot",
  "M25.551": "Pain in right hip",
  "M25.552": "Pain in left hip",
  "M25.559": "Pain in unspecified hip",
  "M25.531": "Pain in right wrist",
  "M25.532": "Pain in left wrist",
  "M25.539": "Pain in unspecified wrist",
  "M25.511": "Pain in right shoulder",
  "M25.512": "Pain in left shoulder",
  "M25.519": "Pain in unspecified shoulder",
  "M25.521": "Pain in right elbow",
  "M25.522": "Pain in left elbow",
  "M25.529": "Pain in unspecified elbow",
  "M25.561": "Pain in right knee",
  "M25.562": "Pain in left knee",
  "M25.569": "Pain in unspecified knee",
};

const VEHICLE_CODE_KEYS = new Set([diagnosisCodeKey("V43.52XA"), diagnosisCodeKey("V43.62XA")]);
const HEADACHE_CODE_KEY = diagnosisCodeKey("G44.309");

function buildDiagnosisLookup(library: BillingMacroLibraryConfig): Map<string, DiagnosisMacro> {
  const byKey = new Map<string, DiagnosisMacro>();
  for (const dx of library.diagnoses) {
    if (!dx.active) continue;
    const key = diagnosisCodeKey(dx.code);
    if (key && !byKey.has(key)) byKey.set(key, dx);
  }
  // Second pass including inactive entries as fallback if an active one didn't exist.
  for (const dx of library.diagnoses) {
    const key = diagnosisCodeKey(dx.code);
    if (key && !byKey.has(key)) byKey.set(key, dx);
  }
  return byKey;
}

function resolveDescription(code: string, lookup: Map<string, DiagnosisMacro>, customDesc?: string): string {
  const trimmed = customDesc?.trim();
  if (trimmed) return trimmed;
  const fromOffice = lookup.get(diagnosisCodeKey(code));
  if (fromOffice?.description) return fromOffice.description;
  return CANONICAL_DESCRIPTIONS[code.toUpperCase()] ?? code.toUpperCase();
}

// ---- 1. Vehicle / MVA Role Detection (aligned with src/lib/goat-mva.ts) ----

const OTHER_PERSON =
  /\b(?:husband|wife|spouse|son|daughter|mother|mom|father|dad|friend|boyfriend|girlfriend|fianc[eé]e?|partner|brother|sister|cousin|aunt|uncle|grandmother|grandfather|co-?worker|coworker|boss|uber|lyft|taxi|other|another|at-?fault|opposing|third|tortfeasor|defendant)\b[^.;\n]{0,25}$/i;

const POSITION = "(?:(?:front|rear|back|middle|center|centre|right|left|rr|rl|fr|fl)[\\s-]*){0,3}(?:seat(?:ed)?\\s+)?";

const DRIVER_PATTERNS: RegExp[] = [
  /\b(?:was|were|is|as|being|restrained|unrestrained|belted)\s+(?:the\s+|a\s+)?driver\b(?!['’]?s?\s+(?:side|door|window|seat\s+(?:was|got)))/gi,
  /\b(?:was|were)\s+driving\b|\bwhile\s+(?:she|he|they|patient|pt|the patient)\s+(?:was|were)\s+driving\b/gi,
  /\b(?:seated|sitting|sat)\s+(?:in\s+)?(?:the\s+)?driver['’]?s?\s+seat\b/gi,
  /\b(?:seated|seat(?:ing)? position|position(?: in (?:the )?vehicle)?|driver or passenger|role|patient(?:\s+role)?)\s*\??\s*[:\-–]?\s*driver\b(?!['’]?s?\s+side)/gi,
  /(?:\[\s*[x✓✔]\s*\]|\(\s*[x✓✔]\s*\)|[☒☑✓✔])\s*driver\b|\bdriver\s*[:\-–]\s*(?:yes|y|x|self|patient|pt)\b/gi,
  // NoteGoat Initial Exam Objective shorthand: standalone "DRIVER" or "Patient: DRIVER"
  /(?:^|[\n,;:]\s*)(?:the\s+)?driver\b(?!['’]?s?\s+(?:side|door|window|seat|license|licence))/gim,
];

const PASSENGER_PATTERNS: RegExp[] = [
  new RegExp(`\\b(?:was|were|is|as|being|restrained|unrestrained|belted)\\s+(?:the\\s+|a\\s+)?(${POSITION})passenger\\b(?!['’]?s?\\s+(?:side|door|window))`, "gi"),
  new RegExp(`\\b(?:seated|sitting|sat)\\s+(?:in\\s+)?(?:the\\s+)?(${POSITION})(?:passenger\\s+seat|seat)\\b`, "gi"),
  new RegExp(`\\b(?:seated|seat(?:ing)? position|position(?: in (?:the )?vehicle)?|driver or passenger|role|patient(?:\\s+role)?)\\s*\\??\\s*[:\\-–]?\\s*(${POSITION})passenger\\b(?!['’]?s?\\s+side)`, "gi"),
  new RegExp(`(?:\\[\\s*[x✓✔]\\s*\\]|\\(\\s*[x✓✔]\\s*\\)|[☒☑✓✔])\\s*(${POSITION})passenger\\b|\\bpassenger\\s*[:\\-–]\\s*(?:yes|y|x|self|patient|pt)\\b`, "gi"),
  new RegExp(`(?:^|[\\n,;:]\\s*)(?:the\\s+)?(${POSITION})passenger\\b(?!['’]?s?\\s+(?:side|door|window|seat\\s+(?:was|got)))`, "gim"),
];

function quoteAround(text: string, index: number, length: number): string {
  const start = Math.max(text.lastIndexOf(".", index - 1), text.lastIndexOf("\n", index - 1), text.lastIndexOf(";", index - 1)) + 1;
  const ends = [text.indexOf(".", index + length), text.indexOf("\n", index + length), text.indexOf(";", index + length)].filter((i) => i >= 0);
  const end = ends.length ? Math.min(...ends) + 1 : text.length;
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 180);
}

function scanTextForRole(text: string, source: string): MvaRoleDetection | null {
  if (!text.trim()) return null;
  for (const re of DRIVER_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const before = text.slice(Math.max(0, m.index - 45), m.index);
      if (OTHER_PERSON.test(before)) continue;
      // Avoid "not the driver"
      if (/\b(?:not|no|never|wasn't|weren't)\s+(?:the\s+|a\s+)?$/i.test(before)) continue;
      return {
        role: "driver",
        code: "V43.52XA",
        source,
        quote: quoteAround(text, m.index, m[0].length),
      };
    }
  }
  for (const re of PASSENGER_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const before = text.slice(Math.max(0, m.index - 45), m.index);
      if (OTHER_PERSON.test(before)) continue;
      if (/\b(?:not|no|never|wasn't|weren't)\s+(?:the\s+|a\s+)?$/i.test(before)) continue;
      return {
        role: "passenger",
        code: "V43.62XA",
        source,
        quote: quoteAround(text, m.index, m[0].length),
      };
    }
  }
  return null;
}

export function detectMvaRoleFromEncounters(encounters: EncounterTextInput[]): MvaRoleDetection | null {
  // Prioritize Initial Exam Objective first (per Mike's rule: "if patient is listed as DRIVER in objective"),
  // then Initial Exam Subjective + macro answers, then other encounters' Objective/Subjective.
  const sorted = [...encounters].sort((a, b) => {
    const aInit = /initial|new patient|eval/i.test(a.appointmentType ?? "") ? 0 : 1;
    const bInit = /initial|new patient|eval/i.test(b.appointmentType ?? "") ? 0 : 1;
    if (aInit !== bInit) return aInit - bInit;
    return (a.encounterDate ?? "").localeCompare(b.encounterDate ?? "");
  });

  const candidates: Array<{ text: string; source: string }> = [];
  for (const enc of sorted) {
    const label = `${enc.appointmentType || "Encounter"}${enc.encounterDate ? ` (${enc.encounterDate})` : ""}`;
    if (enc.objective?.trim()) {
      candidates.push({ text: plainText(enc.objective), source: `${label} · Objective` });
    }
  }
  for (const enc of sorted) {
    const label = `${enc.appointmentType || "Encounter"}${enc.encounterDate ? ` (${enc.encounterDate})` : ""}`;
    if (enc.macroAnswers?.length) {
      for (const ans of enc.macroAnswers) {
        if (/^(?:driver|(?:front|rear|back)?[\w\s-]*passenger)$/i.test(ans.trim())) {
          candidates.push({ text: `Seated: ${ans.trim()}`, source: `${label} · Macro Answer` });
        }
      }
    }
    if (enc.subjective?.trim()) {
      candidates.push({ text: plainText(enc.subjective), source: `${label} · Subjective` });
    }
  }

  for (const c of candidates) {
    const hit = scanTextForRole(c.text, c.source);
    if (hit) return hit;
  }
  return null;
}

// ---- 2. Chief Complaints Parsing -------------------------------------------

function detectLateralities(text: string): Laterality[] {
  const lower = text.toLowerCase();
  if (/\b(?:bilateral|both|b\/l|r\s*&\s*l|l\s*&\s*r|left\s+(?:and|&)\s+right|right\s+(?:and|&)\s+left)\b/.test(lower)) {
    return ["right", "left"];
  }
  const hasRight = /\b(?:right|rt\.?|r\.)\b/.test(lower);
  const hasLeft = /\b(?:left|lt\.?|l\.)\b/.test(lower);
  if (hasRight && hasLeft) return ["right", "left"];
  if (hasRight) return ["right"];
  if (hasLeft) return ["left"];
  return ["unspecified"];
}

function titleLaterality(lat: Laterality): string {
  if (lat === "right") return "Right ";
  if (lat === "left") return "Left ";
  return "";
}

const REGION_DISPLAY: Record<CanonicalRegionKey, string> = {
  headache: "Headaches",
  cervical: "Cervical",
  thoracic: "Thoracic",
  lumbar: "Lumbar",
  shoulder: "Shoulder",
  elbow: "Elbow",
  wrist_hand: "Wrist/Hand",
  hip: "Hip",
  knee: "Knee",
  ankle_foot: "Ankle/Foot",
};

export function parseChiefComplaints(complaints: string[]): ParsedComplaintRegion[] {
  const out: ParsedComplaintRegion[] = [];
  const seen = new Set<string>();
  const push = (region: CanonicalRegionKey, laterality: Laterality, rawComplaint: string) => {
    const key = `${region}:${laterality}`;
    if (seen.has(key)) return;
    seen.add(key);
    const label =
      region === "headache" || region === "cervical" || region === "thoracic" || region === "lumbar"
        ? REGION_DISPLAY[region]
        : `${titleLaterality(laterality)}${REGION_DISPLAY[region]}`;
    out.push({ region, laterality, label, rawComplaint });
  };

  for (const raw of complaints) {
    const text = raw.trim();
    if (!text) continue;
    const lower = text.toLowerCase();

    if (/\b(?:headache|headaches|head\s+pain|migraine|post[-\s]?traumatic\s+headache|cephalgia)\b/.test(lower)) {
      push("headache", "unspecified", text);
    }
    if (/\b(?:cervical|neck|c[-\s\/]?spine|c\/s)\b/.test(lower)) {
      push("cervical", "unspecified", text);
    }
    if (/\b(?:thoracic|upper\s+back|mid(?:dle)?\s+back|t[-\s\/]?spine|t\/s|interscapular)\b/.test(lower)) {
      push("thoracic", "unspecified", text);
    }
    if (/\b(?:lumbar|low(?:er)?\s+back|l[-\s\/]?spine|l\/s|lumbosacral)\b/.test(lower)) {
      push("lumbar", "unspecified", text);
    }

    const lats = detectLateralities(text);
    if (/\bshoulders?\b/.test(lower)) {
      for (const lat of lats) push("shoulder", lat, text);
    }
    if (/\belbows?\b/.test(lower)) {
      for (const lat of lats) push("elbow", lat, text);
    }
    if (/\b(?:wrists?|hands?|fingers?|thumbs?|carpal)\b/.test(lower)) {
      for (const lat of lats) push("wrist_hand", lat, text);
    }
    if (/\b(?:hips?|pelvis|pelvic)\b/.test(lower)) {
      for (const lat of lats) push("hip", lat, text);
    }
    if (/\bknees?\b/.test(lower)) {
      for (const lat of lats) push("knee", lat, text);
    }
    if (/\b(?:ankles?|feet|foot|heels?|toes?)\b/.test(lower)) {
      for (const lat of lats) push("ankle_foot", lat, text);
    }
  }

  return out;
}

// ---- 3. MRI Findings Analysis with Clause-Level Negation -------------------

const NEGATION_BEFORE =
  /\b(?:no|not|without|negative\s+for|free\s+of|absence\s+of|absent|none|nor|neither|denies|denied|ruled\s+out|rules\s+out|unremarkable\s+for)\b/i;

const NEGATION_AFTER =
  /^\s*(?:[:\-–]?\s*(?:none|absent|negative|no)|(?:is|are|was|were)\s+(?:not\s+(?:seen|identified|present|noted|evident|demonstrated)|absent|negative)|not\s+(?:seen|identified|present|noted|evident|demonstrated))\b/i;

const STENOSIS_RE = /\bstenos(?:is|es|ing|ed)\b/gi;
const DISC_BULGE_RE = /\b(?:herniat(?:ion|ions|ed|ing)|bulg(?:e|es|ing)|protrus(?:ion|ions)|extrus(?:ion|ions)|disc\s+displacement|disk\s+displacement|hnp)\b/gi;
const C7_T1_RE = /\bc7\s*[-–—\/]\s*t1\b/i;

/**
 * Split a block of findings into clauses. We split on sentence boundaries (. ; \n)
 * and also on contrast conjunctions ("but", "however", "except", "although", "whereas")
 * so "No central canal stenosis, but mild bilateral neural foraminal stenosis" evaluates
 * the second clause independently without leaking the "No" from the first clause.
 */
function splitClauses(text: string): string[] {
  // Never split on decimal points inside measurements (e.g. "2.8 mm", "3.8 mm").
  const sentences = text.split(/(?:(?<!\d)\.(?!\d)|[;\n])+/);
  const clauses: string[] = [];
  for (const s of sentences) {
    const parts = s.split(/\b(?:but|however|except|although|whereas)\b/i);
    for (const p of parts) {
      const trimmed = p.trim();
      if (trimmed) clauses.push(trimmed);
    }
  }
  return clauses;
}

function hasPositiveMatch(clause: string, re: RegExp): boolean {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clause)) !== null) {
    const before = clause.slice(0, m.index);
    const after = clause.slice(m.index + m[0].length);
    if (NEGATION_BEFORE.test(before)) continue;
    if (NEGATION_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

function emptyRegionMri(): RegionMriAnalysis {
  return {
    hasFindings: false,
    stenosis: false,
    stenosisQuotes: [],
    discHerniationOrBulge: false,
    discQuotes: [],
    c7t1DiscHerniationOrBulge: false,
    c7t1Quotes: [],
  };
}

function inferRegionFromHeaderOrLevel(line: string): "cervical" | "lumbar" | "thoracic" | "other" | null {
  const lower = line.toLowerCase();
  if (/\bcervical\b|\bc[-\s\/]?spine\b|\bc[1-7]\s*[-–—\/]\s*(?:c[2-7]|t1)\b/.test(lower)) return "cervical";
  if (/\blumbar\b|\blumbosacral\b|\bl[-\s\/]?spine\b|\bl[1-5]\s*[-–—\/]\s*(?:l[2-5]|s1)\b|\bt12\s*[-–—\/]\s*l1\b/.test(lower)) return "lumbar";
  if (/\bthoracic\b|\bt[-\s\/]?spine\b|\bt(?:[1-9]|1[0-2])\s*[-–—\/]\s*t(?:[2-9]|1[0-2])\b/.test(lower)) return "thoracic";
  if (/\b(?:shoulder|knee|ankle|foot|elbow|wrist|hand|hip|brain)\b/.test(lower)) return "other";
  return null;
}

function isNonFindingText(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return /^(?:patient\s+refused|refused|pending|n\/a|none|no\s+findings\s+yet|awaiting\s+report)$/i.test(t);
}

export function analyzeMriFindings(mriReferrals: ImagingReferralInput[] = []): ImagingAnalysis {
  const cervical = emptyRegionMri();
  const lumbar = emptyRegionMri();
  const regionsSet = new Set<string>();

  const applyClause = (target: RegionMriAnalysis, clause: string, checkC7T1: boolean) => {
    target.hasFindings = true;
    if (hasPositiveMatch(clause, STENOSIS_RE)) {
      target.stenosis = true;
      if (!target.stenosisQuotes.includes(clause)) target.stenosisQuotes.push(clause);
    }
    if (hasPositiveMatch(clause, DISC_BULGE_RE)) {
      target.discHerniationOrBulge = true;
      if (!target.discQuotes.includes(clause)) target.discQuotes.push(clause);
      if (checkC7T1 && C7_T1_RE.test(clause)) {
        target.c7t1DiscHerniationOrBulge = true;
        if (!target.c7t1Quotes.includes(clause)) target.c7t1Quotes.push(clause);
      }
    }
  };

  for (const ref of mriReferrals) {
    const rawFindings = (ref.findings ?? "").trim();
    if (isNonFindingText(rawFindings)) continue;

    const refRegions = (ref.regions ?? []).map((r) => r.toLowerCase());
    const refHasCervical = refRegions.some((r) => /cervical|neck/.test(r));
    const refHasLumbar = refRegions.some((r) => /lumbar|low\s*back/.test(r));
    const defaultRegion: "cervical" | "lumbar" | "other" | null =
      refHasCervical && !refHasLumbar ? "cervical" : refHasLumbar && !refHasCervical ? "lumbar" : null;

    if (refHasCervical) regionsSet.add("Cervical");
    if (refHasLumbar) regionsSet.add("Lumbar");

    // Walk line-by-line so multi-region MRI findings with headers ("Cervical Spine MRI: ... Lumbar Spine MRI: ...")
    // attribute each line to its proper region.
    let currentRegion: "cervical" | "lumbar" | "thoracic" | "other" | null = defaultRegion;
    const lines = rawFindings.split(/\r?\n/);
    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      const detected = inferRegionFromHeaderOrLevel(trimmedLine);
      // If a line explicitly mentions a region header or vertebral level, use it (and update currentRegion if it's a header).
      const isHeader = /^(?:mri|ct)?\s*(?:of\s+(?:the\s+)?)?(?:cervical|lumbar|thoracic|left|right)/i.test(trimmedLine);
      if (detected && isHeader) currentRegion = detected;
      const lineRegion = detected ?? currentRegion;

      const clauses = splitClauses(trimmedLine);
      for (const clause of clauses) {
        const clauseRegion = inferRegionFromHeaderOrLevel(clause) ?? lineRegion;
        if (clauseRegion === "cervical") {
          regionsSet.add("Cervical");
          applyClause(cervical, clause, true);
        } else if (clauseRegion === "lumbar") {
          regionsSet.add("Lumbar");
          applyClause(lumbar, clause, false);
        } else if (C7_T1_RE.test(clause)) {
          regionsSet.add("Cervical");
          applyClause(cervical, clause, true);
        }
      }
    }
  }

  return {
    cervical,
    lumbar,
    regionsWithFindings: Array.from(regionsSet),
  };
}

// ---- 4. Dynamic Saved Bundle Matching & Unbundled Fallback -----------------

const REGION_BUNDLE_KEYWORDS: Record<Exclude<CanonicalRegionKey, "headache">, RegExp> = {
  cervical: /\bcervical\b/i,
  thoracic: /\bthoracic\b/i,
  lumbar: /\blumbar\b/i,
  shoulder: /\bshoulder\b/i,
  elbow: /\belbow\b/i,
  wrist_hand: /\b(?:wrist|hand)\b/i,
  hip: /\bhip\b/i,
  knee: /\bknee\b/i,
  ankle_foot: /\b(?:ankle|foot)\b/i,
};

export function matchSavedBundleForRegion(
  bundles: DiagnosisBundle[],
  region: Exclude<CanonicalRegionKey, "headache">,
  laterality: Laterality,
): DiagnosisBundle | null {
  const kw = REGION_BUNDLE_KEYWORDS[region];
  const candidates = bundles.filter((b) => b.diagnosisIds.length > 0 && kw.test(b.name));
  if (!candidates.length) return null;

  const isExtremity = region !== "cervical" && region !== "thoracic" && region !== "lumbar";
  if (!isExtremity) {
    // Prefer exact PI bundle if multiple match
    const pi = candidates.find((b) => /\bpi\b/i.test(b.name));
    return pi ?? candidates[0];
  }

  // Filter by laterality when specified
  let sideMatches = candidates;
  if (laterality === "right") {
    sideMatches = candidates.filter((b) => /\bright\b|\brt\b/i.test(b.name) && !/\bleft\b|\blt\b/i.test(b.name));
  } else if (laterality === "left") {
    sideMatches = candidates.filter((b) => /\bleft\b|\blt\b/i.test(b.name) && !/\bright\b|\brt\b/i.test(b.name));
  } else {
    // Unspecified laterality: only match a neutral (non-sided) bundle
    sideMatches = candidates.filter((b) => !/\b(?:left|right|lt|rt)\b/i.test(b.name));
  }
  if (!sideMatches.length) return null;

  // Prefer a dedicated bundle (no slash-combined name like "Leg/Knee/Foot") over a combined bundle
  const dedicated = sideMatches.find((b) => !b.name.includes("/"));
  return dedicated ?? sideMatches[0];
}

const FALLBACK_CODES_BY_REGION: Partial<Record<CanonicalRegionKey, { right: string; left: string; unspecified: string }>> = {
  ankle_foot: { right: "M25.571", left: "M25.572", unspecified: "M25.579" },
  hip: { right: "M25.551", left: "M25.552", unspecified: "M25.559" },
  wrist_hand: { right: "M25.531", left: "M25.532", unspecified: "M25.539" },
  shoulder: { right: "M25.511", left: "M25.512", unspecified: "M25.519" },
  elbow: { right: "M25.521", left: "M25.522", unspecified: "M25.529" },
  knee: { right: "M25.561", left: "M25.562", unspecified: "M25.569" },
};

function findFallbackDiagnosisForRegion(
  region: CanonicalRegionKey,
  laterality: Laterality,
  library: BillingMacroLibraryConfig,
  lookup: Map<string, DiagnosisMacro>,
): { code: string; description: string } | null {
  const mapped = FALLBACK_CODES_BY_REGION[region];
  if (mapped) {
    const code = mapped[laterality];
    const fromOffice = lookup.get(diagnosisCodeKey(code));
    if (fromOffice) return { code: fromOffice.code, description: fromOffice.description };
    return { code, description: resolveDescription(code, lookup) };
  }
  // Generic search in office's active diagnoses by region + laterality
  const kw = region !== "headache" ? REGION_BUNDLE_KEYWORDS[region] : /headache/i;
  const sideRe = laterality === "right" ? /\bright\b/i : laterality === "left" ? /\bleft\b/i : null;
  const match = library.diagnoses.find(
    (d) => d.active && kw.test(d.description) && (!sideRe || sideRe.test(d.description)),
  );
  if (match) return { code: match.code, description: match.description };
  return null;
}

// ---- 5. Specialist Report PDF ICD-10 Extraction ----------------------------

const ICD10_RE = /\b([A-TV-Z][0-9][0-9AB](?:\.[0-9A-TV-Z]{1,4})?)\b/g;
const ICD_CONTEXT_RE = /\b(?:icd(?:-?10)?|dx|diagnos(?:is|es|tic)|assessment|impression|code|codes)\b/i;
const FALSE_POSITIVE_PREFIX_RE = /(?:suite|ste\.?|room|rm\.?|apt\.?|unit|floor|fl\.?|fax|tel|phone|zip|mrn|dob|case|file|page|pg\.?|form|ext\.?|po\s+box|#)\s*[:\-–]?\s*$/i;
const FALSE_POSITIVE_EXACT = new Set(["C10", "C11", "C12", "N95", "B12", "A1C", "P01", "P02", "V01", "V02"]);

export function extractIcdCodesFromSpecialistText(
  documents: Array<{ fileName: string; text: string }>,
  lookup: Map<string, DiagnosisMacro>,
  existingKeys: Set<string>,
  proposedKeys: Set<string>,
): SpecialistIcdSuggestion[] {
  const seen = new Set<string>();
  const out: SpecialistIcdSuggestion[] = [];

  for (const doc of documents) {
    if (!doc.text?.trim()) continue;
    const lines = doc.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const nearbyContext = [lines[i - 1] ?? "", line].join(" ");
      const hasIcdContext = ICD_CONTEXT_RE.test(nearbyContext);

      ICD10_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = ICD10_RE.exec(line)) !== null) {
        const code = m[1].toUpperCase();
        const hasDot = code.includes(".");
        // Require either a decimal point (e.g. M54.2, G44.309, S13.4XXA) OR explicit ICD/Diagnosis context
        // for 3-character codes to avoid room numbers, form numbers, etc.
        if (!hasDot && !hasIcdContext) continue;
        if (!hasDot && FALSE_POSITIVE_EXACT.has(code)) continue;

        const before = line.slice(Math.max(0, m.index - 24), m.index);
        if (FALSE_POSITIVE_PREFIX_RE.test(before)) continue;

        // Avoid matching inside a phone number, date, or hyphenated serial/ID like "A12-3456"
        const charAfter = line[m.index + m[0].length] ?? "";
        if (charAfter === "/" || (charAfter === "-" && /^[0-9]/.test(line.slice(m.index + m[0].length + 1)))) continue;

        const key = diagnosisCodeKey(code);
        if (!key || seen.has(key)) continue;
        seen.add(key);

        // Extract description from office list or trailing text on the same line
        const fromOffice = lookup.get(key);
        let description = fromOffice?.description ?? CANONICAL_DESCRIPTIONS[code] ?? "";
        if (!description) {
          const after = line.slice(m.index + m[0].length).replace(/^\s*[:\-–—)]\s*/, "").trim();
          // Stop at next ICD code or end of phrase
          const cleaned = after.split(/\s{2,}|;|\b[A-TV-Z][0-9][0-9AB]\./)[0]?.trim() ?? "";
          description = cleaned.length >= 3 && cleaned.length <= 140 ? cleaned : code;
        }

        out.push({
          code,
          description,
          snippet: line.slice(0, 180),
          source_file: doc.fileName,
          already_on_patient: existingKeys.has(key),
          already_proposed: proposedKeys.has(key),
        });
      }
    }
  }

  return out;
}

// ---- 6. Full Proposal Builder (Ordering, Grouping, Deduplication) ----------

export function buildDiagnosisProposal(input: DiagnosisProposalInput): DiagnosisProposalResult {
  const { billingLibrary, existingDiagnoses, encounters, chiefComplaints } = input;
  const lookup = buildDiagnosisLookup(billingLibrary);
  const dxById = new Map(billingLibrary.diagnoses.map((d) => [d.id, d]));

  const excludeSet = new Set((input.excludeCodes ?? []).map(diagnosisCodeKey).filter(Boolean));
  const existingKeys = new Set(existingDiagnoses.map((e) => diagnosisCodeKey(e.code)));

  const mvaRole = detectMvaRoleFromEncounters(encounters);
  const parsedRegions = parseChiefComplaints(chiefComplaints);
  const mriAnalysis = analyzeMriFindings(input.mriReferrals ?? []);

  const proposedAdditions: ProposedDiagnosisAddition[] = [];
  const proposedKeys = new Set<string>();
  const unbundledRegions: UnbundledRegionNote[] = [];

  // Track ordered group slots so proposed_final_order has exact clinical grouping:
  // #1 Vehicle, #2 Headaches, then each region (bundle + its MRI codes), then remaining existing, then extra include_codes.
  const orderedSlots: Array<{ code: string; description: string; source: string; group: string; reason?: string }> = [];
  const slotKeys = new Set<string>();

  const registerSlot = (item: { code: string; description: string; source: string; group: string; reason: string }) => {
    const code = item.code.trim().toUpperCase();
    const key = diagnosisCodeKey(code);
    if (!key) return;
    const isExisting = existingKeys.has(key);
    if (!isExisting && excludeSet.has(key)) return;
    if (!slotKeys.has(key)) {
      slotKeys.add(key);
      orderedSlots.push({ code, description: item.description, source: item.source, group: item.group, reason: item.reason });
    }
    if (!isExisting && !proposedKeys.has(key)) {
      proposedKeys.add(key);
      proposedAdditions.push({
        code,
        description: item.description,
        source: item.source,
        reason: item.reason,
        group: item.group,
      });
    }
  };

  // Position #1: Vehicle / Role code
  if (mvaRole) {
    registerSlot({
      code: mvaRole.code,
      description: resolveDescription(mvaRole.code, lookup),
      source: "Diagnosis Macro",
      group: "Vehicle / MVA Role",
      reason: `Patient listed as ${mvaRole.role.toUpperCase()} in ${mvaRole.source}`,
    });
  } else {
    // Preserve any existing vehicle code at position #1
    for (const ex of existingDiagnoses) {
      if (VEHICLE_CODE_KEYS.has(diagnosisCodeKey(ex.code))) {
        const key = diagnosisCodeKey(ex.code);
        if (!slotKeys.has(key)) {
          slotKeys.add(key);
          orderedSlots.push({ code: ex.code, description: ex.description, source: ex.source, group: "Vehicle / MVA Role" });
        }
      }
    }
  }

  // Position #2: Headaches
  const headacheComplaint = parsedRegions.find((r) => r.region === "headache");
  if (headacheComplaint) {
    registerSlot({
      code: "G44.309",
      description: resolveDescription("G44.309", lookup),
      source: "Diagnosis Macro",
      group: "Headaches",
      reason: `Headaches in Chief Complaints ("${headacheComplaint.rawComplaint}")`,
    });
  } else {
    for (const ex of existingDiagnoses) {
      if (diagnosisCodeKey(ex.code) === HEADACHE_CODE_KEY) {
        const key = diagnosisCodeKey(ex.code);
        if (!slotKeys.has(key)) {
          slotKeys.add(key);
          orderedSlots.push({ code: ex.code, description: ex.description, source: ex.source, group: "Headaches" });
        }
      }
    }
  }

  // Helper to add Cervical MRI-triggered codes right after Cervical bundle
  let cervicalMriAdded = false;
  const addCervicalMriCodes = () => {
    if (cervicalMriAdded) return;
    cervicalMriAdded = true;
    if (mriAnalysis.cervical.stenosis) {
      registerSlot({
        code: "M99.51",
        description: resolveDescription("M99.51", lookup),
        source: "MRI Findings",
        group: "Cervical",
        reason: `Cervical MRI stenosis: "${mriAnalysis.cervical.stenosisQuotes[0] ?? "stenosis"}"`,
      });
    }
    if (mriAnalysis.cervical.discHerniationOrBulge) {
      const q = mriAnalysis.cervical.discQuotes[0] ?? "disc bulge/herniation";
      registerSlot({
        code: "M50.10",
        description: resolveDescription("M50.10", lookup),
        source: "MRI Findings",
        group: "Cervical",
        reason: `Cervical MRI disc herniation/bulge: "${q}"`,
      });
      registerSlot({
        code: "M50.20",
        description: resolveDescription("M50.20", lookup),
        source: "MRI Findings",
        group: "Cervical",
        reason: `Cervical MRI disc herniation/bulge: "${q}"`,
      });
    }
    if (mriAnalysis.cervical.c7t1DiscHerniationOrBulge) {
      const q = mriAnalysis.cervical.c7t1Quotes[0] ?? "C7-T1 disc bulge/herniation";
      registerSlot({
        code: "M50.93",
        description: resolveDescription("M50.93", lookup),
        source: "MRI Findings",
        group: "Cervical",
        reason: `C7-T1 MRI disc herniation/bulge: "${q}"`,
      });
    }
  };

  // Helper to add Lumbar MRI-triggered codes right after Lumbar bundle
  let lumbarMriAdded = false;
  const addLumbarMriCodes = () => {
    if (lumbarMriAdded) return;
    lumbarMriAdded = true;
    if (mriAnalysis.lumbar.stenosis) {
      registerSlot({
        code: "M99.53",
        description: resolveDescription("M99.53", lookup),
        source: "MRI Findings",
        group: "Lumbar",
        reason: `Lumbar MRI stenosis: "${mriAnalysis.lumbar.stenosisQuotes[0] ?? "stenosis"}"`,
      });
    }
    if (mriAnalysis.lumbar.discHerniationOrBulge) {
      const q = mriAnalysis.lumbar.discQuotes[0] ?? "disc bulge/herniation";
      registerSlot({
        code: "M51.16",
        description: resolveDescription("M51.16", lookup),
        source: "MRI Findings",
        group: "Lumbar",
        reason: `Lumbar MRI disc herniation/bulge: "${q}"`,
      });
      registerSlot({
        code: "M51.17",
        description: resolveDescription("M51.17", lookup),
        source: "MRI Findings",
        group: "Lumbar",
        reason: `Lumbar MRI disc herniation/bulge: "${q}"`,
      });
    }
  };

  // Chief Complaint regions (in clinical order: Cervical, Thoracic, Lumbar, then other regions)
  const nonHeadacheRegions = parsedRegions.filter((r) => r.region !== "headache");
  const spineOrder: Record<string, number> = { cervical: 0, thoracic: 1, lumbar: 2 };
  const sortedRegions = [...nonHeadacheRegions].sort((a, b) => {
    const sa = spineOrder[a.region] ?? 10;
    const sb = spineOrder[b.region] ?? 10;
    return sa - sb;
  });

  for (const reg of sortedRegions) {
    if (reg.region === "headache") continue;
    const bundle = matchSavedBundleForRegion(billingLibrary.bundles, reg.region, reg.laterality);
    if (bundle) {
      const bundleSource = `Bundle: ${bundle.name}`;
      // Each bundle's own codes go in S codes first, then M codes, then others.
      for (const dxId of sortBundleDiagnosisIdsSThenM(bundle.diagnosisIds, billingLibrary.diagnoses)) {
        const dx = dxById.get(dxId);
        if (!dx) continue;
        registerSlot({
          code: dx.code,
          description: dx.description,
          source: bundleSource,
          group: reg.label,
          reason: `${reg.label} in Chief Complaints ("${reg.rawComplaint}") → ${bundle.name}`,
        });
      }
    } else {
      const fallback = findFallbackDiagnosisForRegion(reg.region, reg.laterality, billingLibrary, lookup);
      if (fallback) {
        registerSlot({
          code: fallback.code,
          description: fallback.description,
          source: "Diagnosis Macro",
          group: reg.label,
          reason: `${reg.label} in Chief Complaints ("${reg.rawComplaint}") — no saved bundle, using best matching office code`,
        });
      }
      unbundledRegions.push({
        region: reg.label,
        complaint: reg.rawComplaint,
        fallback_code: fallback?.code ?? null,
        fallback_description: fallback?.description ?? null,
        note: fallback
          ? `No saved diagnosis bundle found for ${reg.label}; suggested single code ${fallback.code} (${fallback.description}) from the office code list.`
          : `No saved diagnosis bundle or matching code found for ${reg.label}.`,
      });
    }

    if (reg.region === "cervical") addCervicalMriCodes();
    if (reg.region === "lumbar") addLumbarMriCodes();
  }

  // If MRI findings exist for Cervical or Lumbar even when not parsed in Chief Complaints, still surface them.
  if (!cervicalMriAdded && mriAnalysis.cervical.hasFindings) addCervicalMriCodes();
  if (!lumbarMriAdded && mriAnalysis.lumbar.hasFindings) addLumbarMriCodes();

  // Specialist report PDF ICD-10 suggestions (read-only suggestions unless passed in includeCodes)
  const specialistSuggestions = extractIcdCodesFromSpecialistText(
    input.specialistDocuments ?? [],
    lookup,
    existingKeys,
    proposedKeys,
  );
  const specialistByKey = new Map(specialistSuggestions.map((s) => [diagnosisCodeKey(s.code), s]));

  // Explicit include_codes (e.g. approved specialist report codes or extras)
  for (const rawInc of input.includeCodes ?? []) {
    const code = (typeof rawInc === "string" ? rawInc : rawInc.code).trim().toUpperCase();
    const key = diagnosisCodeKey(code);
    if (!key) continue;
    const specHit = specialistByKey.get(key);
    const customDesc = typeof rawInc === "string" ? undefined : rawInc.description;
    const customSource = typeof rawInc === "string" ? undefined : rawInc.source;
    const description = resolveDescription(code, lookup, customDesc ?? specHit?.description);
    const source = customSource?.trim() || (specHit ? `Specialist Report: ${specHit.source_file}` : "Manual");
    registerSlot({
      code,
      description,
      source,
      group: specHit ? "Specialist Report (Approved)" : "Additional",
      reason: specHit ? `Approved from specialist report (${specHit.source_file})` : "Explicitly included",
    });
  }

  // Build proposed_final_order:
  // 1) All ordered slots (Vehicle #1, Headaches #2, each region bundle + MRI codes, approved extras),
  //    preserving original entry metadata when a code already existed on the patient.
  // 2) Any remaining existing patient diagnoses that weren't in orderedSlots (NEVER removed!).
  const existingByKey = new Map(existingDiagnoses.map((e) => [diagnosisCodeKey(e.code), e]));
  const finalOrder: FinalOrderDiagnosisItem[] = [];
  const finalKeys = new Set<string>();

  for (const slot of orderedSlots) {
    const key = diagnosisCodeKey(slot.code);
    if (finalKeys.has(key)) continue;
    finalKeys.add(key);
    const ex = existingByKey.get(key);
    if (ex) {
      finalOrder.push({
        code: ex.code,
        description: ex.description,
        source: ex.source,
        status: "existing",
        group: slot.group,
      });
    } else {
      finalOrder.push({
        code: slot.code,
        description: slot.description,
        source: slot.source,
        status: "added",
        group: slot.group,
      });
    }
  }

  for (const ex of existingDiagnoses) {
    const key = diagnosisCodeKey(ex.code);
    if (finalKeys.has(key)) continue;
    finalKeys.add(key);
    finalOrder.push({
      code: ex.code,
      description: ex.description,
      source: ex.source,
      status: "existing",
      group: "Existing",
    });
  }

  // Mike's auto-order rule: place every code (existing, proposed, and manually
  // included codes) top-down by region, S codes before M codes within a region.
  return {
    existing_diagnoses: existingDiagnoses,
    proposed_additions: sortDiagnosisCodes(proposedAdditions),
    proposed_final_order: sortDiagnosisCodes(finalOrder),
    specialist_report_suggestions: specialistSuggestions,
    unbundled_regions: unbundledRegions,
    detected_inputs: {
      mva_role: mvaRole,
      chief_complaints: chiefComplaints,
      parsed_regions: parsedRegions,
      mri_analysis: mriAnalysis,
    },
  };
}
