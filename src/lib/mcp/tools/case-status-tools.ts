/**
 * G.O.A.T.+ case status + R&B Sent tools (Mike via G.O.A.T.+ 12/20), e.g. right
 * after the PI Discharge Report & Bills was emailed to the attorney:
 *
 *   goat_update_case_status          Step 1 of 2: preview the new Case Status
 *                                    and/or R&B Sent date on ONE case. Saves NOTHING.
 *   goat_confirm_update_case_status  Step 2 of 2: saves exactly that change.
 *
 * Saves the same fields Save & Close writes on the patient case file page:
 * patients.case_status (the Case Status dropdown's status name), matrix.rbSent
 * (the Additional Details "R&B Sent" box, YYYY-MM-DD) and last_update. The
 * page's own side effects are kept: a closed status with an empty Discharge
 * box (and no attended Discharge visit) auto-fills Discharge with the most
 * recent encounter date, and a changed R&B Sent writes the office's R&B Sent
 * Auto-Note when that rule is On. Additional Details ("Awaiting payment") and
 * Quick Glance ("R&B <date>") read these same fields, so they update the same.
 * Same gates as the other case write tools (referralWriteGate): referral writes
 * flag + confirm secret, the office's "G.O.A.T.+ Write", Demo-only while on,
 * and a role that can edit the Patient List.
 */
import { z } from "zod";
import { AUTO_NOTES_KEY, buildAutoNote, normalizeAutoNoteSettings } from "@/lib/auto-notes";
import { normalizeCaseStatusSettings, statusDisplayLabel } from "@/lib/case-statuses";
import { resolveDischargeDate } from "@/lib/discharge-date";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { CASE_STATUSES_KEY, OFFICE_SETTINGS_KEY, type McpCaller } from "@/lib/mcp/session";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";
import { notesExisting, pickCase, referralWriteGate, writeAutoNote } from "@/lib/mcp/tools/referral-write-tools";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const SAVE_TRIES = 3;
const KIND = "case_status" as const;

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const words = (v: unknown) => str(v).trim().toLowerCase().replace(/\s+/g, " ");

/** YYYY-MM-DD / M/D/YYYY / MM/DD/YY -> YYYY-MM-DD ("" when not a date). */
export function isoOf(v: unknown): string {
  const t = str(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return m[1] + "-" + m[2] + "-" + m[3];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
  if (m) return (m[3].length === 2 ? "20" + m[3] : m[3]) + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
  return "";
}

function realDateIso(raw: string, today: string): string | null {
  const iso = parseDateInput(raw, today);
  if (!iso) return null;
  const d = new Date(iso + "T12:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

interface Change {
  field: "case_status" | "rb_sent" | "discharge";
  from: string;
  to: string;
}
interface Claims {
  pid: string;
  changes: Change[];
  /** The R&B Sent date (ISO) being set, for the Auto-Note. */
  rbNote: string | null;
}

const FIELD_LABEL = { case_status: "Case Status", rb_sent: "R&B Sent", discharge: "Discharge" } as const;

const updateInput = z.object({
  ...patientLookupShape,
  case_status: z
    .string()
    .max(80)
    .optional()
    .describe('The new Case Status, one of the office\'s Case Statuses (e.g. "Submitted"). Omitted = "Submitted".'),
  rb_sent_date: z
    .string()
    .max(20)
    .optional()
    .describe('R&B Sent date: YYYY-MM-DD, MM/DD/YYYY, "today" or "yesterday". Omitted = today when the status becomes Submitted; otherwise the R&B Sent date is left as it is.'),
});

async function prepare(caller: McpCaller, a: z.infer<typeof updateInput>, now: Date): Promise<ToolResult> {
  const today = isoDateInZone(now, caller.timezone);
  const kv = await loadKv(caller, [CASE_STATUSES_KEY]);
  if (!kv) return { ok: false, reason: "error", refusal: CANT_READ };
  const statuses = normalizeCaseStatusSettings(kv.get(CASE_STATUSES_KEY)).statuses;
  const askedStatus = (a.case_status ?? "").trim() || "Submitted";
  const target =
    statuses.find((s) => words(s.name) === words(askedStatus)) ?? statuses.find((s) => words(statusDisplayLabel(s)) === words(askedStatus));
  if (!target) {
    return {
      ok: false,
      reason: "input",
      refusal:
        'Nothing was saved. "' + askedStatus + '" isn\'t one of this office\'s Case Statuses. Valid Case Statuses: ' +
        statuses.map((s) => statusDisplayLabel(s)).join(", ") + ".",
    };
  }

  let rbIso: string | null = null;
  if (typeof a.rb_sent_date === "string" && a.rb_sent_date.trim()) {
    rbIso = realDateIso(a.rb_sent_date, today);
    if (!rbIso) return { ok: false, reason: "input", refusal: 'Nothing was saved. The R&B Sent date "' + a.rb_sent_date + '" must be a real date like 2026-12-20.' };
  } else if (words(target.name) === "submitted") {
    rbIso = today;
  }

  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const caseRes = await caller.referrals.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!caseRes.data) return { ok: false, reason: "other", refusal: "G.O.A.T. couldn't open that case. Nothing was saved." };
  const row = caseRes.data.row;
  if (row.is_cash_patient === true) {
    return { ok: false, reason: "other", refusal: displayName(person.full_name) + " is a cash (non-PI) patient, and cash patients have no Case Status on the patient page, so nothing was saved." };
  }
  const matrix = asObj(row.matrix);
  const curStatus = str(row.case_status).trim() || "Active";

  const warnings: string[] = [];
  const changes: Change[] = [];
  const unchanged: string[] = [];
  const statusChanges = words(curStatus) !== words(target.name);
  if (statusChanges) changes.push({ field: "case_status", from: curStatus, to: target.name });
  else unchanged.push("Case Status is already " + statusDisplayLabel(target));
  if (rbIso) {
    if (isoOf(matrix.rbSent) === rbIso) unchanged.push("R&B Sent is already " + usDate(rbIso));
    else changes.push({ field: "rb_sent", from: str(matrix.rbSent), to: rbIso });
  }

  // Closed status: the page auto-fills an empty Discharge box (unless an attended
  // Discharge visit gives the date) with the most recent encounter date.
  if (target.isCaseClosed && statusChanges && !str(matrix.discharge).trim()) {
    const [apptRes, encRes] = await Promise.all([
      caller.reader.appointments(caller.workspaceId, { patientIds: [person.id] }),
      caller.encounters.encountersForPatient(caller.workspaceId, person.id),
    ]);
    if (apptRes.ok && encRes.ok) {
      const appts = apptRes.data.map((x) => ({ appointmentType: x.appointment_type, date: x.date, status: x.status }));
      const info = resolveDischargeDate("", appts as never, today);
      if (!info.visit) {
        const latest = encRes.data.map((e) => isoOf(e.encounter_date)).filter(Boolean).sort().at(-1) ?? "";
        if (latest) changes.push({ field: "discharge", from: "", to: latest });
      }
    }
  }
  if (words(target.name) === "dropped" && statusChanges) {
    warnings.push("On the patient page, marking a case Dropped asks whether to delete future Scheduled appointments. G.O.A.T.+ never deletes appointments; do that on the patient page if needed.");
  }

  if (!changes.length) {
    return { ok: true, about: { id: person.id, name: person.full_name }, data: { no_change: true, message: unchanged.join("; ") + ". Nothing to change.", nothing_saved: true } };
  }

  const rbChanged = changes.find((c) => c.field === "rb_sent");
  const notePlans = rbChanged ? await planRbNote(caller, person, row, rbChanged.to, now, await notesExisting(caller)) : [];
  const claims: Claims = { pid: person.id, changes, rbNote: rbChanged ? rbChanged.to : null };
  const token = mintConfirmToken(caller.confirmSecret, { k: KIND, u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const labelOf = (name: string) => {
    const s = statuses.find((x) => words(x.name) === words(name));
    return s ? statusDisplayLabel(s) : name;
  };
  const show = (c: Change, v: string) => (c.field === "case_status" ? labelOf(v) || "(blank)" : isoOf(v) ? usDate(isoOf(v)) : "(blank)");
  const desc = changes.map((c) => FIELD_LABEL[c.field] + " " + show(c, c.from) + " → " + show(c, c.to)).join("; ");
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        changes: changes.map((c) => ({ field: c.field, label: FIELD_LABEL[c.field], before: show(c, c.from), after: show(c, c.to) })),
      },
      will_save: [
        "On " + displayName(person.full_name) + "'s case: " + desc + ". Nothing else on the case changes.",
        ...notePlans.map((n) => 'An Auto-Note in the case\'s Notes, the same one entering this R&B Sent date on the page writes: "' + n.text + '"'),
      ],
      unchanged,
      warnings,
      auto_notes: notePlans.map((n) => n.text),
      nothing_saved_yet: true,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_update_case_status with this confirm_token unchanged.",
    },
  };
}

interface NotePlan {
  text: string;
  date: string;
  autoKey: string;
}

async function planRbNote(caller: McpCaller, person: PatientRowLite, row: Record<string, unknown>, rbIso: string, now: Date, existing: { autoKey?: string }[]): Promise<NotePlan[]> {
  const kv = await loadKv(caller, [AUTO_NOTES_KEY, OFFICE_SETTINGS_KEY]);
  if (!kv) return [];
  const note = buildAutoNote(
    normalizeAutoNoteSettings(kv.get(AUTO_NOTES_KEY)),
    {
      event: "rbSent",
      patient: { id: person.id, fullName: person.full_name, dob: person.dob, dateOfLoss: str(row.date_of_loss) || person.date_of_loss, attorney: str(row.attorney) || person.attorney },
      date: usDate(rbIso),
      officeName: normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY)).officeName,
      today: isoDateInZone(now, caller.timezone),
    },
    existing,
  );
  return note ? [{ text: note.text, date: note.date, autoKey: note.autoKey }] : [];
}

// ---- Confirm ----------------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_update_case_status, unchanged."),
});

const curOf = (row: Record<string, unknown>, field: Change["field"]) =>
  field === "case_status" ? str(row.case_status).trim() || "Active" : str(asObj(row.matrix)[field === "rb_sent" ? "rbSent" : "discharge"]).trim();
const eq = (field: Change["field"], a: string, b: string) =>
  field === "case_status" ? words(a) === words(b) : isoOf(a) === isoOf(b) && Boolean(isoOf(a)) === Boolean(isoOf(b));

async function confirm(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<Claims>(caller.confirmSecret, a.confirm_token, { k: KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, changes, rbNote } = check.claims.p;
  const patients = await loadPatients(caller);
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const person = patients.find((p) => p.id === pid);
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };
  const writer = caller.referrals;
  if (!writer.updateCaseStatus) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save to that case just now. Nothing was saved. Please try again." };

  let repeat = false;
  let savedOk = false;
  let conflict = false;
  for (let i = 0; i < SAVE_TRIES && !savedOk; i += 1) {
    const cur = await writer.caseForUpdate(caller.workspaceId, pid);
    if (!cur.ok) return { ok: false, reason: "error", refusal: CANT_READ };
    if (!cur.data) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };
    const row = cur.data.row;
    if (changes.every((c) => eq(c.field, curOf(row, c.field), c.to))) {
      repeat = true;
      savedOk = true;
      break;
    }
    const moved = changes.filter((c) => !eq(c.field, curOf(row, c.field), c.from));
    if (moved.length) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "That case's " + moved.map((c) => FIELD_LABEL[c.field] + " (now " + (curOf(row, c.field) || "blank") + ")").join(", ") + " was changed since the preview, so nothing was saved. Ask for a new preview.",
      };
    }
    const matrix = { ...asObj(row.matrix) };
    let status: string | undefined;
    for (const c of changes) {
      if (c.field === "case_status") status = c.to;
      else matrix[c.field === "rb_sent" ? "rbSent" : "discharge"] = c.to;
    }
    const res = await writer.updateCaseStatus(caller.workspaceId, pid, cur.data.updatedAt, {
      ...(status !== undefined ? { case_status: status } : {}),
      matrix,
      last_update: isoDateInZone(now, caller.timezone),
    });
    if (res.ok) {
      savedOk = true;
      break;
    }
    if (!res.conflict) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save to that case just now. Nothing was saved. Please try again." };
    conflict = true;
  }
  if (!savedOk) {
    return { ok: false, reason: conflict ? "conflict" : "error", refusal: "Someone was changing this case at the same moment, so G.O.A.T.+ didn't save (the case is unchanged). Please ask for a new preview and try again." };
  }

  const autoNotesAdded: string[] = [];
  if (rbNote) {
    const caseNow = await writer.caseForUpdate(caller.workspaceId, pid);
    const plans = await planRbNote(caller, person, caseNow.ok && caseNow.data ? caseNow.data.row : {}, rbNote, now, await notesExisting(caller));
    for (const p of plans) if (await writeAutoNote(caller, person, p, now)) autoNotesAdded.push(p.text);
  }

  const after = await writer.caseForUpdate(caller.workspaceId, pid);
  const rowNow = after.ok && after.data ? after.data.row : {};
  const m = asObj(rowNow.matrix);
  const rbNow = isoOf(m.rbSent);
  return {
    ok: true,
    recordId: pid,
    repeat,
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      ...(repeat ? { already_saved: true } : {}),
      summary: repeat
        ? "That change was already saved from this preview. Nothing new was saved."
        : "Saved on " + displayName(person.full_name) + "'s case: " + changes.map((c) => FIELD_LABEL[c.field] + " → " + (c.field === "case_status" ? c.to : usDate(c.to))).join("; ") + ".",
      case_status: str(rowNow.case_status) || "Active",
      rb_sent: rbNow ? usDate(rbNow) : "",
      discharge: isoOf(m.discharge) ? usDate(isoOf(m.discharge)) : str(m.discharge),
      quick_glance: rbNow ? "R&B " + usDate(rbNow).replace(/^(\d{2})\/(\d{2})\/\d{2}(\d{2})$/, "$1/$2/$3") : "R&B —",
      auto_notes_added: autoNotesAdded,
    },
  };
}

export const updateCaseStatusTool: ToolDef<typeof updateInput> = {
  name: "goat_update_case_status",
  title: "Preview Case Status / R&B Sent",
  description:
    "Step 1 of 2 to change ONE patient's Case Status and/or R&B Sent date, e.g. right after the PI Discharge Report & Bills was emailed to the attorney: mark the case Submitted and set R&B Sent. Saves NOTHING. " +
    "Give the patient (patient, patient_id or a name), optionally case_status (omitted = Submitted; must be one of the office's Case Statuses) and optionally rb_sent_date (YYYY-MM-DD or MM/DD/YYYY; omitted = today when Submitted, otherwise unchanged). " +
    "Saves the same fields as Save & Close on the patient case file, so Additional Details and Quick Glance update the same way. " +
    "Read the preview (before → after) back and ask if it's right. Only after a clear yes, call goat_confirm_update_case_status with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: updateInput,
  logTitle: "Previewed Case Status",
  gate: referralWriteGate,
  run: prepare,
};

export const confirmUpdateCaseStatusTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_update_case_status",
  title: "Save Case Status / R&B Sent",
  description:
    "Step 2 of 2: saves exactly the Case Status / R&B Sent change shown by goat_update_case_status. Call it ONLY after you read that preview back and the person clearly said yes. Changes only those fields on that one case. Confirming twice saves nothing new.",
  kind: "confirm",
  area: "patients",
  input: confirmInput,
  logTitle: "Changed Case Status",
  gate: referralWriteGate,
  run: confirm,
};

export const CASE_STATUS_WRITE_TOOLS: ToolDef[] = [updateCaseStatusTool as unknown as ToolDef, confirmUpdateCaseStatusTool as unknown as ToolDef];
