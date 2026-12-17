/**
 * G.O.A.T.+ General Note tool: add one note to a patient's Notes (the case's
 * "General Notes") without opening the browser.
 *
 *   goat_add_general_note          Step 1 of 2: preview the note. Saves NOTHING.
 *   goat_confirm_add_general_note  Step 2 of 2: adds exactly the previewed note.
 *
 * The saved entry is the same shape the patient page's Notes box writes
 * (useCaseNoteEntries add -> makeEntry in src/lib/case-note-entries.ts):
 * { id, patientId, text, date (YYYY-MM-DD), author, authorUserId, createdAt,
 * updatedAt }, appended to the office's one flat list in workspace_kv
 * (casemate.case-note-entries.v1). The note date may be a past date such as an
 * email's date (12/04/2026); omitted = today in the office timezone.
 *
 * Existing notes are never dropped: the list is re-read right before saving and
 * the new entry is appended to the raw stored list (tombstones and unknown
 * fields kept), with a compare-and-swap on updated_at, retried if someone saved
 * meanwhile. Confirming the same preview twice adds nothing.
 *
 * Same gates as the referral saves: the server's referral-writes flag and
 * MCP_CONFIRM_SECRET, the office owner's "G.O.A.T.+ Write" switch, a role that
 * can edit the Patient List, the Notes panel not hidden for the person, and
 * (while MCP_CONNECTOR_DEMO_ONLY is on) the Demo Office.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CASE_NOTE_MAX_LENGTH, authorDisplayName, formatEntryDate, type CaseNoteEntry } from "@/lib/case-note-entries";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatients } from "@/lib/mcp/data";
import { roleLabel } from "@/lib/mcp/access";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const KIND = "general_note" as const;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---- Gates --------------------------------------------------------------------

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

export function generalNoteWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving notes through G.O.A.T.+ isn't switched on, so nothing was saved." };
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
      message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit cases in NoteGoat, so G.O.A.T.+ can't add notes either. Nothing was saved.",
    };
  }
  if (caller.access.sectionHidden("notes")) {
    return { reason: "role", message: "The Notes section is hidden for you in NoteGoat, so G.O.A.T.+ can't add notes for you. Nothing was saved." };
  }
  return null;
}

// ---- Helpers ------------------------------------------------------------------

/** A real calendar date: MM/DD/YYYY, YYYY-MM-DD, MM/DD/YY, today, tomorrow, yesterday. */
function realDateIso(raw: string, today: string): string | null {
  const iso = parseDateInput(raw, today);
  if (!iso) return null;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

/** The name stamped on the note, the same rule the Notes box uses for the signed-in person. */
export function noteAuthor(caller: McpCaller): string {
  const isMember = Boolean(caller.userId) && caller.userId !== caller.ownerId;
  try {
    return authorDisplayName({
      userId: caller.userId,
      isMember,
      memberLabel: caller.label,
      ownerName: str(caller.office?.doctorName).trim(),
      doctors: (caller.office?.doctors ?? []) as Array<{ name: string; memberUserId?: string }>,
      email: caller.email,
    });
  } catch {
    return caller.label || "G.O.A.T.+";
  }
}

/** How the Notes box shows the note: "12/04/26" + author + text. */
function shownAs(dateIso: string, author: string, text: string): string {
  return formatEntryDate(dateIso) + (author ? " " + author : "") + " — " + text;
}

function sameText(a: string, b: string): boolean {
  return a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
}

// ---- Preview ------------------------------------------------------------------

const addInput = z.object({
  ...patientLookupShape,
  text: z.string().max(CASE_NOTE_MAX_LENGTH).describe("The note text, exactly as it should read in the case's Notes."),
  note_date: z
    .string()
    .max(20)
    .optional()
    .describe('The note date: MM/DD/YYYY (e.g. "12/04/2026", such as an email\'s date), YYYY-MM-DD, "today" or "yesterday". Leave out for today.'),
  allow_duplicate: z.boolean().optional().describe("Only after the person was told the case already has this same note on this date and said to add it again."),
});

interface NoteClaims {
  pid: string;
  entry: CaseNoteEntry;
  dupOk: boolean;
}

async function prepareAdd(caller: McpCaller, a: z.infer<typeof addInput>, now: Date): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const text = a.text.replace(/\r\n?/g, "\n").trim();
  if (!text) return { ok: false, reason: "input", refusal: "Nothing was saved. The note text is empty." };

  const today = isoDateInZone(now, caller.timezone);
  const rawDate = (a.note_date ?? "").trim();
  const dateIso = realDateIso(rawDate || "today", today);
  if (!dateIso) return { ok: false, reason: "input", refusal: "Nothing was saved. The note date must be a real date like 12/04/2026." };

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const snap = await caller.referrals.notesSnapshot(caller.workspaceId);
  if (!snap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (snap.data.value !== null && snap.data.value !== undefined && !Array.isArray(snap.data.value)) {
    return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't read the Notes list just now. Nothing was saved." };
  }
  const existing = (Array.isArray(snap.data.value) ? snap.data.value : []).map(asObj);

  const author = noteAuthor(caller);
  const stamp = now.toISOString();
  const entry: CaseNoteEntry = {
    id: "cn-" + randomUUID(),
    patientId: person.id,
    text: text.slice(0, CASE_NOTE_MAX_LENGTH),
    date: dateIso,
    author,
    authorUserId: caller.userId,
    createdAt: stamp,
    updatedAt: stamp,
  };

  const mine = existing.filter((e) => str(e.patientId) === person.id && e.deleted !== true);
  const duplicate = mine.some((e) => str(e.date) === dateIso && sameText(str(e.text), entry.text));
  if (duplicate && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        possible_duplicate: true,
        question:
          displayName(person.full_name) +
          "'s Notes already has this same note dated " +
          usDate(dateIso) +
          '. Ask whether to add it again; only then preview again with allow_duplicate true. Nothing was saved.',
        nothing_saved: true,
      },
    };
  }

  const warnings: string[] = [];
  if (duplicate) warnings.push("The case already has this same note on this date; the person said to add it again.");
  if (dateIso > today) warnings.push("The note date " + usDate(dateIso) + " is in the future.");
  const status = person.case_status || "Active";
  if (caller.closedStatuses.some((s) => s.toLowerCase() === status.toLowerCase())) warnings.push("This case's status is " + status + ", which counts as closed.");

  const claims: NoteClaims = { pid: person.id, entry, dupOk: a.allow_duplicate === true };
  const token = mintConfirmToken(caller.confirmSecret, { k: KIND, u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const recent = mine
    .slice()
    .sort((x, y) => str(y.date).localeCompare(str(x.date)))
    .slice(0, 3)
    .map((e) => ({ date: usDate(str(e.date)), author: str(e.author), text: str(e.text) }));
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        note_date: usDate(dateIso),
        note_date_source: rawDate ? "given" : "today (no date given)",
        author,
        text: entry.text,
        shown_as: shownAs(dateIso, author, entry.text),
      },
      will_save: ["One new note in " + displayName(person.full_name) + "'s Notes, exactly as the patient page's Notes box makes it: " + shownAs(dateIso, author, entry.text)],
      existing_notes_on_case: mine.length,
      recent_notes: recent,
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_add_general_note with this confirm_token unchanged.",
    },
  };
}

// ---- Confirm ------------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_add_general_note, unchanged."),
});

async function confirmAdd(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<NoteClaims>(caller.confirmSecret, a.confirm_token, { k: KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, entry } = check.claims.p;
  if (!entry || typeof entry.id !== "string" || !entry.id || entry.patientId !== pid || !str(entry.text).trim()) {
    return { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad };
  }
  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const ws = caller.workspaceId;
  let repeat = false;
  let saved = false;
  let conflict = false;
  for (let i = 0; i < SAVE_TRIES && !saved; i += 1) {
    const snap = await caller.referrals.notesSnapshot(ws);
    if (!snap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
    const value = snap.data.value;
    if (value !== null && value !== undefined && !Array.isArray(value)) {
      return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't read the Notes list just now. Nothing was saved." };
    }
    const rawList: unknown[] = Array.isArray(value) ? value : [];
    if (rawList.some((e) => str(asObj(e).id) === entry.id)) {
      repeat = true;
      saved = true;
      break;
    }
    const res = await caller.referrals.notesReplace(ws, [...rawList, entry], snap.data.updatedAt);
    if (res.ok) {
      saved = true;
      break;
    }
    if (!res.conflict) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the note just now. Nothing was saved. Please try again." };
    conflict = true;
  }
  if (!saved) {
    return {
      ok: false,
      reason: conflict ? "conflict" : "error",
      refusal: "Someone was changing Notes at the same moment, so G.O.A.T.+ didn't save (Notes are unchanged). Please ask for a new preview and try again.",
    };
  }

  const shown = shownAs(entry.date, entry.author, entry.text);
  return {
    ok: true,
    recordId: entry.id,
    repeat,
    about: { id: person.id, name: person.full_name },
    data: repeat
      ? { saved: true, already_saved: true, message: "This note was already saved from this preview. Nothing new was added.", nothing_sent: NOTHING_SENT }
      : {
          saved: true,
          summary: "Added a note to " + displayName(person.full_name) + "'s Notes: " + shown,
          note_id: entry.id,
          note_date: usDate(entry.date),
          author: entry.author,
          text: entry.text,
          nothing_sent: NOTHING_SENT,
        },
  };
}

// ---- Tools --------------------------------------------------------------------

export const addGeneralNoteTool: ToolDef<typeof addInput> = {
  name: "goat_add_general_note",
  title: "Preview General Note",
  description:
    "Step 1 of 2 to add one General Note to a patient's case (the Notes section on the patient page). Saves NOTHING. " +
    "Give the patient (id or name), the note text, and optionally note_date (MM/DD/YYYY, e.g. an email's date like 12/04/2026; omitted = today). " +
    "If the patient name matches more than one case, returns the matches and saves nothing. If the case already has the same note on that date, asks first. " +
    "Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_add_general_note with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: addInput,
  logTitle: "Previewed General Note",
  gate: generalNoteWriteGate,
  run: prepareAdd,
};

export const confirmAddGeneralNoteTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_add_general_note",
  title: "Save General Note",
  description:
    "Step 2 of 2: saves exactly the note shown by goat_add_general_note. Call it ONLY after you read that preview back and the person clearly said yes. " +
    "Adds one note to the case's Notes and changes nothing else. Sends nothing. Confirming twice adds nothing.",
  kind: "confirm",
  area: "patients",
  input: confirmInput,
  logTitle: "Added General Note",
  gate: generalNoteWriteGate,
  run: confirmAdd,
};

export const GENERAL_NOTE_WRITE_TOOLS: ToolDef[] = [addGeneralNoteTool as unknown as ToolDef, confirmAddGeneralNoteTool as unknown as ToolDef];
