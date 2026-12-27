/**
 * G.O.A.T.+ referral tools for faster referrals (Mike OK'd building, 12/16 3:50 PM).
 *
 *   goat_referral_emails              READ-ONLY, always offered: the specialist's
 *                                     or imaging center's email plus the case
 *                                     attorney's email, in one call.
 *   goat_add_referral                 Step 1 of 2: preview a new Specialist,
 *                                     MRI / CT or X-Ray referral. Saves NOTHING.
 *   goat_confirm_add_referral         Step 2 of 2: adds exactly the previewed entry.
 *   goat_update_referral_sent_date    Step 1 of 2: preview a new Sent Date on one
 *                                     existing referral. Saves NOTHING.
 *   goat_confirm_update_referral_sent_date  Step 2 of 2: saves exactly that change.
 *
 * The saved entry is the same shape the patient page's Add button writes
 * (addSpecialist / saveImagingReferral in patient-case-file.tsx), and the same
 * Case Flow dates go on the case matrix. No PDF is made here: Mike uses the
 * existing Generate PDF on the patient page.
 *
 * The write tools are off unless MCP_CONNECTOR_REFERRAL_WRITES_ENABLED and
 * MCP_CONFIRM_SECRET are set, the office owner turned on "G.O.A.T.+ Write",
 * the person's role can edit the Patient List, and (while
 * MCP_CONNECTOR_DEMO_ONLY is on) the office is the Demo Office. Same gates as
 * the draft MRI referral save (#359).
 *
 * When a patient, contact or referral match is ambiguous, the tool returns the
 * candidates and writes nothing.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { z } from "zod";
import { migrateLegacyCategory } from "@/lib/contact-categories";
import { normalizeReferralList } from "@/lib/imaging-dates";
import { includeImagingFields, specialistIncludesImaging } from "@/lib/specialist-include-imaging";
import { AUTO_NOTES_KEY, buildAutoNote, normalizeAutoNoteSettings, type AutoNoteEventId } from "@/lib/auto-notes";
import { CASE_NOTE_ENTRIES_KEY, makeEntry, normalizeEntries } from "@/lib/case-note-entries";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { OFFICE_SETTINGS_KEY } from "@/lib/mcp/session";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { KEYS, normalizeContacts, type ContactLite } from "@/lib/mcp/records";
import type { PatientRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary, pickPatient } from "@/lib/mcp/tools/read-tools";
import { attorneyWords, displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const NOTHING_SENT = "NoteGoat did not email, fax or text anything. Nothing goes to the attorney, specialist or imaging center unless the person sends it themselves.";
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";

export type ReferralType = "specialist" | "mri_ct" | "xray";
type ImagingMode = "xray" | "mri";
type Laterality = "L" | "R" | "BL";

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const words = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const TYPE_LABEL: Record<ReferralType, string> = { specialist: "Specialist", mri_ct: "MRI / CT", xray: "X-Ray" };
export const COLUMN: Record<ReferralType, "specialist_referrals" | "mri_referrals" | "xray_referrals"> = {
  specialist: "specialist_referrals",
  mri_ct: "mri_referrals",
  xray: "xray_referrals",
};

// ---- Gates --------------------------------------------------------------------

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

export function referralWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving referrals through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return {
      reason: "off",
      message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved.",
    };
  }
  if (caller.access.access("patients") !== "edit") {
    return {
      reason: "role",
      message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit cases in NoteGoat, so G.O.A.T.+ can't change referrals either. Nothing was saved.",
    };
  }
  return null;
}

// ---- Cases and contacts ---------------------------------------------------------

/** One case from a name: open cases first; a closed one only when it's the only match. */
export function pickCase(caller: McpCaller, patients: PatientRowLite[], query: string): ToolResult | { patient: PatientRowLite } {
  const closed = new Set(caller.closedStatuses.map((s) => s.trim().toLowerCase()));
  const open = patients.filter((p) => !closed.has((p.case_status || "").trim().toLowerCase()));
  const first = pickPatient(caller, open, query);
  if ("patient" in first || first.ok) return first;
  return pickPatient(caller, patients, query);
}

/** Top-level category, with legacy free-form categories mapped like the Contacts screen. */
function topCategory(c: ContactLite): string {
  try {
    return migrateLegacyCategory(c.category).category || c.category;
  } catch {
    return c.category;
  }
}
const isSpecialist = (c: ContactLite) => words(topCategory(c)) === "specialist";
const isCenter = (c: ContactLite) => words(topCategory(c)) === "imaging center";
const isAttorney = (c: ContactLite) => words(topCategory(c)) === "attorney";

type Candidate = { contact_id: string; name: string; category: string; specialty: string; email: string };
const toCandidate = (c: ContactLite): Candidate => ({ contact_id: c.id, name: c.name, category: topCategory(c) || "No Category", specialty: c.subCategory, email: c.email });

export type ContactMatch = { ok: true; contact: ContactLite } | { ok: false; question: string; candidates: Candidate[] };

/**
 * The contact must already be in Contacts under the right category:
 * Specialist for specialist referrals, Imaging Center for MRI / CT and X-Ray.
 * An id, or an exact name (ignoring case and punctuation), is used. Anything
 * else comes back as a question with the closest contacts. Never guesses.
 */
export function matchReferralContact(contacts: ContactLite[], type: ReferralType, ref: string): ContactMatch {
  const pool = contacts.filter(type === "specialist" ? isSpecialist : isCenter);
  const kindLabel = type === "specialist" ? "Specialist" : "Imaging Center";
  const want = ref.trim();
  const byId = contacts.find((c) => c.id && c.id === want);
  if (byId) {
    if (pool.includes(byId)) return { ok: true, contact: byId };
    return {
      ok: false,
      question: '"' + byId.name + '" is in Contacts under ' + (topCategory(byId) || "no category") + ", not " + kindLabel + ". Ask which " + kindLabel + " they meant. Nothing was saved.",
      candidates: pool.slice(0, 8).map(toCandidate),
    };
  }
  const w = words(want);
  const exact = pool.filter((c) => words(c.name) === w);
  if (exact.length === 1) return { ok: true, contact: exact[0] };
  if (exact.length > 1) {
    return {
      ok: false,
      question: "More than one " + kindLabel + " in Contacts is named \"" + exact[0].name + "\". Ask which one they mean (give its contact_id). Nothing was saved.",
      candidates: exact.map(toCandidate),
    };
  }
  const elsewhere = contacts.filter((c) => !pool.includes(c) && words(c.name) === w);
  if (elsewhere.length) {
    return {
      ok: false,
      question: '"' + elsewhere[0].name + '" is in Contacts, but filed under ' + (topCategory(elsewhere[0]) || "no category") + ", not " + kindLabel + ". Ask whether they meant a different " + kindLabel + ". Nothing was saved.",
      candidates: [...elsewhere.slice(0, 3), ...pool.slice(0, 6)].map(toCandidate),
    };
  }
  const stop = new Set(["imaging", "center", "centre", "the", "of", "mri", "dr", "doctor", "md", "dc"]);
  const wantWords = w.split(" ").filter((x) => x.length > 1 && !stop.has(x));
  const close = pool.filter((c) => {
    const have = words(c.name).split(" ");
    return wantWords.length > 0 && wantWords.some((x) => have.some((h) => h.startsWith(x) || x.startsWith(h)));
  });
  return {
    ok: false,
    question: close.length
      ? "No " + kindLabel + " in Contacts is named exactly \"" + want + "\". Ask which one of these they mean, then try again with that exact name or contact_id. Nothing was saved."
      : '"' + want + "\" isn't a " + kindLabel + " in this office's Contacts. Ask them to add it in Contacts (category " + kindLabel + ") or pick one that's there. G.O.A.T.+ won't guess or add a contact. Nothing was saved.",
    candidates: (close.length ? close : pool).slice(0, 8).map(toCandidate),
  };
}

function attorneyInfo(contacts: ContactLite[], attorneyRaw: string) {
  const att = attorneyWords(attorneyRaw);
  if (!att.hasAttorney) return { name: "Self (no attorney)", email: "", has: false };
  const matches = contacts.filter((c) => isAttorney(c) && words(c.name) === words(attorneyRaw));
  const withEmail = matches.find((c) => c.email) ?? matches[0];
  return { name: attorneyRaw.trim(), email: withEmail?.email ?? "", has: true };
}

function realDateIso(raw: string, today: string): string | null {
  const iso = parseDateInput(raw, today);
  if (!iso) return null;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

// ---- Body parts (same chips as the patient page) ----------------------------------

const REGION_MODES: Record<string, ImagingMode[]> = {
  Brain: ["mri"],
  Cervical: ["xray", "mri"],
  Thoracic: ["xray", "mri"],
  Lumbar: ["xray", "mri"],
  Chest: ["xray", "mri"],
  Sacrum: ["xray", "mri"],
  Shoulder: ["xray", "mri"],
  Humerus: ["xray"],
  Elbow: ["xray", "mri"],
  Forearm: ["xray"],
  Wrist: ["xray", "mri"],
  Hand: ["xray", "mri"],
  Hip: ["xray", "mri"],
  Femur: ["xray"],
  "Tibula/Fibula": ["xray"],
  Knee: ["xray", "mri"],
  Ankle: ["xray", "mri"],
  Foot: ["xray", "mri"],
};
const LATERAL = new Set(["shoulder", "elbow", "wrist", "hand", "hip", "knee", "ankle", "foot"]);
const SIDE_WORDS: Record<string, Laterality> = {
  l: "L", lt: "L", left: "L", r: "R", rt: "R", right: "R", b: "BL", bl: "BL", both: "BL", bilateral: "BL", bilat: "BL",
};
const SIDE_LABEL: Record<Laterality, string> = { L: "Left", R: "Right", BL: "Both" };
const REGION_ALIASES: Record<string, string> = {
  "c spine": "Cervical", "cervical spine": "Cervical", neck: "Cervical",
  "t spine": "Thoracic", "thoracic spine": "Thoracic", "mid back": "Thoracic", "middle back": "Thoracic", "upper back": "Thoracic",
  "l spine": "Lumbar", "lumbar spine": "Lumbar", "low back": "Lumbar", "lower back": "Lumbar", lumbosacral: "Lumbar",
  head: "Brain", sacral: "Sacrum",
  shoulders: "Shoulder", knees: "Knee", hips: "Hip", wrists: "Wrist", ankles: "Ankle", elbows: "Elbow", hands: "Hand", feet: "Foot",
  "tibia fibula": "Tibula/Fibula", "tib fib": "Tibula/Fibula", "tibia/fibula": "Tibula/Fibula",
};

export interface RegionPick {
  regions: string[];
  lateralityByRegion: Record<string, Laterality>;
  problems: string[];
  noSide: string[];
}

/** "left shoulder", "Shoulder (L)" or {region:"Shoulder", side:"Left"} → the patient page's region chips. */
export function pickRegions(input: ({ region: string; side?: string } | string)[], mode: ImagingMode): RegionPick {
  const labels = Object.keys(REGION_MODES).filter((l) => REGION_MODES[l].includes(mode));
  const out: RegionPick = { regions: [], lateralityByRegion: {}, problems: [], noSide: [] };
  for (const raw of input) {
    const item = typeof raw === "string" ? { region: raw } : raw;
    let text = words(item.region.replace(/\((l|r|bl|left|right|both)\)\s*$/i, ""));
    const paren = /\((l|r|bl|left|right|both)\)\s*$/i.exec(item.region);
    let side: Laterality | undefined = item.side ? SIDE_WORDS[words(item.side)] : paren ? SIDE_WORDS[paren[1].toLowerCase()] : undefined;
    if (item.side && !side) {
      out.problems.push('"' + item.side + "\" isn't a side. Use Left, Right or Both.");
      continue;
    }
    const first = text.split(" ")[0];
    if (text.includes(" ") && SIDE_WORDS[first]) {
      const fromText = SIDE_WORDS[first];
      if (side && side !== fromText) {
        out.problems.push('"' + item.region + '" and side "' + item.side + "\" don't agree.");
        continue;
      }
      side = fromText;
      text = text.slice(first.length).trim();
    }
    const label = labels.find((l) => words(l) === text) ?? REGION_ALIASES[text];
    if (!label || !labels.includes(label)) {
      out.problems.push('"' + item.region + "\" isn't one of the " + (mode === "xray" ? "X-Ray" : "MRI / CT") + " body parts in NoteGoat (" + labels.join(", ") + ").");
      continue;
    }
    if (side && !LATERAL.has(label.toLowerCase())) {
      out.problems.push(label + " doesn't take a side in NoteGoat. Leave the side out.");
      continue;
    }
    if (out.regions.includes(label)) {
      if (out.lateralityByRegion[label] !== side) out.problems.push(label + " was asked for twice with different sides. One entry holds one side per body part, so use Both.");
      continue;
    }
    out.regions.push(label);
    if (side) out.lateralityByRegion[label] = side;
    else if (LATERAL.has(label.toLowerCase())) out.noSide.push(label);
  }
  if (!out.regions.length && !out.problems.length) out.problems.push("Say which body parts to image.");
  return out;
}

/** Same compact summary style as the patient page chips: "Cervical, Shoulder (L)". */
function regionsSummary(regions: unknown, lat: unknown): string {
  const l = asObj(lat);
  return asList(regions).map(str).map((r) => (typeof l[r] === "string" && l[r] ? r + " (" + l[r] + ")" : r)).join(", ");
}

// ---- Include Imaging (specialist) ---------------------------------------------

// Specialist "Include Imaging" fields come from src/lib/specialist-include-imaging.ts (#370), the same helper the checkbox uses.

// ---- Matrix (Case Flow dates), same as the patient page ---------------------------

function latestIso(dates: string[]): string {
  return dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) ?? "";
}
function isoOf(us: unknown): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str(us).trim());
  if (m) return m[3] + "-" + m[1] + "-" + m[2];
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(us).trim());
  return iso ? iso[0] : "";
}

/** Specialist: autoSavePatientFile writes specialistSent = latest Sent Date across the specialist referrals. */
function specialistMatrix(list: unknown[]): Record<string, string> {
  return { specialistSent: latestIso(list.map((e) => isoOf(asObj(e).sentDate))) };
}

/** Imaging add / edit: saveImagingReferral writes this entry's dates (ISO) onto the matrix. */
function imagingMatrix(mode: ImagingMode, e: Record<string, unknown>): Record<string, string> {
  const sent = isoOf(e.sentDate);
  const scheduled = isoOf(e.scheduledDate);
  const done = isoOf(e.doneDate);
  const received = isoOf(e.reportReceivedDate);
  const reviewed = isoOf(e.reportReviewedDate);
  return mode === "xray"
    ? { xraySent: sent, xrayDone: done, xrayReceived: received, xrayReviewed: reviewed }
    : { mriSent: sent, mriScheduled: scheduled, mriDone: done, mriReceived: received, mriReviewed: reviewed };
}

// ---- Auto-Notes (the office's automatic "sent" note), same as the page ---------------

/** Same author the page's fireAutoNote writes (auto-notes-store.ts). */
const AUTO_NOTE_AUTHOR = "Auto-Note";

/** Same event the page's fireReferralAutoNotes uses for a Sent Date: xraySent, mriSent, or pmSent for Specialist. */
function sentEvent(type: ReferralType): AutoNoteEventId {
  return type === "specialist" ? "pmSent" : type === "xray" ? "xraySent" : "mriSent";
}

interface AutoNotePlan {
  text: string;
  date: string;
  autoKey: string;
}

/**
 * The Auto-Note the page would write for this Sent Date, or null when the
 * office has that rule Off (or the same note is already in Notes). Uses the
 * page's own buildAutoNote, so the text is identical.
 */
async function planAutoNote(
  caller: McpCaller,
  person: PatientRowLite,
  row: Record<string, unknown>,
  type: ReferralType,
  entry: Record<string, unknown>,
  sentDate: string,
  now: Date,
  existing: { autoKey?: string }[],
): Promise<AutoNotePlan | null> {
  const kv = await loadKv(caller, [AUTO_NOTES_KEY, OFFICE_SETTINGS_KEY]);
  if (!kv) return null;
  const settings = normalizeAutoNoteSettings(kv.get(AUTO_NOTES_KEY));
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const note = buildAutoNote(
    settings,
    {
      event: sentEvent(type),
      patient: { id: person.id, fullName: person.full_name, dob: person.dob, dateOfLoss: str(row.date_of_loss) || person.date_of_loss, attorney: str(row.attorney) || person.attorney },
      date: sentDate,
      details: entryName(type, entry),
      ref: str(entry.id),
      officeName: office.officeName,
      today: isoDateInZone(now, caller.timezone),
    },
    existing,
  );
  return note ? { text: note.text, date: note.date, autoKey: note.autoKey } : null;
}

/**
 * The stored Notes log as a list, keeping its stored shape. Normally the flat
 * array the Notes box writes. Also accepts a JSON-string copy of that array
 * and an object wrapper ({ entries: [...] }), so an older/odd stored shape is
 * appended to instead of being treated as empty and overwritten.
 * null = a shape we don't recognise: callers must not write.
 */
export function notesListOf(value: unknown): { list: unknown[]; wrap: (next: unknown[]) => unknown } | null {
  if (value === null || value === undefined) return { list: [], wrap: (n) => n };
  if (Array.isArray(value)) return { list: value, wrap: (n) => n };
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return { list: parsed, wrap: (n) => n };
    } catch {
      /* not JSON */
    }
    return null;
  }
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const k of ["entries", "notes", "items"]) {
      if (Array.isArray(o[k])) return { list: o[k] as unknown[], wrap: (n) => ({ ...o, [k]: n }) };
    }
    if (Object.keys(o).length === 0) return { list: [], wrap: (n) => n };
  }
  return null;
}

export async function notesExisting(caller: McpCaller): Promise<{ autoKey?: string }[]> {
  const snap = await caller.referrals.notesSnapshot(caller.workspaceId);
  if (!snap.ok) return [];
  const stored = notesListOf(snap.data.value);
  return normalizeEntries(stored ? stored.list : snap.data.value);
}

/** Append the planned Auto-Note to the Notes log, the same entry fireAutoNote saves. */
export async function writeAutoNote(caller: McpCaller, person: PatientRowLite, plan: AutoNotePlan, now: Date): Promise<boolean> {
  const ws = caller.workspaceId;
  for (let i = 0; i < SAVE_TRIES; i += 1) {
    const snap = await caller.referrals.notesSnapshot(ws);
    if (!snap.ok) return false;
    const stored = notesListOf(snap.data.value);
    // Never replace a Notes list we can't read as a list: that would wipe it.
    if (!stored) return false;
    const rawList = stored.list;
    if (normalizeEntries(rawList).some((e) => e.autoKey === plan.autoKey)) return true;
    const made = makeEntry({ patientId: person.id, text: plan.text, author: AUTO_NOTE_AUTHOR, authorUserId: caller.userId, now });
    if (!made) return false;
    const res = await caller.referrals.notesReplace(ws, stored.wrap([...rawList, { ...made, date: plan.date, autoKey: plan.autoKey }]), snap.data.updatedAt);
    if (res.ok) return true;
    if (!res.conflict) return false;
  }
  return false;
}

// ---- Lookup (read-only) -----------------------------------------------------------

const typeArg = z.enum(["specialist", "mri_ct", "xray"]).describe("Referral type: specialist, mri_ct (MRI / CT) or xray.");

const lookupInput = z.object({
  ...patientLookupShape,
  type: typeArg,
  contact: z.string().min(1).max(160).describe("The specialist (for specialist) or imaging center (for mri_ct / xray): its Contacts id, or its name."),
});

async function referralEmails(caller: McpCaller, a: z.infer<typeof lookupInput>): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts])]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't read NoteGoat just now. Please try again." };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked;
  const person = picked.patient;
  const contacts = normalizeContacts(kv.get(KEYS.contacts));
  const m = matchReferralContact(contacts, a.type, a.contact);
  if (!m.ok) {
    return { ok: true, data: { needs_confirmation: true, about: a.type === "specialist" ? "specialist" : "imaging_center", question: m.question.replace(" Nothing was saved.", ""), candidates: m.candidates } };
  }
  const att = attorneyInfo(contacts, person.attorney || "");
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      patient: patientSummary(caller, person),
      referral_type: a.type,
      contact: {
        contact_id: m.contact.id,
        name: m.contact.name,
        category: topCategory(m.contact),
        specialty: m.contact.subCategory,
        email: m.contact.email,
        fax: m.contact.fax,
        phone: m.contact.phone,
      },
      attorney: att.has ? { name: att.name, email: att.email } : { name: att.name, email: "" },
      email_to: m.contact.email,
      email_cc: att.email,
      notes: [
        ...(m.contact.email ? [] : [m.contact.name + " has no email in Contacts."]),
        ...(att.has && !att.email ? ["The attorney (" + att.name + ") has no email in Contacts."] : []),
      ],
    },
  };
}

export const referralEmailsTool: ToolDef<typeof lookupInput> = {
  name: "goat_referral_emails",
  title: "Referral Emails",
  description:
    "Read-only. For one patient/case, a referral type (specialist, mri_ct or xray) and a contact (Contacts id or name), returns that specialist's or imaging center's email (Specialist / Imaging Center in Contacts) and the case attorney's email in one call, ready for the referral email (To = contact, CC = attorney). If the patient or contact match is unclear, returns candidates instead; never guesses.",
  kind: "read",
  area: "patients",
  input: lookupInput,
  run: referralEmails,
};

// ---- Add referral: preview --------------------------------------------------------

const regionArg = z.union([
  z.string().min(1).max(60),
  z.object({ region: z.string().min(1).max(60), side: z.string().max(20).optional() }),
]);

const addInput = z.object({
  ...patientLookupShape,
  type: typeArg,
  contact: z.string().min(1).max(160).describe("The specialist (type specialist) or imaging center (type mri_ct / xray): its Contacts id, or its name as in Contacts."),
  sent_date: z
    .string()
    .max(20)
    .optional()
    .describe('Sent Date: MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow" or "yesterday". Optional, like the patient page: leave it out (or pass "") to add the referral with no Sent Date, e.g. an outside specialist the patient already saw. With no Sent Date, no "referral sent" Auto-Note is added.'),
  already_seen: z
    .boolean()
    .optional()
    .describe("true = the patient already saw this outside specialist / had this imaging done elsewhere, so no referral was sent: saves no Sent Date and adds no Auto-Note. Don't combine with sent_date."),
  regions: z.array(regionArg).min(1).max(12).optional().describe('MRI / CT and X-Ray only: body parts, e.g. ["cervical", "lumbar", "left shoulder"] or [{region:"Shoulder", side:"Left"}].'),
  study: z.enum(["MRI", "CT"]).optional().describe("MRI / CT only: MRI (default) or CT."),
  include_imaging: z.boolean().optional().describe("Specialist only: the Include Imaging checkbox. true = the specialist referral PDF includes the X-Ray and MRI / CT findings that exist."),
  allow_duplicate: z.boolean().optional().describe("Only after the person was told the case already has this same referral and said to add it again."),
});

type SpecialistEntry = {
  id: string;
  specialist: string;
  sentDate: string;
  scheduledDate: string;
  completedDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  recommendations: string;
  includeImagingFindings?: boolean;
  imagingFindingsMode?: "none" | "both" | "mri" | "xray";
};
type ImagingEntry = {
  sentDate: string;
  center: string;
  isCt?: boolean;
  regions: string[];
  lateralityByRegion: Record<string, string>;
  flexExtRegions: string[];
  scheduledDate: string;
  doneDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  findings: string;
  id: string;
  modalityLabel: "X-Ray" | "MRI" | "CT";
};

interface AddClaims {
  pid: string;
  type: ReferralType;
  entry: Record<string, unknown>;
  dupOk: boolean;
}

function entryName(type: ReferralType, e: Record<string, unknown>): string {
  return type === "specialist" ? str(e.specialist) : str(e.center);
}

function describeEntry(type: ReferralType, e: Record<string, unknown>): string {
  if (type === "specialist") {
    return "Specialist " + str(e.specialist) + ", Sent " + (str(e.sentDate) || "(no Sent Date)") + ", Include Imaging " + (specialistIncludesImaging(e) ? "checked" : "unchecked");
  }
  const label = type === "xray" ? "X-Ray" : str(e.modalityLabel) || "MRI";
  return label + " " + regionsSummary(e.regions, e.lateralityByRegion) + " at " + str(e.center) + ", Sent " + (str(e.sentDate) || "(no Sent Date)");
}

function sameReferral(type: ReferralType, a: Record<string, unknown>, entry: Record<string, unknown>): boolean {
  if (type === "specialist") return words(str(a.specialist)) === words(str(entry.specialist)) && str(a.sentDate) === str(entry.sentDate);
  const r1 = asList(a.regions).map(str).sort().join("|");
  const r2 = asList(entry.regions).map(str).sort().join("|");
  return words(str(a.center)) === words(str(entry.center)) && str(a.sentDate) === str(entry.sentDate) && r1 === r2 && Boolean(a.isCt) === Boolean(entry.isCt) && a.isPrior !== true;
}

async function loadAll(caller: McpCaller) {
  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts])]);
  return patients && kv ? { patients, contacts: normalizeContacts(kv.get(KEYS.contacts)) } : null;
}

async function prepareAdd(caller: McpCaller, a: z.infer<typeof addInput>, now: Date): Promise<ToolResult> {
  const loaded = await loadAll(caller);
  if (!loaded) return { ok: false, reason: "error", refusal: CANT_READ };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const picked = pickCase(caller, loaded.patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;
  const type = a.type;

  const today = isoDateInZone(now, caller.timezone);
  const sentGiven = (a.sent_date ?? "").trim();
  if (a.already_seen === true && sentGiven) {
    return { ok: false, reason: "input", refusal: "Nothing was saved. already_seen means no referral was sent, so don't also give a sent_date. Leave out sent_date, or leave out already_seen." };
  }
  const sentIso = sentGiven ? realDateIso(sentGiven, today) : "";
  if (sentIso === null) return { ok: false, reason: "input", refusal: "Nothing was saved. The Sent Date must be a real date like 12/21/2026." };
  const sentUs = sentIso ? usDate(sentIso) : "";

  const m = matchReferralContact(loaded.contacts, type, a.contact);
  if (!m.ok) {
    return { ok: true, data: { needs_confirmation: true, about: type === "specialist" ? "specialist" : "imaging_center", question: m.question, candidates: m.candidates, nothing_saved: true } };
  }

  const warnings: string[] = [];
  let entry: Record<string, unknown>;
  if (type === "specialist") {
    if (a.regions?.length) warnings.push("Body parts aren't used on a Specialist referral, so they were left out.");
    const s: SpecialistEntry = {
      id: "sp-" + now.getTime(),
      specialist: m.contact.name,
      sentDate: sentUs,
      scheduledDate: "",
      completedDate: "",
      reportReceivedDate: "",
      reportReviewedDate: "",
      recommendations: "",
      ...(a.include_imaging === undefined ? {} : (noteTitsRule("REF-02"), includeImagingFields(a.include_imaging))),
    };
    entry = s as unknown as Record<string, unknown>;
  } else {
    if (a.include_imaging !== undefined) warnings.push("Include Imaging is only on Specialist referrals, so it was left out.");
    if (!a.regions?.length) {
      return { ok: false, reason: "input", refusal: "Nothing was saved. An " + TYPE_LABEL[type] + " referral needs at least one body part (regions), the same as the patient page." };
    }
    const mode: ImagingMode = type === "xray" ? "xray" : "mri";
    const rp = pickRegions(a.regions, mode);
    if (rp.problems.length) return { ok: false, reason: "input", refusal: "Nothing was saved. " + rp.problems.join(" ") };
    if (rp.noSide.length) warnings.push("No side was given for " + rp.noSide.join(" and ") + ". The entry will show it without Left, Right or Both. Ask if that's right.");
    const study = type === "xray" ? "X-Ray" : a.study ?? "MRI";
    const img: ImagingEntry = {
      sentDate: sentUs,
      center: m.contact.name,
      ...(mode === "mri" ? { isCt: study === "CT" } : {}),
      regions: rp.regions,
      lateralityByRegion: rp.lateralityByRegion,
      flexExtRegions: [],
      scheduledDate: "",
      doneDate: "",
      reportReceivedDate: "",
      reportReviewedDate: "",
      findings: "",
      id: mode + "-" + now.getTime(),
      modalityLabel: study,
    };
    entry = img as unknown as Record<string, unknown>;
  }

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };
  const existing = asList(caseRes.data.row[COLUMN[type]]).map(asObj);
  const duplicate = existing.some((x) => sameReferral(type, x, entry));
  if (duplicate && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        possible_duplicate: true,
        question: displayName(person.full_name) + "'s case already has this same referral (" + describeEntry(type, entry) + "). Ask whether to add it again; only then preview again with allow_duplicate true. Nothing was saved.",
        nothing_saved: true,
      },
    };
  }
  if (duplicate) warnings.push("The case already has this same referral; the person said to add it again.");

  const att = attorneyInfo(loaded.contacts, str(caseRes.data.row.attorney) || person.attorney || "");
  if (!m.contact.email) warnings.push(m.contact.name + " has no email in Contacts.");
  if (att.has && !att.email) warnings.push("The attorney (" + att.name + ") has no email in Contacts.");
  const status = person.case_status || "Active";
  if (caller.closedStatuses.some((s) => s.toLowerCase() === status.toLowerCase())) warnings.push("This case's status is " + status + ", which counts as closed.");

  const notePlan = await planAutoNote(caller, person, caseRes.data.row, type, entry, str(entry.sentDate), now, await notesExisting(caller));
  const claims: AddClaims = { pid: person.id, type, entry, dupOk: a.allow_duplicate === true };
  const token = mintConfirmToken(caller.confirmSecret, { k: "add_referral", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        referral_type: type,
        entry_as_saved: describeEntry(type, entry),
        contact: { name: m.contact.name, email: m.contact.email, fax: m.contact.fax },
        sent_date: str(entry.sentDate),
        ...(type === "specialist" ? { include_imaging: specialistIncludesImaging(entry) } : { body_parts: regionsSummary(entry.regions, entry.lateralityByRegion) }),
        attorney: { name: att.name, email: att.email },
      },
      will_save: [
        "One new " + TYPE_LABEL[type] + " referral on " + displayName(person.full_name) + "'s case, exactly as the patient page's Add button makes it: " + describeEntry(type, entry) + ".",
        ...(notePlan ? ['An Auto-Note in the case\'s Notes, the same one Add writes on the page: "' + notePlan.text + '"'] : []),
      ],
      auto_note: notePlan ? notePlan.text : null,
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_add_referral with this confirm_token unchanged.",
    },
  };
}

// ---- Saving with compare-and-swap --------------------------------------------------

export async function saveReferralList(
  caller: McpCaller,
  pid: string,
  type: ReferralType,
  now: Date,
  build: (list: unknown[], row: Record<string, unknown>) => { ok: true; list: unknown[]; matrix: Record<string, unknown>; done?: boolean } | { ok: false; refusal: string },
): Promise<{ ok: true; repeat: boolean } | { ok: false; refusal: string; conflict?: boolean }> {
  const ws = caller.workspaceId;
  for (let i = 0; i < SAVE_TRIES; i += 1) {
    const cur = await caller.referrals.caseForUpdate(ws, pid);
    if (!cur.ok) return { ok: false, refusal: CANT_READ };
    if (!cur.data) return { ok: false, refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };
    const list = asList(cur.data.row[COLUMN[type]]);
    const b = build(list, cur.data.row);
    if (!b.ok) return { ok: false, refusal: b.refusal };
    if (b.done) return { ok: true, repeat: true };
    const res = await caller.referrals.updateCaseReferrals(ws, pid, cur.data.updatedAt, {
      column: COLUMN[type],
      referrals: normalizeReferralList(b.list as object[]),
      matrix: b.matrix,
      last_update: isoDateInZone(now, caller.timezone),
    });
    if (res.ok) return { ok: true, repeat: false };
    if (!res.conflict) return { ok: false, refusal: "G.O.A.T.+ couldn't save to that case just now. Nothing was saved. Please try again." };
  }
  return { ok: false, conflict: true, refusal: "Someone was changing this case at the same moment, so G.O.A.T.+ didn't save (the case is unchanged). Please ask for a new preview and try again." };
}

// ---- Add referral: confirm --------------------------------------------------------

const addConfirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_add_referral, unchanged."),
});

async function confirmAdd(caller: McpCaller, a: z.infer<typeof addConfirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<AddClaims>(caller.confirmSecret, a.confirm_token, { k: "add_referral", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, type, entry } = check.claims.p;
  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const saved = await saveReferralList(caller, pid, type, now, (list, row) => {
    if (list.some((r) => asObj(r).id === entry.id)) return { ok: true, list, matrix: {}, done: true };
    const next = [...list, entry];
    const dates = type === "specialist" ? specialistMatrix(next) : imagingMatrix(type === "xray" ? "xray" : "mri", entry);
    return { ok: true, list: next, matrix: { ...asObj(row.matrix), ...dates } };
  });
  if (!saved.ok) return { ok: false, reason: saved.conflict ? "conflict" : "error", refusal: saved.refusal };
  // The office's Sent Auto-Note, the same note the page's Add writes (only when that rule is On).
  const caseNow = await caller.referrals.caseForUpdate(caller.workspaceId, pid);
  const notePlan = await planAutoNote(caller, person, caseNow.ok && caseNow.data ? caseNow.data.row : {}, type, entry, str(entry.sentDate), now, await notesExisting(caller));
  let autoNoteAdded: string | null = null;
  let noteWarning: string | null = null;
  if (notePlan) {
    if (await writeAutoNote(caller, person, notePlan, now)) autoNoteAdded = notePlan.text;
    else noteWarning = "The referral was saved, but its Auto-Note couldn't be added to Notes. Tell the person to check the case's Notes.";
  }
  return {
    ok: true,
    recordId: str(entry.id),
    repeat: saved.repeat,
    about: { id: person.id, name: person.full_name },
    data: saved.repeat
      ? { saved: true, already_saved: true, message: "This referral was already saved from this preview. Nothing new was added.", auto_note_added: autoNoteAdded, nothing_sent: NOTHING_SENT }
      : {
          saved: true,
          summary: "Added " + TYPE_LABEL[type] + " referral for " + displayName(person.full_name) + ": " + describeEntry(type, entry) + "." + (autoNoteAdded ? ' Auto-Note added to Notes: "' + autoNoteAdded + '"' : ""),
          referral_id: str(entry.id),
          referral_type: type,
          auto_note_added: autoNoteAdded,
          ...(noteWarning ? { warnings: [noteWarning] } : {}),
          nothing_sent: NOTHING_SENT,
          next_step: "Use Generate PDF on the patient page for the referral PDF, as usual.",
        },
  };
}

// ---- Update Sent Date -------------------------------------------------------------

const updateInput = z.object({
  ...patientLookupShape,
  type: typeArg,
  referral_id: z.string().max(80).optional().describe("The referral's id, if known (e.g. from goat_case_read)."),
  contact: z.string().max(160).optional().describe("Otherwise: the specialist or imaging center on the referral (Contacts id or name), to find it."),
  current_sent_date: z.string().max(20).optional().describe("Optional: the referral's current Sent Date, to tell apart several referrals to the same contact."),
  new_sent_date: z.string().min(1).max(20).describe('The new Sent Date: MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow" or "yesterday".'),
});

interface UpdateClaims {
  pid: string;
  type: ReferralType;
  rid: string;
  /** Sent Date as it was at preview; refuse if it changed meanwhile. */
  from: string;
  to: string;
}

type ReferralPick =
  | { ok: true; entry: Record<string, unknown> }
  | { ok: false; data: Record<string, unknown> };

export function referralSummary(type: ReferralType, e: Record<string, unknown>) {
  return {
    referral_id: str(e.id),
    ...(type === "specialist" ? { specialist: str(e.specialist) } : { imaging_center: str(e.center), study: str(e.modalityLabel), body_parts: regionsSummary(e.regions, e.lateralityByRegion) }),
    sent_date: str(e.sentDate),
  };
}

export function pickReferral(type: ReferralType, list: unknown[], a: { referral_id?: string; contact?: string; current_sent_date?: string }, contacts: ContactLite[], today: string): ReferralPick {
  const all = list.map(asObj).filter((e) => e.isPrior !== true);
  let hits = all;
  if (a.referral_id?.trim()) {
    hits = all.filter((e) => str(e.id) === a.referral_id!.trim());
  } else if (a.contact?.trim()) {
    const c = a.contact.trim();
    const byId = contacts.find((x) => x.id && x.id === c);
    const name = byId ? byId.name : c;
    hits = all.filter((e) => words(entryName(type, e)) === words(name));
    if (!hits.length) hits = all.filter((e) => words(entryName(type, e)).includes(words(name)) && words(name).length > 2);
  }
  if (a.current_sent_date?.trim()) {
    const iso = realDateIso(a.current_sent_date, today);
    if (iso) hits = hits.filter((e) => isoOf(e.sentDate) === iso);
  }
  if (hits.length === 1) return { ok: true, entry: hits[0] };
  const ask = !a.referral_id?.trim() && !a.contact?.trim();
  return {
    ok: false,
    data: {
      needs_choice: true,
      about: "referral",
      question: hits.length === 0
        ? "No " + TYPE_LABEL[type] + " referral on this case matches that. Ask which referral they mean. Nothing was saved."
        : ask
          ? "This case has " + hits.length + " " + TYPE_LABEL[type] + " referrals. Ask which one they mean (give its referral_id). Nothing was saved."
          : "More than one " + TYPE_LABEL[type] + " referral matches. Ask which one they mean (give its referral_id or current_sent_date). Nothing was saved.",
      referrals: (hits.length ? hits : all).slice(0, 10).map((e) => referralSummary(type, e)),
      nothing_saved: true,
    },
  };
}

async function prepareUpdate(caller: McpCaller, a: z.infer<typeof updateInput>, now: Date): Promise<ToolResult> {
  const loaded = await loadAll(caller);
  if (!loaded) return { ok: false, reason: "error", refusal: CANT_READ };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const picked = pickCase(caller, loaded.patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;
  const today = isoDateInZone(now, caller.timezone);
  const iso = realDateIso(a.new_sent_date, today);
  if (!iso) return { ok: false, reason: "input", refusal: "Nothing was saved. The new Sent Date must be a real date like 12/21/2026." };

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };
  const rp = pickReferral(a.type, asList(caseRes.data.row[COLUMN[a.type]]), a, loaded.contacts, today);
  if (!rp.ok) return { ok: true, data: rp.data };
  const entry = rp.entry;
  const from = str(entry.sentDate);
  const to = usDate(iso);
  if (from === to) {
    return { ok: true, data: { no_change: true, message: "That referral's Sent Date is already " + to + ". Nothing to change.", referral: referralSummary(a.type, entry), nothing_saved: true } };
  }
  const notePlan = await planAutoNote(caller, person, caseRes.data.row, a.type, entry, to, now, await notesExisting(caller));
  const claims: UpdateClaims = { pid: person.id, type: a.type, rid: str(entry.id), from, to };
  const token = mintConfirmToken(caller.confirmSecret, { k: "referral_sent_date", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        referral_type: a.type,
        referral: referralSummary(a.type, entry),
        sent_date_now: from,
        sent_date_new: to,
      },
      will_save: [
        "Change the Sent Date on " + displayName(person.full_name) + "'s " + TYPE_LABEL[a.type] + " referral (" + entryName(a.type, entry) + ") from " + (from || "(blank)") + " to " + to + ". Nothing else on the referral changes.",
        ...(notePlan ? ['An Auto-Note in the case\'s Notes, the same one editing the Sent Date writes on the page: "' + notePlan.text + '"'] : []),
      ],
      auto_note: notePlan ? notePlan.text : null,
      nothing_saved_yet: true,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_sent_date with this confirm_token unchanged.",
    },
  };
}

const updateConfirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_update_referral_sent_date, unchanged."),
});

async function confirmUpdate(caller: McpCaller, a: z.infer<typeof updateConfirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<UpdateClaims>(caller.confirmSecret, a.confirm_token, { k: "referral_sent_date", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, type, rid, from, to } = check.claims.p;
  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };
  let name = "";
  const saved = await saveReferralList(caller, pid, type, now, (list, row) => {
    const idx = list.findIndex((r) => str(asObj(r).id) === rid);
    if (idx < 0) return { ok: false, refusal: "That referral isn't on the case anymore, so nothing was saved." };
    const cur = asObj(list[idx]);
    name = entryName(type, cur);
    if (str(cur.sentDate) === to) return { ok: true, list, matrix: {}, done: true };
    if (str(cur.sentDate) !== from) return { ok: false, refusal: "That referral's Sent Date was changed since the preview (now " + str(cur.sentDate) + "), so nothing was saved. Ask for a new preview." };
    const next = list.map((r, i) => (i === idx ? { ...cur, sentDate: to } : r));
    const changed = asObj(next[idx]);
    const dates = type === "specialist" ? specialistMatrix(next) : imagingMatrix(type === "xray" ? "xray" : "mri", changed);
    return { ok: true, list: next, matrix: { ...asObj(row.matrix), ...dates } };
  });
  if (!saved.ok) return { ok: false, reason: saved.conflict ? "conflict" : "error", refusal: saved.refusal };
  // Editing a Sent Date on the page fires the Sent Auto-Note for the new date (when that rule is On).
  const caseNow = await caller.referrals.caseForUpdate(caller.workspaceId, pid);
  const rowNow = caseNow.ok && caseNow.data ? caseNow.data.row : {};
  const entryNow = asList(rowNow[COLUMN[type]]).map(asObj).find((e) => str(e.id) === rid) ?? { id: rid };
  const notePlan = await planAutoNote(caller, person, rowNow, type, entryNow, to, now, await notesExisting(caller));
  let autoNoteAdded: string | null = null;
  if (notePlan && (await writeAutoNote(caller, person, notePlan, now))) autoNoteAdded = notePlan.text;
  return {
    ok: true,
    recordId: rid,
    repeat: saved.repeat,
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      ...(saved.repeat ? { already_saved: true } : {}),
      summary: saved.repeat
        ? "That Sent Date was already changed from this preview. Nothing new was saved."
        : "Changed the Sent Date on " + displayName(person.full_name) + "'s " + TYPE_LABEL[type] + " referral (" + name + ") from " + (from || "(blank)") + " to " + to + ".",
      referral_id: rid,
      referral_type: type,
      sent_date: to,
      auto_note_added: autoNoteAdded,
    },
  };
}

// ---- Tool definitions ------------------------------------------------------------

export const addReferralTool: ToolDef<typeof addInput> = {
  name: "goat_add_referral",
  title: "Preview Referral",
  description:
    "Step 1 of 2 to add a Specialist, MRI / CT or X-Ray referral to a patient's case, e.g. \"refer Andre to Dr. Haroutunian as of 12/16\". " +
    "Saves NOTHING. Finds the case, matches the contact in Contacts (Specialist for specialist, Imaging Center for mri_ct / xray), and returns exactly the referral entry that would be saved: the same entry the patient page's Add button makes. " +
    "regions are needed for mri_ct and xray. include_imaging (true/false) sets the Specialist Include Imaging checkbox. " +
    "If it returns needs_choice, needs_confirmation or possible_duplicate, ask the person and preview again; never guess. " +
    "Otherwise read the preview back in plain words and ask if it's right. Only after a clear yes, call goat_confirm_add_referral with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: addInput,
  logTitle: "Previewed Referral",
  gate: referralWriteGate,
  run: prepareAdd,
};

export const confirmAddReferralTool: ToolDef<typeof addConfirmInput> = {
  name: "goat_confirm_add_referral",
  title: "Save Referral",
  description:
    "Step 2 of 2: saves exactly the referral shown by goat_add_referral. Call it ONLY after you read that preview back and the person clearly said yes. " +
    "Adds the one referral entry to the case, the same as the patient page's Add button. Makes no PDF and sends nothing. Confirming twice adds nothing.",
  kind: "confirm",
  area: "patients",
  input: addConfirmInput,
  logTitle: "Added Referral",
  gate: referralWriteGate,
  run: confirmAdd,
};

export const updateSentDateTool: ToolDef<typeof updateInput> = {
  name: "goat_update_referral_sent_date",
  title: "Preview Referral Sent Date",
  description:
    "Step 1 of 2 to change the Sent Date on one existing Specialist, MRI / CT or X-Ray referral. Saves NOTHING. " +
    "Find the referral by referral_id, or by contact (and current_sent_date if needed). If more than one referral matches, returns them and saves nothing. " +
    "Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_sent_date with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: updateInput,
  logTitle: "Previewed Referral Sent Date",
  gate: referralWriteGate,
  run: prepareUpdate,
};

export const confirmUpdateSentDateTool: ToolDef<typeof updateConfirmInput> = {
  name: "goat_confirm_update_referral_sent_date",
  title: "Save Referral Sent Date",
  description:
    "Step 2 of 2: saves exactly the Sent Date change shown by goat_update_referral_sent_date. Call it ONLY after you read that preview back and the person clearly said yes. Changes only that referral's Sent Date.",
  kind: "confirm",
  area: "patients",
  input: updateConfirmInput,
  logTitle: "Changed Referral Sent Date",
  gate: referralWriteGate,
  run: confirmUpdate,
};

export const REFERRAL_WRITE_TOOLS: ToolDef[] = [
  addReferralTool as unknown as ToolDef,
  confirmAddReferralTool as unknown as ToolDef,
  updateSentDateTool as unknown as ToolDef,
  confirmUpdateSentDateTool as unknown as ToolDef,
];
