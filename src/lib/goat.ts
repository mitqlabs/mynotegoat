/**
 * G.O.A.T. — "ask about this patient".
 *
 * Answers questions by looking things up in what is already on the patient
 * page. There is no AI and no network call here: every answer is read directly
 * off a field, a list or a note, and each one says which section it came from.
 * If the page does not contain the answer, G.O.A.T. says so rather than guessing.
 *
 * Modelled on CaseMate's Lexi (keyword topics + a plain-text search), adapted
 * to NoteGoat's clinical data. The caller builds a GoatContext from the page's
 * live state; a section the signed-in member cannot see is passed as `null`
 * and G.O.A.T. will not read it.
 */

import { sortByRegion } from "@/lib/goat-region-order";
import { isStructurable, parseSpineFindings, spineBlocks } from "@/lib/spine-findings";
import { factsForFiles } from "@/lib/goat-facts-store";
import { imagingFactsAnswer, specialistVisitFactsAnswer, splitQuestion } from "@/lib/goat-facts-answer";
import { findReferralFacts, isSpecialistStatusQuestion, referralSentence, SPECIALTIES, specialistStatusSentence } from "@/lib/goat-referrals";
import { answerFromFiles, findingsCardFromFile, isPmPerson, pendingFilesNote, personNamedIn, providerNameCore, reportFromDoctor, recommendationsFromFiles, romFromFiles, type GoatFile, type GoatFilesResult, type GoatPerson } from "@/lib/goat-docs";
import { groupsInQuestion, makeMatcher, type GoatTermGroup, type TermMatcher } from "@/lib/goat-terms";
import type { DischargeInfo } from "@/lib/discharge-date";
import { appointmentListAnswer, decompRegions, isDecompression, type DecompRegion } from "@/lib/goat-appointments";
import {
  isRegionGroup,
  levelHighlightTerms,
  levelsIn as levelsInText,
  regionOfLevel,
  parseRegionQuery,
  pickSections,
  regionOfWord,
  regionsNamedIn,
  splitFindings,
  splitItems,
  type RegionQuery,
  type RegionSection,
} from "@/lib/goat-regions";
import { mvaRoleAnswer } from "@/lib/goat-mva";
import type { RecFormatOptions } from "@/lib/goat-recs";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export type GoatSection =
  | "info"
  | "notes"
  | "xray"
  | "mri"
  | "specialist"
  | "appointments"
  | "treatmentPlan"
  | "diagnosis"
  | "details";

export interface GoatAppointment {
  /** ISO YYYY-MM-DD */
  date: string;
  /** HH:MM (24h) */
  startTime: string;
  type: string;
  status: string;
  /** The appointment's own note (e.g. why it was canceled), when there is one. */
  note?: string;
}

export interface GoatEncounter {
  /** Encounter note id, so a hit can open that note. */
  id: string;
  /** MM/DD/YYYY */
  date: string;
  type: string;
  signed: boolean;
  /** Stored as editor HTML; G.O.A.T. reads it as plain text. */
  soap: { subjective: string; objective: string; assessment: string; plan: string };
  /** Macros run in the note (e.g. "Spinal Decompression") with their picked answers ("L5-S1"). */
  treatments: Array<{ name: string; answers: string[] }>;
  /** Charge names and codes only (no amounts). */
  charges: Array<{ name: string; code: string }>;
}

export interface GoatImaging {
  modality: string; // "X-Ray" | "MRI" | "CT"
  center: string;
  regions: string[];
  sentDate: string;
  scheduledDate: string;
  doneDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  findings: string;
  refused: boolean;
  /** The Imaging panel's side picker per region ("Shoulder": "R" | "L" | "BL"). */
  laterality?: Record<string, string>;
}

export interface GoatSpecialist {
  name: string;
  sentDate: string;
  scheduledDate: string;
  completedDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  recommendations: string;
  refused: boolean;
}

export interface GoatPlan {
  startDate: string;
  endDate: string;
  active: boolean;
  weekdays: string[];
  regions: string[];
}

export interface GoatContext {
  /** ISO YYYY-MM-DD, local. */
  today: string;
  patientName: string;
  dob: string;
  phone: string;
  email: string;
  address: string;
  alerts: string[];
  attorney: string;
  caseStatus: string;
  lien: string;
  review: string;
  isCashPatient: boolean;
  doi: string;
  /** Extra dates of injury on this same record (a second accident during care), mm/dd/yyyy. */
  additionalDois?: string[];
  initialExam: string;
  priorCare: string;
  xrayFindings: string;
  mriFindings: string;
  specialistRecommendations: string;
  imaging: GoatImaging[];
  specialists: GoatSpecialist[];
  /** null = section hidden for this member. */
  notes: string | null;
  appointments: GoatAppointment[] | null;
  encounters: GoatEncounter[] | null;
  plans: GoatPlan[] | null;
  diagnoses: Array<{ code: string; description: string }> | null;
  /** discharge: MM/DD/YYYY as the Discharge box shows it (saved, or from the Discharge visit). */
  details: { discharge: string; dischargeInfo?: DischargeInfo } | null;
  billing: { billed: string; paid: string; paidDate: string; rbSent: string; redReqSigned?: string } | null;
  /** The office's words & synonym groups (Settings → G.O.A.T.). */
  termGroups?: GoatTermGroup[];
  /** Referred specialists + Specialist contacts, for "PM" → the doctor. */
  people?: GoatPerson[];
  /** Uploaded Patient Files with their text once read; null = hidden for this member; undefined = not available here. */
  files?: GoatFile[] | null;
  /** How recommendations are written (Settings → G.O.A.T.: Show costs / fees, Region order). */
  recFormat?: RecFormatOptions;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** A titled list of complete items, e.g. "Lumbar" → its numbered findings. */
export interface GoatBlock {
  heading: string;
  items: string[];
  /** Items the question pointed at (e.g. a level); the rest show behind "Show all". */
  focus?: number[];
  /** Show the heading as written ("Cervical ROM"), not as a small caps label. */
  plain?: boolean;
  /** What "Show all N …" calls the items (default "findings"). */
  more?: string;
}

/** One record (an MRI referral, a specialist) with its findings as blocks. */
export interface GoatAnswerGroup {
  lead: string;
  blocks: GoatBlock[];
  note?: string;
  /** The report text as written, behind "Show original". */
  original?: string;
}

export interface GoatAnswer {
  title: string;
  lines: string[];
  /** Structured findings (rendered after `lines`), shown in full. */
  groups?: GoatAnswerGroup[];
  /** Where the answer was read from, in words. */
  source: string;
  section: GoatSection;
  /** Something worth a second look, e.g. a gap or an unreviewed report. */
  flag?: string;
  /** Plain text for the Copy button (e.g. recommendations, ready for the Specialist box). */
  copyText?: string;
  /** The Patient File it was read from (opens from the answer). */
  fileId?: string;
  /** Files the answer was read from, each with its own Open link. */
  sources?: Array<{ fileId: string; name: string }>;
}

export interface GoatHit {
  kind: "Note" | "SOAP" | "Appointment" | "X-Ray findings" | "MRI/CT findings" | "Specialist" | "Prior care" | "Alert";
  title: string;
  snippet: string;
  date: string | null;
  section: GoatSection;
  /** SOAP hits: the note it came from. */
  encounterId?: string;
  score: number;
}

export interface GoatResult {
  answers: GoatAnswer[];
  hits: GoatHit[];
  /** Words searched for (synonyms included), for highlighting. */
  terms: string[];
  /** Quotes from uploaded Patient Files, or null when files weren't asked about/available. */
  files: GoatFilesResult | null;
  /** Show the files card before the answers (a doctor's report was asked for, or nothing else answered). */
  filesFirst: boolean;
  /** Extra words to highlight in answers (e.g. a spinal level asked about). */
  highlight: string[];
  /** A "when" question got a direct answer: excerpts go behind "Show sources". */
  sourcesCollapsed?: boolean;
}

/** Breaks between visits shorter than this are normal scheduling. */
export const GOAT_GAP_DAYS = 14;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Days since epoch (UTC) for ISO or US dates; null when unreadable. */
export function dayStamp(value: string): number | null {
  const s = (value ?? "").trim();
  let y = 0;
  let m = 0;
  let d = 0;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (match) {
    y = +match[1];
    m = +match[2];
    d = +match[3];
  } else {
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
    if (!match) return null;
    m = +match[1];
    d = +match[2];
    y = +match[3];
    if (y < 100) y += 2000;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function fmtDay(stamp: number): string {
  const dt = new Date(stamp * 86_400_000);
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${WEEKDAY[dt.getUTCDay()]} ${mm}/${dd}/${dt.getUTCFullYear()}`;
}

function relative(stamp: number, today: number): string {
  const diff = stamp - today;
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  return diff > 0 ? `in ${diff} days` : `${-diff} days ago`;
}

function fmtTime(hhmm: string): string {
  const match = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? "");
  if (!match) return "";
  const h = +match[1];
  return `${h % 12 || 12}:${match[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** A typed date as shown on the page, or "—". */
function shown(value: string): string {
  const stamp = dayStamp(value);
  return stamp === null ? (value?.trim() || "—") : fmtDay(stamp);
}

function money(value: string): string {
  const n = Number.parseFloat(String(value ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n !== 0
    ? n.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : "";
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
  "a an and are as at be been but by can did do does for from had has have her hers him his how i in is it its me my of on or our she so that the their them then there these they this to was we were what when where which who whom why will with you your any all about tell show give find get much many patient pt please".split(
    " ",
  ),
);

/** Words that only pick a topic — poor search terms on their own. */
const STEERING = new Set(
  "visit visits appointment appointments appt appts next last first recent previous upcoming gap gaps count times total date dates status plan treatment findings report reports panel card section box".split(
    " ",
  ),
);

export function tokenize(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/x[\s-]?rays?/g, "xray")
    .replace(/mri\/ct|mri or ct/g, "mri ct")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Exact or plural match, or prefix match for keys of 4+ letters ("diagnos" → "diagnoses"). */
function has(tokens: string[], keys: string[]): boolean {
  return tokens.some((t) =>
    keys.some((k) => t === k || t === `${k}s` || (k.length >= 4 && t.startsWith(k))),
  );
}

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

const ATTENDED = new Set(["check in", "check out", "checked in", "checked out"]);
const UPCOMING = new Set(["scheduled", "reschedule"]);

function norm(status: string): string {
  return (status ?? "").trim().toLowerCase();
}

/** Unique days the patient was actually seen: checked-in/out appointments plus encounters. */
function attendedDays(ctx: GoatContext): number[] {
  const days = new Set<number>();
  for (const a of ctx.appointments ?? []) {
    if (!ATTENDED.has(norm(a.status))) continue;
    const s = dayStamp(a.date);
    if (s !== null) days.add(s);
  }
  for (const e of ctx.encounters ?? []) {
    const s = dayStamp(e.date);
    if (s !== null) days.add(s);
  }
  return [...days].sort((a, b) => a - b);
}

function upcoming(ctx: GoatContext, today: number): GoatAppointment[] {
  return (ctx.appointments ?? [])
    .filter((a) => UPCOMING.has(norm(a.status)) && (dayStamp(a.date) ?? -1) >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}

function hidden(title: string, section: GoatSection): GoatAnswer {
  return {
    title,
    lines: ["That section is hidden for your account, so I can't read it."],
    source: "Hidden for your account",
    section,
  };
}

const APPTS_SOURCE = "Appointments / Encounters";

// ---------------------------------------------------------------------------
// Topic answers
// ---------------------------------------------------------------------------

/** " — Follow-Up Visit": the type of the attended appointment on that day ("" when it has none). */
function typeOnDay(appts: GoatAppointment[], day: number): string {
  const a = appts.find((x) => dayStamp(x.date) === day && ATTENDED.has(norm(x.status)) && x.type);
  return a?.type ? ` — ${a.type}` : "";
}

function visitsAnswer(ctx: GoatContext, today: number, focus: "next" | "last" | "first" | null): GoatAnswer {
  if (ctx.appointments === null) return hidden("Visits", "appointments");
  const appts = ctx.appointments;
  const counts = { attended: 0, upcoming: 0, canceled: 0, noShow: 0, pastUnmarked: 0 };
  for (const a of appts) {
    const s = norm(a.status);
    const stamp = dayStamp(a.date) ?? 0;
    if (ATTENDED.has(s)) counts.attended++;
    else if (s === "canceled" || s === "cancelled") counts.canceled++;
    else if (s === "no show") counts.noShow++;
    else if (UPCOMING.has(s)) {
      if (stamp >= today) counts.upcoming++;
      else counts.pastUnmarked++;
    }
  }
  const days = attendedDays(ctx);
  const past = days.filter((d) => d <= today);
  const next = upcoming(ctx, today)[0];

  const parts = [
    `${counts.attended} attended`,
    counts.upcoming ? `${counts.upcoming} upcoming` : "",
    counts.canceled ? `${counts.canceled} canceled` : "",
    counts.noShow ? `${counts.noShow} no-show` : "",
    counts.pastUnmarked ? `${counts.pastUnmarked} past still marked Scheduled` : "",
  ].filter(Boolean);
  const summary = appts.length
    ? `${appts.length} appointment${appts.length === 1 ? "" : "s"} on file: ${parts.join(", ")}.`
    : "No appointments on file yet.";

  const lineFirst = past.length ? `First visit: ${fmtDay(past[0])} (${relative(past[0], today)})${typeOnDay(appts, past[0])}.` : "";
  // The visit's type ("Follow-Up Visit"), from the attended appointment on that day.
  const typeOn = (day: number) => typeOnDay(appts, day);
  const lineLast = past.length
    ? `Last visit: ${fmtDay(past[past.length - 1])} (${relative(past[past.length - 1], today)})${typeOn(past[past.length - 1])}.`
    : "No visits yet.";
  const lineNext = next
    ? `Next visit: ${fmtDay(dayStamp(next.date)!)}${next.startTime ? ` at ${fmtTime(next.startTime)}` : ""} (${relative(dayStamp(next.date)!, today)})${next.type ? ` — ${next.type}` : ""}.`
    : "Nothing scheduled ahead.";

  const enc = ctx.encounters;
  const lineEnc = enc
    ? `${enc.length} encounter${enc.length === 1 ? "" : "s"}: ${enc.filter((e) => e.signed).length} signed, ${enc.filter((e) => !e.signed).length} open.`
    : "";

  // Answer what was asked: "last visit" is the last visit (and what's next), not every count on file.
  // Nothing in the past or ahead: one plain line, not "No visits yet" + "Nothing scheduled ahead".
  const ordered = !past.length && !next
    ? ["No visits on file."]
    : focus === "next"
      ? [lineNext, lineLast]
      : focus === "last"
        ? [lineLast, lineNext]
        : focus === "first"
          ? [lineFirst || "No visits yet."]
          : [summary, lineFirst, lineLast, lineNext, lineEnc];

  return {
    title: focus === "next" ? "Next visit" : focus === "last" ? "Last visit" : focus === "first" ? "First visit" : "Visits",
    lines: ordered.filter(Boolean),
    source: APPTS_SOURCE,
    section: "appointments",
    flag: counts.pastUnmarked
      ? `${counts.pastUnmarked} past appointment${counts.pastUnmarked === 1 ? " is" : "s are"} still marked Scheduled.`
      : !next && past.length
        ? "No visit is scheduled after the last one."
        : undefined,
  };
}

function gapsAnswer(ctx: GoatContext, today: number): GoatAnswer {
  if (ctx.appointments === null) return hidden("Gaps in care", "appointments");
  const days = attendedDays(ctx).filter((d) => d <= today);
  const lines: string[] = [];
  const doi = dayStamp(ctx.doi);
  if (doi !== null && days.length && days[0] - doi > GOAT_GAP_DAYS) {
    lines.push(`First visit was ${days[0] - doi} days after the date of injury (${fmtDay(doi)} → ${fmtDay(days[0])}).`);
  }
  for (let i = 1; i < days.length; i++) {
    const span = days[i] - days[i - 1];
    if (span > GOAT_GAP_DAYS) {
      lines.push(`${span} days with no visit: ${fmtDay(days[i - 1])} → ${fmtDay(days[i])}.`);
    }
  }
  const last = days[days.length - 1];
  if (last !== undefined && !upcoming(ctx, today).length && today - last > GOAT_GAP_DAYS) {
    lines.push(`${today - last} days since the last visit (${fmtDay(last)}), and nothing is scheduled.`);
  }
  if (!days.length) {
    return {
      title: "Gaps in care",
      lines: ["No visits yet, so there's nothing to measure."],
      source: APPTS_SOURCE,
      section: "appointments",
    };
  }
  return {
    title: "Gaps in care",
    lines: lines.length ? lines : [`No breaks longer than ${GOAT_GAP_DAYS} days across ${days.length} visits.`],
    source: `${APPTS_SOURCE} (checked-in/out visits and encounters)`,
    section: "appointments",
    flag: lines.length ? `Breaks longer than ${GOAT_GAP_DAYS} days are listed.` : undefined,
  };
}

function datesAnswer(ctx: GoatContext, today: number): GoatAnswer {
  const doi = dayStamp(ctx.doi);
  const ie = dayStamp(ctx.initialExam);
  const lines = [
    `Date of injury: ${doi === null ? "not entered" : `${fmtDay(doi)} (${relative(doi, today)})`}.`,
    ...(ctx.additionalDois ?? []).flatMap((d) => {
      const day = dayStamp(d);
      return day === null ? [] : [`Additional date of injury (same case): ${fmtDay(day)} (${relative(day, today)}).`];
    }),
    `Initial exam: ${ie === null ? "not entered" : `${fmtDay(ie)}${doi !== null ? ` — ${ie - doi} days after the injury` : ""}`}.`,
  ];
  if (ctx.details) {
    const dc = dayStamp(ctx.details.discharge);
    const info = ctx.details.dischargeInfo;
    if (dc !== null) {
      const from =
        info?.source === "visit" && info.visit
          ? ` (date of the Discharge visit, ${info.visit.status.toLowerCase()})`
          : info?.differsFromVisit && info.visit
            ? ` (from the Discharge box, but the Discharge visit was ${info.visit.date})`
            : "";
      lines.push(`Discharged: ${fmtDay(dc)}${from}.`);
    } else if (info?.scheduled) {
      lines.push(
        info.scheduled.past
          ? `Discharge: the Discharge visit on ${info.scheduled.date} is still marked Scheduled (not checked in or out), so there's no discharge date yet.`
          : `Discharge visit scheduled for ${info.scheduled.date}; not discharged yet.`,
      );
    }
  }
  return { title: "Key dates", lines, source: "Patient info", section: "info" };
}

function imagingStatus(i: { sentDate: string; scheduledDate: string; reportReceivedDate: string; reportReviewedDate: string; refused: boolean }, done: string): { text: string; flag?: string } {
  if (i.refused) return { text: "patient refused" };
  if (dayStamp(i.reportReviewedDate) !== null) return { text: `report reviewed ${shown(i.reportReviewedDate)}` };
  if (dayStamp(i.reportReceivedDate) !== null) {
    return { text: `report received ${shown(i.reportReceivedDate)}, not reviewed yet`, flag: "A report is in but not marked reviewed." };
  }
  if (dayStamp(done) !== null) return { text: `done ${shown(done)}, waiting on the report`, flag: "Waiting on a report." };
  if (dayStamp(i.scheduledDate) !== null) return { text: `scheduled ${shown(i.scheduledDate)}` };
  if (dayStamp(i.sentDate) !== null) return { text: `referral sent ${shown(i.sentDate)}, not scheduled yet` };
  return { text: "no dates entered" };
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

/**
 * Editor HTML (SOAP notes, macro output) → readable plain text. Block ends and
 * <br> become line breaks, every other tag is dropped, entities are decoded.
 * Plain text passes through unchanged.
 */
export function plainText(value: string): string {
  const s = value ?? "";
  if (!/[<&]/.test(s)) return s;
  return s
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|ul|ol)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, code: string) => {
      const c = code.toLowerCase();
      if (c in ENTITIES) return ENTITIES[c];
      if (c.startsWith("#x")) return String.fromCodePoint(Number.parseInt(c.slice(2), 16) || 32);
      if (c.startsWith("#")) return String.fromCodePoint(Number(c.slice(1)) || 32);
      return m;
    })
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n[\s]*/g, "\n")
    .trim();
}

function regionOfLevelName(level: string, regions: string[]): boolean {
  const r = regionOfLevel(level);
  return Boolean(r && regions.includes(r));
}

/** Text → blocks by body region, filtered to what the question asked. Nothing is shortened. */
/**
 * Spine impressions read as structured lines (one per level, by region, plus
 * General); anything else falls back to the region splitter.
 */
export function structuredFindingBlocks(text: string, recordRegions: string[], rq: RegionQuery | null): { blocks: GoatBlock[]; structured: boolean } {
  const parsed = parseSpineFindings(plainText(text));
  if (isStructurable(parsed)) {
    const spineAsk = !rq || (!rq.regions.length && !rq.levels.length) || rq.levels.length > 0 || rq.regions.some((r) => r === "Cervical" || r === "Thoracic" || r === "Lumbar");
    if (spineAsk) {
      const b = spineBlocks(parsed, rq ? { levels: rq.levels, regions: rq.regions } : undefined);
      if (b.some((x) => x.heading !== "General") || !rq) return { blocks: b.map((x) => ({ heading: x.heading, items: x.items, plain: true })), structured: true };
    }
  }
  return { blocks: regionBlocks(text, recordRegions, rq), structured: false };
}

function regionBlocks(text: string, recordRegions: string[], rq: RegionQuery | null): GoatBlock[] {
  const sections = splitFindings(plainText(text), recordRegions);
  const picked: Array<RegionSection & { focus?: number[] }> = rq ? pickSections(sections, rq) : sections;
  return picked.map((sec) => ({ heading: sec.label, items: sec.items, ...(sec.focus ? { focus: sec.focus } : {}) }));
}

function regionLabel(rq: RegionQuery | null): string {
  if (!rq) return "";
  if (rq.levels.length) return rq.levels.join(", ");
  return rq.regions.join(", ");
}

/**
 * X-ray or MRI/CT. With a region ("lumbar MRI") only that region's findings
 * are shown, in full; without one, every region under its own heading.
 * `onlyIfFound`: return null unless something matches (level-only questions).
 */
function imagingAnswer(ctx: GoatContext, which: "xray" | "mri", rq: RegionQuery | null = null, onlyIfFound = false): GoatAnswer | null {
  // Latest first (done date, then scheduled/sent).
  let list = ctx.imaging
    .filter((i) => (which === "xray" ? i.modality === "X-Ray" : i.modality !== "X-Ray"))
    .sort((a, b) => (b.doneDate || b.scheduledDate || b.sentDate || "").localeCompare(a.doneDate || a.scheduledDate || a.sentDate || ""));
  if (which === "mri" && rq && rq.modalities.length === 1 && (rq.modalities[0] === "MRI" || rq.modalities[0] === "CT")) {
    const only = list.filter((i) => i.modality === rq.modalities[0]);
    if (only.length) list = only;
  }
  const label = which === "xray" ? "X-Ray" : "MRI / CT";
  const narrowed = Boolean(rq && (rq.regions.length || rq.levels.length));
  const only = narrowed ? rq : null;
  const where = regionLabel(rq);
  const lines: string[] = [];
  const groups: GoatAnswerGroup[] = [];
  const elsewhere: string[] = [];
  const flags: string[] = [];
  for (const i of list) {
    const place = [i.center, i.regions.length ? i.regions.join(", ") : ""].filter(Boolean).join(" · ");
    const status = imagingStatus(i, i.doneDate);
    const lead = `${i.modality}${place ? ` (${place})` : ""}: ${status.text}.`;
    const sb = i.findings.trim() ? structuredFindingBlocks(i.findings, i.regions, only) : { blocks: [] as GoatBlock[], structured: false };
    const blocks = sb.blocks;
    if (narrowed && !blocks.length) {
      const covers = i.regions.some((r) => rq!.regions.includes(regionOfWord(r) ?? regionsNamedIn(r)[0] ?? ("" as never)));
      elsewhere.push(
        covers
          ? `${lead} Its findings have no ${where} section.`
          : `${i.modality}${place ? ` (${place})` : ""}: doesn't cover ${where}.`,
      );
      continue;
    }
    if (status.flag) flags.push(status.flag);
    groups.push({ lead, blocks, ...(!i.findings.trim() ? { note: "No findings entered yet." } : {}), ...(sb.structured ? { original: i.findings.trim() } : {}) });
  }
  const panelFindings = which === "xray" ? ctx.xrayFindings : ctx.mriFindings;
  if (panelFindings.trim() && !list.some((i) => i.findings.trim() === panelFindings.trim())) {
    const recordsHaveFindings = list.some((i) => i.findings.trim());
    const short = plainText(panelFindings).trim();
    if (recordsHaveFindings && short.length <= 80) {
      // The case-matrix summary ("Cerv/Lumb/Knee"): one line, and only when no region was asked.
      if (!narrowed) lines.push(`Panel summary: ${short}`);
    } else {
      const sb = structuredFindingBlocks(panelFindings, [], only);
      const blocks = sb.blocks;
      if (blocks.length) groups.push({ lead: `${label} findings (panel):`, blocks, ...(sb.structured ? { original: panelFindings.trim() } : {}) });
      else if (!narrowed) groups.push({ lead: `${label} findings (panel):`, blocks: [{ heading: "", items: splitItems(short) }] });
    }
  }
  if (onlyIfFound && !groups.some((g) => g.blocks.length)) return null;
  if (narrowed && !groups.length) {
    lines.unshift(list.length ? `No ${where} findings in the ${label} panel.` : `No ${label} referrals or findings on file.`);
  } else if (!groups.length && !lines.length) {
    lines.push(`No ${label} referrals or findings on file.`);
  }
  if (elsewhere.length) lines.push(...(groups.length ? [`Also on file: ${elsewhere.join(" ")}`] : elsewhere));
  const studies = groups.filter((g) => g.blocks.length).length;
  if (studies > 1 && !narrowed) lines.unshift(`${studies} ${which === "xray" ? "X-rays" : "MRI/CT studies"} on file — latest first. Ask about one (e.g. "lumbar MRI") to see just that one.`);
  return {
    title: narrowed ? `${label} · ${where}` : label,
    lines,
    groups: groups.length ? groups : undefined,
    source: `${label} panel`,
    section: which,
    flag: [...new Set(flags)].join(" ") || undefined,
  };
}

function recommendationBlocks(text: string): GoatBlock[] {
  return regionBlocks(text, [], null).map((b) => ({ ...b, heading: b.heading || "Recommendations" }));
}

function specialistAnswer(ctx: GoatContext, question = ""): GoatAnswer {
  const lines: string[] = [];
  const groups: GoatAnswerGroup[] = [];
  const flags: string[] = [];
  for (const s of ctx.specialists) {
    let status = imagingStatus(s, s.completedDate);
    // Box still says "referral sent" / "scheduled" / "done, waiting on the report", but their report
    // is in the files (the same file list and doctor matcher as the chat answer and the Suggestion).
    const noReportDates = !s.refused && !dayStamp(s.reportReceivedDate) && !dayStamp(s.reportReviewedDate);
    if (noReportDates && s.name && ctx.files?.length) {
      const sentDay = dayStamp(s.sentDate);
      const sent = sentDay === null ? "" : new Date(sentDay * 86_400_000).toISOString().replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$2/$3/$1");
      const person = (ctx.people ?? []).find((p) => providerNameCore(p.name).toLowerCase() === providerNameCore(s.name).toLowerCase());
      const rep = reportFromDoctor(ctx.files, s.name, sent, person ? isPmPerson(person) : true);
      if (rep) {
        const completed = dayStamp(s.completedDate) !== null;
        status = completed
          ? {
              text: `seen ${shown(s.completedDate)} — report ${rep.dateLabel} ${rep.date} (${rep.name})`,
              flag: `${s.name}'s report is in Patient Files, but Report Received isn't filled in on the referral. You can fill it in in the Specialist box.`,
            }
          : {
              text: `seen — report ${rep.dateLabel} ${rep.date} (${rep.name})`,
              flag: `${s.name}'s report is in Patient Files, but the referral isn't marked completed. You can mark it completed in the Specialist box.`,
            };
      }
    }
    if (status.flag) flags.push(status.flag);
    groups.push({
      lead: `${s.name || "Specialist"}: ${status.text.replace(/^done/, "seen")}.`,
      blocks: s.recommendations.trim() ? recommendationBlocks(s.recommendations) : [],
    });
  }
  if (ctx.specialistRecommendations.trim() && !ctx.specialists.some((s) => s.recommendations.trim() === ctx.specialistRecommendations.trim())) {
    groups.push({ lead: "Recommendations (panel):", blocks: recommendationBlocks(ctx.specialistRecommendations) });
  }
  // Empty Specialist box: never "none on file" when referral / report files exist — use their facts.
  if (!groups.length && ctx.files?.length) {
    let facts = factsForFiles(ctx.files).filter((f) => f.docType === "referral" || f.docType === "specialist report");
    // A specialty was asked ("ortho"): only that specialty's files (by Contacts specialty or file text).
    const spec = SPECIALTIES.find((x) => x.ask.test(question));
    if (spec && facts.length) {
      const docs = (ctx.people ?? []).filter((p) => spec.match.test(p.specialty ?? "")).map((p) => p.name.replace(/\b(dr|md|do)\b\.?/gi, " ").split(/[\s,]+/).filter((w) => w.length >= 4).pop()?.toLowerCase() ?? "").filter(Boolean);
      facts = facts.filter((f) => f.specialty === spec.label || docs.some((d) => f.fileName.toLowerCase().includes(d) || f.doctor.toLowerCase().includes(d)));
      if (!facts.length) return { title: "Specialist referrals", lines: [`I didn't find a ${spec.label} referral or report in the Specialist box or the patient files.`], source: "Specialist panel + Patient Files", section: "specialist" };
    }
    if (facts.length) {
      for (const f of facts) {
        const date = f.docType === "referral" ? f.dates.find((d) => d.label === "referral")?.date || f.mainDate : f.mainDate;
        lines.push(`${f.docType === "referral" ? "Referral" : "Report"}${f.doctor ? ` — ${f.doctor}` : ""}${f.specialty ? ` (${f.specialty})` : ""}: ${date ? `${f.docType === "referral" ? "referred on" : "seen on"} ${date}` : "no date found"} (${f.fileName}).`);
      }
      lines.push("The Specialist box is empty; this is from the patient files.");
      return { title: "Specialist referrals", lines, source: `Patient Files — ${facts.map((f) => f.fileName).join(", ")}`, section: "specialist", fileId: facts[0].fileId, sources: facts.map((f) => ({ fileId: f.fileId, name: f.fileName })) };
    }
  }
  if (!groups.length) lines.push("No specialist referrals on file.");
  return {
    title: "Specialist referrals",
    lines,
    groups: groups.length ? groups : undefined,
    source: "Specialist panel",
    section: "specialist",
    flag: [...new Set(flags)].join(" ") || undefined,
  };
}

function planAnswer(ctx: GoatContext, today: number): GoatAnswer {
  if (ctx.plans === null) return hidden("Treatment plan", "treatmentPlan");
  if (!ctx.plans.length) {
    return { title: "Treatment plan", lines: ["No treatment plan set up yet."], source: "Treatment Plan", section: "treatmentPlan" };
  }
  const days = attendedDays(ctx);
  const lines: string[] = [];
  const sorted = [...ctx.plans].sort((a, b) => (dayStamp(b.startDate) ?? 0) - (dayStamp(a.startDate) ?? 0));
  for (const p of sorted) {
    const start = dayStamp(p.startDate);
    const end = dayStamp(p.endDate);
    const current = p.active && start !== null && end !== null && start <= today && today <= end;
    const label = current ? "Current plan" : p.active ? "Plan" : "Inactive plan";
    lines.push(`${label}: ${shown(p.startDate)} → ${shown(p.endDate)}${p.weekdays.length ? `, ${p.weekdays.join("/")}` : ""}.`);
    if (p.regions.length) lines.push(`Regions: ${p.regions.join(", ")}.`);
    if (start !== null && end !== null) {
      const seen = days.filter((d) => d >= start && d <= Math.min(end, today)).length;
      const ahead = upcoming(ctx, today).filter((a) => {
        const s = dayStamp(a.date);
        return s !== null && s <= end;
      }).length;
      lines.push(`${seen} visit${seen === 1 ? "" : "s"} so far in this plan${ahead ? `, ${ahead} more scheduled` : ""}.`);
    }
  }
  return { title: "Treatment plan", lines, source: "Treatment Plan", section: "treatmentPlan" };
}

function diagnosisAnswer(ctx: GoatContext): GoatAnswer {
  if (ctx.diagnoses === null) return hidden("Diagnoses", "diagnosis");
  return {
    title: "Diagnoses",
    lines: ctx.diagnoses.length
      ? ctx.diagnoses.map((d) => [d.code, d.description].filter(Boolean).join(" — "))
      : ["No diagnoses added yet."],
    source: "Diagnosis",
    section: "diagnosis",
  };
}

function billingAnswer(ctx: GoatContext): GoatAnswer {
  if (ctx.billing === null) return hidden("Billing", "details");
  const b = ctx.billing;
  const lines = [
    `Billed: ${money(b.billed) || "not entered"}.`,
    `Paid: ${money(b.paid) || "not entered"}${dayStamp(b.paidDate) !== null ? ` on ${shown(b.paidDate)}` : ""}.`,
  ];
  const num = (v: string) => Number.parseFloat(String(v ?? "").replace(/[$,\s]/g, ""));
  const billed = num(b.billed);
  if (Number.isFinite(billed) && billed > 0) {
    const bal = billed - (Number.isFinite(num(b.paid)) ? num(b.paid) : 0);
    lines.unshift(`Balance: ${bal.toLocaleString("en-US", { style: "currency", currency: "USD" })}.`);
  }
  if (dayStamp(b.rbSent) !== null) lines.push(`R&B sent: ${shown(b.rbSent)}.`);
  if (dayStamp(b.redReqSigned ?? "") !== null) lines.push(`RedReq signed: ${shown(b.redReqSigned ?? "")}.`);
  return { title: "Billing", lines, source: "Additional Details", section: "details" };
}

function caseAnswer(ctx: GoatContext): GoatAnswer {
  return {
    title: "Case",
    lines: [
      `Attorney: ${ctx.attorney.trim() || "none entered"}.`,
      `Case status: ${ctx.caseStatus.trim() || "not set"}.`,
      `Lien: ${ctx.lien.trim() || "not set"}.`,
      ctx.review.trim() ? `Review: ${ctx.review.trim()}.` : "",
      ctx.isCashPatient ? "Cash patient." : "",
    ].filter(Boolean),
    source: "Patient info",
    section: "info",
  };
}

function contactAnswer(ctx: GoatContext, today: number): GoatAnswer {
  const dob = dayStamp(ctx.dob);
  let age = "";
  if (dob !== null) {
    const b = new Date(dob * 86_400_000);
    const t = new Date(today * 86_400_000);
    let years = t.getUTCFullYear() - b.getUTCFullYear();
    if (t.getUTCMonth() < b.getUTCMonth() || (t.getUTCMonth() === b.getUTCMonth() && t.getUTCDate() < b.getUTCDate())) years--;
    age = ` (age ${years})`;
  }
  return {
    title: "Contact",
    lines: [
      `Phone: ${ctx.phone && ctx.phone !== "-" ? ctx.phone : "not entered"}.`,
      `Email: ${ctx.email.trim() || "not entered"}.`,
      `Address: ${ctx.address.trim() || "not entered"}.`,
      `Date of birth: ${dob === null ? "not entered" : `${fmtDay(dob)}${age}`}.`,
    ],
    source: "Patient info",
    section: "info",
  };
}

function notesAnswer(ctx: GoatContext): GoatAnswer {
  if (ctx.notes === null) return hidden("Case notes", "notes");
  return {
    title: "Case notes",
    lines: [ctx.notes.trim() ? plainText(ctx.notes).trim() : "No case notes yet."],
    source: "Notes",
    section: "notes",
  };
}

function priorCareAnswer(ctx: GoatContext): GoatAnswer {
  return {
    title: "Prior care",
    lines: [ctx.priorCare.trim() ? plainText(ctx.priorCare).trim() : "Nothing entered for prior care."],
    source: "Patient info",
    section: "info",
  };
}

// ---------------------------------------------------------------------------
// Decompression sessions
// ---------------------------------------------------------------------------

export { decompRegions, isDecompression, type DecompRegion };
const DECOMP_REGIONS: DecompRegion[] = ["Lumbar", "Cervical", "Thoracic"];

interface DecompDay {
  stamp: number;
  regions: Set<DecompRegion>;
  /** Picked levels / programs as written, e.g. "L5-S1", "Lumbar (flat)". */
  details: Set<string>;
  sources: Set<string>;
}

interface DecompData {
  done: DecompDay[];
  upcoming: Array<{ stamp: number; regions: DecompRegion[]; time: string }>;
  /** Appointments that didn't happen (or weren't marked), with their regions. */
  missed: Array<{ kind: "canceled" | "noShow" | "pastUnmarked"; regions: DecompRegion[] }>;
}

function collectDecompression(ctx: GoatContext, today: number): DecompData {
  const days = new Map<number, DecompDay>();
  const day = (stamp: number) => {
    let d = days.get(stamp);
    if (!d) {
      d = { stamp, regions: new Set(), details: new Set(), sources: new Set() };
      days.set(stamp, d);
    }
    return d;
  };
  for (const e of ctx.encounters ?? []) {
    const stamp = dayStamp(e.date);
    if (stamp === null) continue;
    const typeHit = isDecompression(e.type);
    const runs = e.treatments.filter((t) => isDecompression(t.name));
    const charges = e.charges.filter((c) => c.code.trim().toUpperCase() === "S9090" || isDecompression(c.name));
    if (!typeHit && !runs.length && !charges.length) continue;
    const d = day(stamp);
    if (typeHit) {
      d.sources.add("encounter type");
      decompRegions(e.type).forEach((r) => d.regions.add(r));
    }
    for (const run of runs) {
      d.sources.add(`${run.name} in the note`);
      decompRegions(run.name).forEach((r) => d.regions.add(r));
      for (const answer of run.answers) {
        const found = decompRegions(answer);
        if (found.length) {
          found.forEach((r) => d.regions.add(r));
          // Short picks ("L5-S1", "Lumbar (flat)") are shown; long free text isn't.
          if (answer.trim().length <= 40) d.details.add(answer.trim());
        }
      }
    }
    for (const c of charges) {
      d.sources.add(c.code ? `${c.code} charge` : "charge");
      decompRegions(c.name).forEach((r) => d.regions.add(r));
    }
  }
  const out: DecompData = { done: [], upcoming: [], missed: [] };
  for (const a of ctx.appointments ?? []) {
    if (!isDecompression(a.type)) continue;
    const stamp = dayStamp(a.date);
    if (stamp === null) continue;
    const status = norm(a.status);
    if (ATTENDED.has(status)) {
      const d = day(stamp);
      d.sources.add("appointment");
      decompRegions(a.type).forEach((r) => d.regions.add(r));
    } else if (status === "canceled" || status === "cancelled") {
      out.missed.push({ kind: "canceled", regions: decompRegions(a.type) });
    } else if (status === "no show") {
      out.missed.push({ kind: "noShow", regions: decompRegions(a.type) });
    } else if (UPCOMING.has(status)) {
      if (stamp >= today) out.upcoming.push({ stamp, regions: decompRegions(a.type), time: a.startTime });
      else if (!days.has(stamp)) out.missed.push({ kind: "pastUnmarked", regions: decompRegions(a.type) });
    }
  }
  out.done = [...days.values()].sort((a, b) => a.stamp - b.stamp);
  out.upcoming.sort((a, b) => a.stamp - b.stamp || a.time.localeCompare(b.time));
  return out;
}

/** One session per region per day (cervical + lumbar on one day = 2); a day with no region named = 1. */
function sessionsOn(d: DecompDay, region: DecompRegion | null): number {
  if (region) return d.regions.has(region) ? 1 : 0;
  return Math.max(1, d.regions.size);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function decompressionAnswer(ctx: GoatContext, today: number, region: DecompRegion | null): GoatAnswer {
  const title = region ? `${region} decompression` : "Decompression sessions";
  if (ctx.appointments === null && ctx.encounters === null) return hidden(title, "appointments");
  const data = collectDecompression(ctx, today);
  const label = region ? `${region.toLowerCase()} decompression` : "decompression";
  const days = data.done.filter((d) => sessionsOn(d, region) > 0);
  const total = days.reduce((n, d) => n + sessionsOn(d, region), 0);
  const lines: string[] = [];
  const flags: string[] = [];

  if (!total) {
    lines.push(`No ${label} sessions found in the appointments or encounter notes.`);
  } else {
    const first = days[0].stamp;
    const last = days[days.length - 1].stamp;
    lines.push(
      `${plural(total, `${label} session`)} done${region ? "" : ` on ${plural(days.length, "day")}`}: first ${fmtDay(first)}, last ${fmtDay(last)} (${relative(last, today)}).`,
    );
  }
  if (!region && total) {
    const parts = DECOMP_REGIONS.map((r) => [r, data.done.filter((d) => d.regions.has(r)).length] as const)
      .filter(([, n]) => n > 0)
      .map(([r, n]) => `${r} ${n}`);
    const unknown = data.done.filter((d) => d.regions.size === 0).length;
    if (unknown) parts.push(`region not recorded ${unknown}`);
    if (parts.length) lines.push(`By region: ${parts.join(" · ")}.`);
  }
  if (region) {
    const others = DECOMP_REGIONS.filter((r) => r !== region)
      .map((r) => [r, data.done.filter((d) => d.regions.has(r)).length] as const)
      .filter(([, n]) => n > 0)
      .map(([r, n]) => `${r.toLowerCase()} ${n}`);
    const unknown = data.done.filter((d) => d.regions.size === 0).length;
    if (others.length) lines.push(`Also on file: ${others.join(", ")}.`);
    if (unknown) {
      lines.push(`${plural(unknown, "other decompression day")} ${unknown === 1 ? "doesn't" : "don't"} say which region, so ${unknown === 1 ? "it isn't" : "they aren't"} counted here.`);
    }
  }
  const upcoming = data.upcoming.filter((u) => !region || u.regions.includes(region));
  if (upcoming.length) {
    const next = upcoming[0];
    lines.push(
      `${upcoming.length} more scheduled; next ${fmtDay(next.stamp)}${next.time ? ` at ${fmtTime(next.time)}` : ""} (${relative(next.stamp, today)}).`,
    );
  }
  const missed = data.missed.filter((m) => !region || m.regions.includes(region));
  const canceled = missed.filter((m) => m.kind === "canceled").length;
  const noShow = missed.filter((m) => m.kind === "noShow").length;
  const pastUnmarked = missed.filter((m) => m.kind === "pastUnmarked").length;
  if (canceled || noShow) {
    lines.push(`Not counted: ${[canceled ? `${canceled} canceled` : "", noShow ? `${noShow} no-show` : ""].filter(Boolean).join(", ")} ${label} appointment${canceled + noShow === 1 ? "" : "s"}.`);
  }
  if (pastUnmarked) flags.push(`${plural(pastUnmarked, `past ${label} appointment`)} still marked Scheduled.`);
  if (!total && ctx.plans?.some((p) => p.regions.some(isDecompression))) {
    lines.push("The treatment plan includes decompression, but no sessions are recorded yet.");
  }
  if (days.length) {
    const MAX = 12;
    const recent = days.slice(-MAX).reverse();
    const rows = recent.map((d) => {
      // "Lumbar L5-S1", "Cervical (flat)": the region plus whatever was picked for it.
      const regions =
        [...d.regions]
          .map((r) => {
            const extras = [...d.details]
              .filter((x) => decompRegions(x).includes(r) && x.toLowerCase() !== r.toLowerCase())
              .map((x) => (x.toLowerCase().startsWith(r.toLowerCase()) ? x.slice(r.length).trim() : x));
            return extras.length ? `${r} ${extras.join(", ")}` : r;
          })
          .join(" + ") || "region not recorded";
      return `• ${fmtDay(d.stamp)}: ${regions}. From: ${[...d.sources].join(", ")}`;
    });
    if (days.length > MAX) rows.push(`…and ${plural(days.length - MAX, "earlier day")}.`);
    lines.push(`Dates, newest first:\n${rows.join("\n")}`);
  }
  if (ctx.encounters === null) lines.push("Encounter notes are hidden for your account, so this counts appointments only.");
  return {
    title,
    lines,
    source: "Appointments / Encounters (appointment type, decompression macro, S9090 charge)",
    section: "appointments",
    flag: flags.join(" ") || undefined,
  };
}

// ---------------------------------------------------------------------------
// Searching the page's own text
// ---------------------------------------------------------------------------

/** The complete sentence(s) / numbered item(s) that match — never cut mid-sentence. */
function snippetAround(text: string, matchers: TermMatcher[]): string {
  const units: string[] = [];
  for (const u of splitItems(text)) {
    const prev = units[units.length - 1];
    // A bare label ("Lumbar:") goes with the item after it.
    if (prev !== undefined && prev.length <= 60 && /:$/.test(prev)) units[units.length - 1] = `${prev} ${u}`;
    else units.push(...(u.length > 320 ? u.split(/(?<=[.;!?])\s+(?=[A-Z0-9(])/) : [u]));
  }
  const hit = units.filter((u) => matchers.some((m) => m.test(u)));
  const shown = (hit.length ? hit : units).slice(0, 2);
  const more = hit.length > 2 ? ` (+${hit.length - 2} more)` : "";
  return `${shown.join(" ")}${more}`;
}

/** One point per word / synonym group found (whole words only). */
function scoreText(text: string, matchers: TermMatcher[]): number {
  return matchers.reduce((n, m) => (m.test(text) ? n + 1 : n), 0);
}

function searchPage(ctx: GoatContext, terms: TermMatcher[]): GoatHit[] {
  if (!terms.length) return [];
  const hits: GoatHit[] = [];
  const add = (
    kind: GoatHit["kind"],
    title: string,
    raw: string,
    date: string | null,
    section: GoatSection,
    encounterId?: string,
  ) => {
    // Match and show readable text only; tags and attributes never count.
    const text = plainText(raw ?? "");
    if (!text.trim()) return;
    const score = scoreText(text, terms);
    if (score > 0) hits.push({ kind, title, snippet: snippetAround(text, terms), date, section, encounterId, score });
  };
  if (ctx.notes !== null) add("Note", "Case notes", ctx.notes, null, "notes");
  for (const a of ctx.alerts) add("Alert", "Patient alert", a, null, "info");
  add("Prior care", "Prior care", ctx.priorCare, null, "info");
  for (const i of ctx.imaging) {
    add(i.modality === "X-Ray" ? "X-Ray findings" : "MRI/CT findings", `${i.modality}${i.center ? ` · ${i.center}` : ""}`, i.findings, i.doneDate || i.sentDate || null, i.modality === "X-Ray" ? "xray" : "mri");
  }
  if (!ctx.imaging.some((i) => i.modality === "X-Ray" && i.findings.trim() === ctx.xrayFindings.trim())) {
    add("X-Ray findings", "X-Ray findings", ctx.xrayFindings, null, "xray");
  }
  if (!ctx.imaging.some((i) => i.modality !== "X-Ray" && i.findings.trim() === ctx.mriFindings.trim())) {
    add("MRI/CT findings", "MRI / CT findings", ctx.mriFindings, null, "mri");
  }
  for (const s of ctx.specialists) add("Specialist", s.name || "Specialist", s.recommendations, s.completedDate || s.sentDate || null, "specialist");
  add("Specialist", "Specialist recommendations", ctx.specialistRecommendations, null, "specialist");
  for (const a of ctx.appointments ?? []) {
    if (a.note?.trim()) add("Appointment", `${shown(a.date)}${a.type ? ` · ${a.type}` : ""} · ${a.status}`, a.note, a.date, "appointments");
  }
  for (const e of ctx.encounters ?? []) {
    const sections: Array<[string, string]> = [
      ["S", e.soap.subjective],
      ["O", e.soap.objective],
      ["A", e.soap.assessment],
      ["P", e.soap.plan],
    ];
    for (const [letter, text] of sections) {
      add("SOAP", `${e.date} · ${letter}${e.type ? ` · ${e.type}` : ""}`, text, e.date, "appointments", e.id || undefined);
    }
  }
  return hits.sort((a, b) => b.score - a.score || (dayStamp(b.date ?? "") ?? 0) - (dayStamp(a.date ?? "") ?? 0));
}

// ---------------------------------------------------------------------------

function attachPendingFiles(result: GoatResult, files: GoatFile[] | null | undefined): GoatResult {
  const note = pendingFilesNote(files);
  if (!note) return result;
  const already = [...result.answers.flatMap((a) => a.lines), ...(result.files?.notes ?? [])].some((line) => /isn'?t read yet|aren'?t read yet/i.test(line));
  if (already) return result;
  if (!result.answers.length) {
    return {
      ...result,
      answers: [{ title: "Patient files", lines: [note], source: "Patient Files", section: "info" }],
    };
  }
  const [first, ...rest] = result.answers;
  return { ...result, answers: [{ ...first, lines: [...first.lines, note] }, ...rest] };
}

export function askGoat(ctx: GoatContext, question: string): GoatResult {
  // Two questions in one ("when was the xray and when is the next visit"): answer each, in order.
  const parts = findReferralFacts(ctx, question) ? [question] : splitQuestion(question);
  if (parts.length < 2) return attachPendingFiles(askGoatOne(ctx, question), ctx.files);
  const results = parts.map((p) => askGoatOne(ctx, p));
  const answers: GoatAnswer[] = [];
  results.forEach((r, i) => {
    if (!r.answers.length) answers.push({ title: "Not found", lines: [`I couldn't find an answer to "${parts[i]}" in this patient's page or files.`], source: "G.O.A.T.", section: "info" });
    for (const a of r.answers) if (!answers.some((x) => x.title === a.title)) answers.push(a);
  });
  const withFiles = results.find((r) => r.files && r.files.matches.length) ?? results[0];
  return attachPendingFiles({
    answers,
    hits: results.flatMap((r) => r.hits).slice(0, 5),
    terms: [...new Set(results.flatMap((r) => r.terms))],
    files: withFiles.files,
    filesFirst: false,
    highlight: [...new Set(results.flatMap((r) => r.highlight))],
    sourcesCollapsed: true,
  }, ctx.files);
}

function askGoatOne(ctx: GoatContext, question: string): GoatResult {
  const tokens = tokenize(question);
  const text = question.toLowerCase();
  const today = dayStamp(ctx.today) ?? Math.floor(Date.now() / 86_400_000);
  const answers: GoatAnswer[] = [];
  const push = (a: GoatAnswer) => {
    if (!answers.some((x) => x.title === a.title)) answers.push(a);
  };

  // A specialist's visit with ROM / recommendations comes before the referral sentence.
  if (ctx.files?.length) {
    const sv = specialistVisitFactsAnswer(ctx, question, factsForFiles(ctx.files));
    if (sv) {
      const filesRes = answerFromFiles(ctx.files, { question, words: [], asked: [], allGroups: ctx.termGroups ?? [], people: ctx.people ?? [], region: parseRegionQuery(question, []) });
      return { answers: [sv], hits: [], terms: [], files: filesRes, filesFirst: false, highlight: [], sourcesCollapsed: true };
    }
  }
  // "When was X referred to PM and when did they go?" → one sentence from the Specialist box or the files.
  const refFacts = findReferralFacts(ctx, question);
  const refAnswer: GoatAnswer | null = refFacts
    ? {
        title: "Referral & visit",
        lines: [isSpecialistStatusQuestion(question) ? specialistStatusSentence(refFacts, ctx.patientName, refFacts.specialty) : referralSentence(refFacts)],
        source: refFacts.fromBox && !refFacts.referralFile && !refFacts.visitFile
          ? "Specialist panel"
          : `Patient Files — ${[refFacts.referralFile?.name, refFacts.visitFile?.name].filter(Boolean).join(", ")}${refFacts.fromBox ? " + Specialist panel" : ""}`,
        section: "specialist",
        fileId: refFacts.referralFile?.fileId ?? refFacts.visitFile?.fileId,
        sources: [refFacts.referralFile, refFacts.visitFile].filter((f): f is { fileId: string; name: string } => !!f),
      }
    : null;

  // "Has Rudy been scheduled for PM yet": yes or no from the referral data, never a booking.
  if (!refAnswer && isSpecialistStatusQuestion(question) && SPECIALTIES.some((s) => s.ask.test(question))) {
    const asked = SPECIALTIES.find((s) => s.ask.test(question))?.label ?? "";
    return {
      answers: [{ title: "Referral & visit", lines: [specialistStatusSentence(null, ctx.patientName, asked)], source: "Specialist panel and Patient Files", section: "specialist" }],
      hits: [], terms: [], files: null, filesFirst: false, highlight: [], sourcesCollapsed: true,
    };
  }

  // Quick plain answers from the per-file facts (imaging date + findings, a specialist's visit + ROM / recs).
  // Also when there are no files: the filled-in MRI / X-ray Section alone is answered level by level, in full.
  if (!refAnswer && (ctx.files?.length || (ctx.imaging ?? []).some((i) => (i.findings ?? "").trim()))) {
    const facts = factsForFiles(ctx.files ?? []);
    const direct = imagingFactsAnswer(ctx, question, facts);
    if (direct) {
      const filesRes = ctx.files?.length ? answerFromFiles(ctx.files, { question, words: [], asked: [], allGroups: ctx.termGroups ?? [], people: ctx.people ?? [], region: parseRegionQuery(question, []) }) : null;
      return { answers: [direct], hits: [], terms: [], files: filesRes, filesFirst: false, highlight: [], sourcesCollapsed: true };
    }
  }

  const asksGap = has(tokens, ["gap", "break", "lapse", "stopped", "missed"]) || text.includes("no visit");
  const visitWords = has(tokens, ["visit", "appointment", "appt", "seen", "came", "come", "scheduled", "schedule", "booked", "encounter"]);
  const focus: "next" | "last" | "first" | null = has(tokens, ["next", "upcoming", "coming"])
    ? "next"
    : has(tokens, ["last", "recent", "latest", "previous"])
      ? "last"
      : tokens.includes("first") && !has(tokens, ["injur", "accident", "exam"])
        ? "first"
        : null;
  const asksCount = text.includes("how many") || text.includes("so far") || has(tokens, ["count", "total"]);

  const asksDecomp = has(tokens, ["decomp", "decompress"]) || text.includes("spinal decompression");
  if (asksDecomp) {
    // "lumbar decompression", "L/S decompression", "neck decompression", …
    const asked = decompRegions(question);
    if (asked.length) asked.forEach((r) => push(decompressionAnswer(ctx, today, r)));
    else push(decompressionAnswer(ctx, today, null));
  }

  // One by one: "when did they cancel", "which were no-shows", "last Discharge", "list new patient visits".
  const apptList = appointmentListAnswer(ctx.appointments, question, today, { groups: ctx.termGroups ?? [], visitWords });
  if (apptList) push(apptList);

  if (asksGap) push(gapsAnswer(ctx, today));
  if (!asksGap && !(asksDecomp && !visitWords) && (visitWords || (focus && !has(tokens, ["xray", "mri", "specialist", "plan"])) || (asksCount && !has(tokens, ["bill", "diagnos", "case", "submit", "check", "todo", "task", "contact", "attorney"])))) {
    // A hidden Visits section only answers a question that is actually about visits,
    // never a stray "how many" (that question is about something else).
    if (ctx.appointments !== null || visitWords) push(visitsAnswer(ctx, today, focus));
  }
  if (has(tokens, ["doi", "injur", "accident", "loss", "crash", "initial", "ie", "exam", "discharg"]) || text.includes("date of")) {
    push(datesAnswer(ctx, today));
  }
  const asksXray = has(tokens, ["xray", "radiograph"]);
  const asksMri = has(tokens, ["mri", "ct", "scan"]);
  // Synonym groups the question uses (Settings → G.O.A.T.): "ROM" brings in
  // flexion/extension/…, "PM" brings in pain management and the PM doctor.
  const groups = ctx.termGroups ?? [];
  const asked = groupsInQuestion(question, groups);
  const people = ctx.people ?? [];
  const askedTerms = asked.flatMap((g) => g.terms);
  const isFindingsGroup = (g: GoatTermGroup) => g.terms.some((t) => /^(findings|impression)$/i.test(t));
  const isImagingGroup = (g: GoatTermGroup) => g.terms.some((t) => /^(x-?ray|mri|ct|imaging)$/i.test(t));
  const specialistWords =
    has(tokens, ["specialist", "referr", "refer", "consult", "pm", "ortho", "neuro", "recommend"]) || text.includes("pain management");
  // "Findings" means imaging only when nothing else is named ("PM findings", "ROM findings" aren't imaging).
  // Body regions / levels ("lumbar", "C/S", "L5-S1") narrow imaging answers.
  const rq = parseRegionQuery(question, asked);
  const narrowed = rq.regions.length > 0 || rq.levels.length > 0;
  // A doctor named in the question ("Haroutunian impression") means their report, not imaging.
  // (surname, or "dr armen" / first name — goat-docs personNamedIn)
  const personNamed = people.some((p) => personNamedIn(question, p));
  const otherTopic =
    specialistWords || personNamed || asked.some((g) => !isFindingsGroup(g) && !isImagingGroup(g) && !isRegionGroup(g));
  const asksImaging = has(tokens, ["imaging", "radiology"]) || (has(tokens, ["findings", "impression"]) && !otherTopic);
  const xrayAsked = asksXray || rq.modalities.includes("X-Ray");
  const mriAsked = asksMri || rq.modalities.includes("MRI") || rq.modalities.includes("CT");
  const ask = (which: "xray" | "mri", onlyIfFound: boolean) => {
    const a = imagingAnswer(ctx, which, rq, onlyIfFound);
    if (a) push(a);
  };
  // Range of motion from a report: "ROM for cervical and lumbar from dr armen".
  const asksRom =
    asked.some((g) => g.terms.some((t) => /^(range of motion|rom)$/i.test(t))) ||
    /\b(range of motion|rom|flexion|extension|lateral bending|lateral rotation)\b/i.test(question);
  let romShown = false;
  if (asksRom && ctx.files && ctx.files.length) {
    const words = [...new Set(tokens.filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !STEERING.has(t)))];
    const rom = romFromFiles(ctx.files, { question, words, asked, allGroups: groups, people, region: rq });
    if (rom) {
      const regionsAsked = rq.regions.length ? ` · ${rq.regions.join(", ")}` : "";
      if (rom.file && rom.blocks.length) {
        romShown = true;
        push({
          title: `Range of motion${regionsAsked}`,
          lines: [],
          groups: [
            {
              lead: `${rom.who.length ? `${rom.who.join(" / ")} — ` : ""}${rom.file.name}`,
              blocks: sortByRegion(rom.blocks, (b) => b.heading || b.items[0] || "", ctx.recFormat?.regionOrder).map((b) => ({ ...b, plain: true })),
              note: rom.notes.join(" ") || undefined,
            },
          ],
          source: `Patient Files — ${rom.file.name} (${rom.file.dateLabel} ${rom.file.date || "—"})`,
          section: "specialist",
        });
      } else {
        push({ title: `Range of motion${regionsAsked}`, lines: rom.notes, source: "Patient Files", section: "specialist" });
      }
    }
  }
  // A doctor's recommendations from their report: "what did dr armen recommend".
  // "recs" / "recos" / "the PM plan" count too ("plan" alone is NoteGoat's Treatment Plan unless a doctor is named).
  const asksRecs =
    /\b(recommend\w*|recs?|recos?|reccs?|suggest\w*|advis\w*|orders?|planned interventions?|next steps?|treatment options?|alternatives?)\b/i.test(question) ||
    (/\bplan\b/i.test(question) && !/\btreatment plan\b/i.test(question) && (personNamed || /\b(pm|pain management|specialist|ortho\w*|neuro\w*|dr\.?)\b/i.test(question)));
  let recsShown = false;
  if (asksRecs && ctx.files && ctx.files.length) {
    const words = [...new Set(tokens.filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !STEERING.has(t)))];
    const rec = recommendationsFromFiles(ctx.files, { question, words, asked, allGroups: groups, people, region: rq }, ctx.recFormat);
    if (rec) {
      if (rec.file && rec.blocks.length) {
        romShown = true; // structured answer first, raw file lines after
        recsShown = true;
      }
      push(
        rec.file && rec.blocks.length
          ? {
              title: "Recommendations",
              lines: [],
              groups: [
                {
                  lead: `${rec.who.length ? `${rec.who.join(" / ")} — ` : ""}${rec.file.name}`,
                  blocks: rec.blocks.map((b) => ({ ...b, plain: true })),
                  note: rec.notes.join(" ") || undefined,
                },
              ],
              source: `Patient Files — ${rec.file.name} (${rec.file.dateLabel} ${rec.file.date || "—"})`,
              section: "specialist",
              copyText: rec.text,
            }
          : { title: "Recommendations", lines: rec.notes, source: "Patient Files", section: "specialist" },
      );
    }
  }
  if (xrayAsked || (asksImaging && !mriAsked)) ask("xray", false);
  if (mriAsked || (asksImaging && !xrayAsked)) ask("mri", false);
  // "L5-S1?" / "lumbar disc" (no imaging word): show imaging cards that mention it.
  if (!xrayAsked && !mriAsked && !asksImaging && narrowed && !specialistWords && (rq.levels.length || !asked.some((g) => !isRegionGroup(g)))) {
    ask("mri", true);
    ask("xray", true);
  }
  if (specialistWords) push(specialistAnswer(ctx, question));
  if (has(tokens, ["plan", "frequency", "weekly", "week", "regions"]) || text.includes("treatment plan")) push(planAnswer(ctx, today));
  if (has(tokens, ["diagnos", "dx", "icd", "code", "codes"])) push(diagnosisAnswer(ctx));
  if (has(tokens, ["bill", "charge", "balance", "paid", "payment", "owe", "money", "cost", "amount", "rb", "reduction"])) push(billingAnswer(ctx));
  if (has(tokens, ["attorney", "lawyer", "firm", "law", "lien", "review", "cash"]) || text.includes("case status") || text.includes("status of the case")) {
    push(caseAnswer(ctx));
  }
  if (has(tokens, ["phone", "email", "address", "contact", "call", "dob", "birth", "birthday", "age", "old"])) push(contactAnswer(ctx, today));
  // "Was the patient the driver or passenger?", seat belt, pedestrian…
  const mva = mvaRoleAnswer(ctx, question);
  if (mva) push(mva);
  if (has(tokens, ["note", "notes"]) && !mva) push(notesAnswer(ctx));
  if (has(tokens, ["prior", "before", "history"])) push(priorCareAnswer(ctx));

  // Search terms: each asked group as one unit (any synonym counts), plus the
  // question's other words. "Findings" words only count when nothing else is asked.
  const words = [...new Set(tokens.filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !STEERING.has(t)))];
  const searchGroups = asked.filter((g) => !isFindingsGroup(g) || asked.length === 1);
  if (rq.levels.length) searchGroups.push({ id: "level", terms: levelHighlightTerms(rq.levels), updatedAt: "" });
  const covered = new Set([
    ...askedTerms.flatMap((t) => tokenize(t)),
    ...people.filter((p) => personNamedIn(question, p)).flatMap((p) => tokenize(p.name)),
  ]);
  const leftovers = words.filter((w) => !covered.has(w));
  const matchers = [...searchGroups.map((g) => makeMatcher(g.terms)), ...leftovers.map((w) => makeMatcher([w]))];
  const terms = [...new Set([...searchGroups.flatMap((g) => g.terms), ...leftovers])];

  let files =
    ctx.files && ctx.files.length
      ? answerFromFiles(ctx.files, { question, words, asked, allGroups: groups, people, region: rq })
      : null;
  // Recommendations were found, so a word-search "X doesn't mention recs" would be wrong.
  if (files && recsShown) files.notes = files.notes.filter((n) => !/\b(?:doesn't|don't) mention\b/.test(n));
  // "pm findings": the report as a Findings card (recommendations, ROM, exam findings, diagnoses),
  // not the raw line dump. A ROM or recommendations question already has its own card above.
  if (files?.clinical && !asksRom && !asksRecs && files.matches.length && ctx.files) {
    const top = files.matches[0];
    const topFile = ctx.files.find((f) => f.id === top.fileId);
    const card = topFile ? findingsCardFromFile(topFile) : null;
    if (card && card.blocks.length) {
      const others = files.matches.slice(1).map((m) => m.name);
      const note = [...files.notes, others.length ? `Also matched: ${others.join(", ")}.` : ""].filter(Boolean).join(" ");
      answers.unshift({
        title: "Findings",
        lines: [],
        groups: [{ lead: `${top.who.length ? `${top.who.join(" / ")} — ` : ""}${top.name}`, blocks: card.blocks.map((b) => ({ ...b, plain: true })), note: note || undefined }],
        source: `Patient Files — ${top.name} (${top.dateLabel} ${top.date || "—"})`,
        section: "specialist",
        copyText: card.text,
        fileId: top.fileId,
      });
      romShown = true; // structured answer first
      files = null;
    }
  }
  // "Also mentioned": skip what an answer card above already shows in full.
  const shownSections = new Set(answers.filter((a) => a.groups?.length).map((a) => a.section));
  // A region question only wants mentions of that region ("knee MRI" → not a lumbar note about the MRI).
  const regionMatcher = rq.regions.length
    ? makeMatcher([...asked.filter(isRegionGroup).flatMap((g) => g.terms), ...rq.regions, ...levelHighlightTerms(rq.levels)])
    : null;
  const hits = searchPage(ctx, matchers)
    .filter((h) => !(shownSections.has(h.section) && h.kind !== "SOAP" && h.kind !== "Note"))
    .filter((h) => !regionMatcher || regionMatcher.test(h.snippet) || levelsInText(h.snippet).some((l) => rq.levels.includes(l) || regionOfLevelName(l, rq.regions)))
    .slice(0, 5);
  if (refAnswer) {
    // The direct answer replaces the generic visit / dates / specialist-panel cards.
    return { answers: [refAnswer], hits: [], terms, files, filesFirst: false, highlight: [], sourcesCollapsed: true };
  }
  const filesFirst = !romShown && Boolean(files && files.matches.length && (files.matches.some((m) => m.who.length) || !answers.length));
  // "When …" with a direct answer: lead with it; excerpts behind "Show sources".
  const sourcesCollapsed = /\bwhen\b|\bwhat (?:date|day)\b/i.test(question) && answers.length > 0;
  return { answers, hits, terms, files, filesFirst: sourcesCollapsed ? false : filesFirst, highlight: levelHighlightTerms(rq.levels), sourcesCollapsed };
}
