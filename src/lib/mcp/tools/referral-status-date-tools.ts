/**
 * G.O.A.T.+ referral status date tools (GOA-133; Mike via G.O.A.T.+ 12/17).
 *
 *   goat_update_referral_dates          Step 1 of 2: preview new Scheduled,
 *                                       Completed, Report Received and/or
 *                                       Report Reviewed dates on ONE existing
 *                                       Specialist, MRI / CT or X-Ray referral.
 *                                       Saves NOTHING.
 *   goat_confirm_update_referral_dates  Step 2 of 2: saves exactly that change.
 *
 * The dates go into the same fields the patient page's referral Edit writes
 * (MM/DD/YYYY): scheduledDate, doneDate (imaging "Completed") or completedDate
 * (Specialist "Completed"), reportReceivedDate and reportReviewedDate. The same
 * Case Flow (matrix) dates and the same Auto-Notes the page writes for Report
 * Received / Report Reviewed are written too. Same gates as the other referral
 * write tools (referralWriteGate): referral writes flag + confirm secret, the
 * office's "G.O.A.T.+ Write", Demo-only while on, and a role that can edit the
 * Patient List.
 */
import { z } from "zod";
import { AUTO_NOTES_KEY, buildAutoNote, type AutoNoteEventId } from "@/lib/auto-notes";
import { normalizeAutoNoteSettings } from "@/lib/auto-notes";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { OFFICE_SETTINGS_KEY } from "@/lib/mcp/session";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { KEYS, normalizeContacts } from "@/lib/mcp/records";
import type { PatientRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";
import {
  COLUMN,
  TYPE_LABEL,
  pickCase,
  pickReferral,
  referralSummary,
  referralWriteGate,
  saveReferralList,
  writeAutoNote,
  notesExisting,
  type ReferralType,
} from "@/lib/mcp/tools/referral-write-tools";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

export type DateKey = "scheduled_date" | "completed_date" | "received_date" | "reviewed_date";
export const DATE_KEYS: DateKey[] = ["scheduled_date", "completed_date", "received_date", "reviewed_date"];

export const DATE_LABEL: Record<DateKey, string> = {
  scheduled_date: "Scheduled Date",
  completed_date: "Completed Date",
  received_date: "Report Received Date",
  reviewed_date: "Report Reviewed Date",
};

/** The entry field the patient page writes for each date. */
export function fieldOf(type: ReferralType, key: DateKey): string {
  if (key === "scheduled_date") return "scheduledDate";
  if (key === "completed_date") return type === "specialist" ? "completedDate" : "doneDate";
  if (key === "received_date") return "reportReceivedDate";
  return "reportReviewedDate";
}

/** The Auto-Note event the page's fireReferralAutoNotes fires for this date, if any. */
export function eventOf(type: ReferralType, key: DateKey): AutoNoteEventId | null {
  if (key === "received_date") return type === "specialist" ? "pmReceived" : type === "xray" ? "xrayReceived" : "mriReceived";
  if (key === "reviewed_date" && type !== "specialist") return type === "xray" ? "xrayReviewed" : "mriReviewed";
  return null;
}

function realDateIso(raw: string, today: string): string | null {
  const iso = parseDateInput(raw, today);
  if (!iso) return null;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}
function isoOf(us: unknown): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str(us).trim());
  if (m) return m[3] + "-" + m[1] + "-" + m[2];
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(us).trim());
  return iso ? iso[0] : "";
}
const latestIso = (dates: string[]) => dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) ?? "";

/**
 * Case Flow dates, the same as the page:
 * - Imaging edit (saveImagingReferral): this entry's dates onto the matrix.
 * - Specialist (autoSavePatientFile): latest across the specialist referrals.
 */
function matrixFor(type: ReferralType, list: unknown[], changed: Record<string, unknown>): Record<string, string> {
  if (type === "specialist") {
    const all = list.map(asObj);
    return {
      specialistSent: latestIso(all.map((e) => isoOf(e.sentDate))),
      specialistScheduled: latestIso(all.map((e) => isoOf(e.scheduledDate))),
      specialistReport: latestIso(all.map((e) => isoOf(e.reportReceivedDate))),
    };
  }
  const sent = isoOf(changed.sentDate);
  const scheduled = isoOf(changed.scheduledDate);
  const done = isoOf(changed.doneDate);
  const received = isoOf(changed.reportReceivedDate);
  const reviewed = isoOf(changed.reportReviewedDate);
  return type === "xray"
    ? { xraySent: sent, xrayDone: done, xrayReceived: received, xrayReviewed: reviewed }
    : { mriSent: sent, mriScheduled: scheduled, mriDone: done, mriReceived: received, mriReviewed: reviewed };
}

const entryName = (type: ReferralType, e: Record<string, unknown>) => (type === "specialist" ? str(e.specialist) : str(e.center));

interface NotePlan {
  text: string;
  date: string;
  autoKey: string;
}

async function planNotes(
  caller: McpCaller,
  person: PatientRowLite,
  row: Record<string, unknown>,
  type: ReferralType,
  entry: Record<string, unknown>,
  changes: Array<{ key: DateKey; to: string }>,
  now: Date,
  existing: { autoKey?: string }[],
): Promise<NotePlan[]> {
  const wanted = changes.map((c) => ({ ...c, event: eventOf(type, c.key) })).filter((c) => c.event);
  if (!wanted.length) return [];
  const kv = await loadKv(caller, [AUTO_NOTES_KEY, OFFICE_SETTINGS_KEY]);
  if (!kv) return [];
  const settings = normalizeAutoNoteSettings(kv.get(AUTO_NOTES_KEY));
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const seen = [...existing];
  const out: NotePlan[] = [];
  for (const c of wanted) {
    const note = buildAutoNote(
      settings,
      {
        event: c.event!,
        patient: { id: person.id, fullName: person.full_name, dob: person.dob, dateOfLoss: str(row.date_of_loss) || person.date_of_loss, attorney: str(row.attorney) || person.attorney },
        date: c.to,
        details: entryName(type, entry),
        ref: str(entry.id),
        officeName: office.officeName,
        today: isoDateInZone(now, caller.timezone),
      },
      seen,
    );
    if (note) {
      out.push({ text: note.text, date: note.date, autoKey: note.autoKey });
      seen.push({ autoKey: note.autoKey });
    }
  }
  return out;
}

// ---- Preview ----------------------------------------------------------------------

const dateArg = (label: string) =>
  z.string().max(20).optional().describe(label + ': MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow" or "yesterday". Date only, no time.');

const updateInput = z.object({
  ...patientLookupShape,
  type: z.enum(["specialist", "mri_ct", "xray"]).describe("Referral type: specialist, mri_ct (MRI / CT) or xray."),
  referral_id: z.string().max(80).optional().describe("The referral's id, if known (e.g. from goat_case_read or an earlier choice list)."),
  contact: z.string().max(160).optional().describe("Otherwise: the specialist or imaging center on the referral (Contacts id or name), to find it."),
  current_sent_date: z.string().max(20).optional().describe("Optional: the referral's current Sent Date, to tell apart several referrals to the same contact."),
  scheduled_date: dateArg("Scheduled Date"),
  completed_date: dateArg("Completed (Done) Date"),
  received_date: dateArg("Report Received Date"),
  reviewed_date: dateArg("Report Reviewed Date"),
});

interface Change {
  key: DateKey;
  field: string;
  from: string;
  to: string;
}
interface Claims {
  pid: string;
  type: ReferralType;
  rid: string;
  changes: Change[];
}

const datesOn = (type: ReferralType, e: Record<string, unknown>) =>
  Object.fromEntries(DATE_KEYS.map((k) => [k, str(e[fieldOf(type, k)])])) as Record<DateKey, string>;

function summaryWithDates(type: ReferralType, e: Record<string, unknown>) {
  return { ...referralSummary(type, e), ...datesOn(type, e) };
}

async function prepare(caller: McpCaller, a: z.infer<typeof updateInput>, now: Date): Promise<ToolResult> {
  const today = isoDateInZone(now, caller.timezone);
  const asked = DATE_KEYS.filter((k) => typeof a[k] === "string" && a[k]!.trim());
  if (!asked.length) {
    return { ok: false, reason: "input", refusal: "Nothing was saved. Give at least one date to change: scheduled_date, completed_date, received_date or reviewed_date." };
  }
  const want: Partial<Record<DateKey, string>> = {};
  for (const k of asked) {
    const iso = realDateIso(a[k]!, today);
    if (!iso) return { ok: false, reason: "input", refusal: "Nothing was saved. The " + DATE_LABEL[k] + ' "' + a[k] + '" must be a real date like 12/24/2026.' };
    want[k] = usDate(iso);
  }

  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.contacts])]);
  const loaded = patients && kv ? { patients, contacts: normalizeContacts(kv.get(KEYS.contacts)) } : null;
  if (!loaded) return { ok: false, reason: "error", refusal: CANT_READ };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const picked = pickCase(caller, loaded.patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };
  const row = caseRes.data.row;
  const rp = pickReferral(a.type, asList(row[COLUMN[a.type]]), a, loaded.contacts, today);
  if (!rp.ok) {
    const data = { ...rp.data };
    if (Array.isArray(data.referrals)) data.referrals = (data.referrals as Record<string, unknown>[]).map((s) => {
      const e = asList(row[COLUMN[a.type]]).map(asObj).find((x) => str(x.id) === str(s.referral_id));
      return e ? summaryWithDates(a.type, e) : s;
    });
    return { ok: true, data };
  }
  const entry = rp.entry;

  const warnings: string[] = [];
  const changes: Change[] = [];
  const unchanged: string[] = [];
  for (const k of asked) {
    const field = fieldOf(a.type, k);
    const from = str(entry[field]);
    const to = want[k]!;
    if (isoOf(from) === isoOf(to) && from.trim()) unchanged.push(DATE_LABEL[k] + " is already " + to);
    else changes.push({ key: k, field, from, to });
  }
  if (!changes.length) {
    return { ok: true, data: { no_change: true, message: unchanged.join("; ") + ". Nothing to change.", referral: summaryWithDates(a.type, entry), nothing_saved: true } };
  }
  if (entry.patientRefused === true && changes.some((c) => c.key === "completed_date")) {
    warnings.push("This referral is marked Patient Refused. Setting a Completed Date doesn't remove that mark.");
  }
  const notePlans = await planNotes(caller, person, row, a.type, entry, changes, now, await notesExisting(caller));
  const name = entryName(a.type, entry);
  const claims: Claims = { pid: person.id, type: a.type, rid: str(entry.id), changes };
  const token = mintConfirmToken(caller.confirmSecret, { k: "referral_status_dates", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const phrase = (c: Change) => c.from.trim() ? c.from + " → " + c.to : "(blank) → " + c.to;
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        referral_type: a.type,
        referral: summaryWithDates(a.type, entry),
        changes: changes.map((c) => ({ date: c.key, label: DATE_LABEL[c.key], before: c.from, after: c.to, change: phrase(c) })),
      },
      will_save: [
        "On " + displayName(person.full_name) + "'s " + TYPE_LABEL[a.type] + " referral (" + name + "): " +
          changes.map((c) => DATE_LABEL[c.key] + " " + phrase(c)).join("; ") + ". Nothing else on the referral changes.",
        ...notePlans.map((n) => 'An Auto-Note in the case\'s Notes, the same one saving this date on the page writes: "' + n.text + '"'),
      ],
      unchanged,
      warnings,
      auto_notes: notePlans.map((n) => n.text),
      nothing_saved_yet: true,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_dates with this confirm_token unchanged.",
    },
  };
}

// ---- Confirm ----------------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_update_referral_dates, unchanged."),
});

const same = (a: string, b: string) => (isoOf(a) || a.trim()) === (isoOf(b) || b.trim());

async function confirm(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<Claims>(caller.confirmSecret, a.confirm_token, { k: "referral_status_dates", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, type, rid, changes } = check.claims.p;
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
    if (changes.every((c) => same(str(cur[c.field]), c.to))) return { ok: true, list, matrix: {}, done: true };
    const moved = changes.filter((c) => !same(str(cur[c.field]), c.from) && !same(str(cur[c.field]), c.to));
    if (moved.length) {
      return {
        ok: false,
        refusal: "That referral's " + moved.map((c) => DATE_LABEL[c.key] + " (now " + (str(cur[c.field]) || "blank") + ")").join(", ") + " was changed since the preview, so nothing was saved. Ask for a new preview.",
      };
    }
    const nextEntry = { ...cur };
    for (const c of changes) nextEntry[c.field] = c.to;
    const next = list.map((r, i) => (i === idx ? nextEntry : r));
    return { ok: true, list: next, matrix: { ...asObj(row.matrix), ...matrixFor(type, next, nextEntry) } };
  });
  if (!saved.ok) return { ok: false, reason: saved.conflict ? "conflict" : "error", refusal: saved.refusal };

  // Auto-Notes the page writes for Report Received / Report Reviewed (when those rules are On).
  const caseNow = await caller.referrals.caseForUpdate(caller.workspaceId, pid);
  const rowNow = caseNow.ok && caseNow.data ? caseNow.data.row : {};
  const entryNow = asList(rowNow[COLUMN[type]]).map(asObj).find((e) => str(e.id) === rid) ?? { id: rid };
  const plans = await planNotes(caller, person, rowNow, type, entryNow, changes, now, await notesExisting(caller));
  const autoNotesAdded: string[] = [];
  for (const p of plans) if (await writeAutoNote(caller, person, p, now)) autoNotesAdded.push(p.text);

  const desc = changes.map((c) => DATE_LABEL[c.key] + " " + (c.from.trim() ? c.from + " → " : "(blank) → ") + c.to).join("; ");
  return {
    ok: true,
    recordId: rid,
    repeat: saved.repeat,
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      ...(saved.repeat ? { already_saved: true } : {}),
      summary: saved.repeat
        ? "Those dates were already saved from this preview. Nothing new was saved."
        : "Saved on " + displayName(person.full_name) + "'s " + TYPE_LABEL[type] + " referral (" + name + "): " + desc + ".",
      referral_id: rid,
      referral_type: type,
      dates: datesOn(type, entryNow),
      auto_notes_added: autoNotesAdded,
    },
  };
}

export const updateReferralDatesTool: ToolDef<typeof updateInput> = {
  name: "goat_update_referral_dates",
  title: "Preview Referral Status Dates",
  description:
    "Step 1 of 2 to set the Scheduled Date, Completed (Done) Date, Report Received Date and/or Report Reviewed Date on ONE existing Specialist, MRI / CT or X-Ray referral, e.g. an imaging center email saying a patient is scheduled for 12/24/2026. Saves NOTHING. " +
    "Give the patient, the type, and one or more of scheduled_date, completed_date, received_date, reviewed_date (date only). " +
    "Find the referral by referral_id, or by contact (and current_sent_date if needed). If the patient has more than one matching referral, returns them and saves nothing: ask which one. " +
    "Read the preview (before → after) back and ask if it's right. Only after a clear yes, call goat_confirm_update_referral_dates with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: updateInput,
  logTitle: "Previewed Referral Dates",
  gate: referralWriteGate,
  run: prepare,
};

export const confirmUpdateReferralDatesTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_update_referral_dates",
  title: "Save Referral Status Dates",
  description:
    "Step 2 of 2: saves exactly the referral date changes shown by goat_update_referral_dates. Call it ONLY after you read that preview back and the person clearly said yes. Changes only those dates on that one referral. Confirming twice saves nothing new.",
  kind: "confirm",
  area: "patients",
  input: confirmInput,
  logTitle: "Changed Referral Dates",
  gate: referralWriteGate,
  run: confirm,
};

export const REFERRAL_STATUS_DATE_TOOLS: ToolDef[] = [updateReferralDatesTool as unknown as ToolDef, confirmUpdateReferralDatesTool as unknown as ToolDef];
