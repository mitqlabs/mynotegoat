/**
 * G.O.A.T.+ Phase 2: the two confirmed-write tool pairs.
 *
 *   Add New Patient   goat_prepare_new_patient  → preview, saves NOTHING
 *                     goat_confirm_new_patient  → saves exactly that preview
 *   Book Appointment  goat_prepare_booking      → preview, saves NOTHING
 *                     goat_confirm_booking      → saves exactly that preview
 *
 * Both pairs reuse the app's own rules (no second copy of the logic):
 *   - the New Patient popup's checks (reviewCasePopup, findDuplicateCases,
 *     buildNewPatientRecord, scheduleCaseLabel) and the Intake rule (#339);
 *   - G.O.A.T. booking (finishDraft / bookingType / snapToOfficeHours /
 *     firstOpenTime) with the Schedule's office-hours, slot and closed-day rules;
 *   - the Patients / Schedule row builders the browser saves with (cloud-rows).
 *
 * Only roles that can edit the Patient List / Schedule in the app get these
 * tools (hidden otherwise AND refused on the server). While
 * MCP_CONNECTOR_DEMO_ONLY is on they refuse every office but the Demo Office.
 * Insert-only: no edits, no deletes, nothing is sent to anyone.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import { appointmentRowFrom, patientRowFrom } from "@/lib/cloud-rows";
import { closedDateHit } from "@/lib/closed-date-booking";
import { bookingType, finishDraft, firstOpenTime, parseBookingTime, snapToOfficeHours, type BookingDraft } from "@/lib/goat-booking";
import { resolveRequestedDay } from "@/lib/goat-howto";
import { normalizeAttorneyKey } from "@/lib/attorney-name";
import { normalizeCaseStatusSettings } from "@/lib/case-statuses";
import { isSelfRepresentedAttorney } from "@/lib/attorney-picker";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { activeKeyDates, normalizeKeyDates } from "@/lib/key-dates";
import { isObviouslyBadPatientName, officeDefaultsForDraft, reviewCasePopup, scheduleCaseLabel } from "@/lib/new-patient-intake";
import { buildNewPatientRecord, cleanString, toIsoDate } from "@/lib/new-patient-record";
import { duplicateDateIso, findDuplicateCases, splitPatientName } from "@/lib/patient-duplicate";
import { isInNewPatientIntake } from "@/lib/patient-list-intake";
import { formatUsPhoneInput, optionalPatientPhoneProblem, hasPatientPhone } from "@/lib/phone-format";
import { locationLabel } from "@/lib/office-settings";
import { normalizeAppointmentTypes } from "@/lib/schedule-appointment-types";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";
import { normalizeScheduleSettings, type ScheduleSettingsConfig } from "@/lib/schedule-settings";
import { to12hLabel } from "@/lib/time-12h";
import type { PatientRecord } from "@/lib/mock-data";
import { TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { CANT_VERIFY, CASE_STATUSES_KEY, type McpCaller } from "@/lib/mcp/session";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { roleLabel } from "@/lib/mcp/access";
import { KEYS, normalizeContacts, toScheduleRecord } from "@/lib/mcp/records";
import { intakeIndexOf } from "@/lib/mcp/tools/case-context";
import { pickPatient } from "@/lib/mcp/tools/read-tools";
import {
  attorneyWords,
  displayName,
  isoDateInZone,
  officeLocations,
  parseDateInput,
  time12,
  usDate,
  weekdayName,
  type ToolDef,
  type ToolResult,
} from "@/lib/mcp/tools/shared";

const APPOINTMENT_TYPES_KEY = "casemate.schedule-appointment-types.v1";
const PREVIEW_MINUTES = 15;

// ---- Who may use these (server-side; the tool list is only a convenience) ----

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

function writeGate(caller: McpCaller, need: "patients" | "appointments"): Gate {
  if (!caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (caller.access.access(need) !== "edit") {
    const what = need === "patients" ? "add patients" : "book appointments";
    return {
      reason: "role",
      message: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't ${what} in NoteGoat, so G.O.A.T.+ can't either. Nothing was saved.`,
    };
  }
  return null;
}

const patientGate = (caller: McpCaller): Gate => writeGate(caller, "patients");
const bookingGate = (caller: McpCaller): Gate => {
  const g = writeGate(caller, "appointments");
  if (g) return g;
  if (!caller.access.canView("patients")) {
    return { reason: "role", message: "Your NoteGoat role can't open the Patient List, so G.O.A.T.+ can't pick a patient to book. Nothing was saved." };
  }
  return null;
};

// ---- Small helpers --------------------------------------------------------------

function realDate(raw: string | undefined): string | null {
  const iso = toIsoDate(raw);
  if (!iso) return null;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const mdy = (iso: string) => usDate(iso);
const phoneDigits = (v: string) => v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

function settingsFor(caller: McpCaller, kv: Map<string, unknown>, locationId: string): ScheduleSettingsConfig {
  const global = normalizeScheduleSettings(kv.get(KEYS.schedule));
  const locs = officeLocations(caller);
  const loc = locs.find((l) => l.id === locationId) ?? (locs.length === 1 ? locs[0] : null);
  return loc?.officeHours ? { ...global, officeHours: loc.officeHours } : global;
}

function visitWords(a: Pick<ScheduleAppointmentRecord, "date" | "startTime" | "appointmentType" | "durationMin" | "provider" | "location">) {
  return {
    date: usDate(a.date),
    weekday: weekdayName(a.date),
    time: a.startTime ? time12(a.startTime) : "No time set",
    type: a.appointmentType,
    minutes: a.durationMin,
    provider: a.provider || "",
    location: a.location || "",
  };
}

/** Same address text the New Patient screen saves (composePatientAddress). */
function patientAddress(a: { address?: string; street?: string; unit?: string; city?: string; state?: string; zip?: string }): string {
  const street = cleanString(a.street);
  const unit = cleanString(a.unit);
  const city = cleanString(a.city);
  const state = cleanString(a.state).toUpperCase();
  const zip = cleanString(a.zip);
  if (!street && !unit && !city && !state && !zip) return cleanString(a.address).replace(/\s+/g, " ");
  const cityStateZip = [city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [street, unit, cityStateZip].filter(Boolean).join(", ");
}

/** "HH:MM" → minutes since midnight. */
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

const NOTHING_SENT = "No text or email is sent by G.O.A.T.+.";

// ---- Add New Patient ---------------------------------------------------------------

const newPatientInput = z.object({
  first_name: z.string().max(60).optional().describe("Patient's first name. Required unless full_name is given."),
  last_name: z.string().max(60).optional().describe("Patient's last name. Required unless full_name is given."),
  full_name: z.string().max(120).optional().describe('Full name instead of first_name + last_name: "First Last" or "Last, First".'),
  doi: z.string().max(20).optional().describe("Same as date_of_injury (either name works)."),
  dob: z.string().max(20).optional().describe("Same as date_of_birth (either name works)."),
  location_id: z.string().max(80).optional().describe("Same as location (location id or name)."),
  case_number: z.string().max(40).optional().describe("Optional. NoteGoat builds the Case # itself from the date of injury and name; if given it must match that, otherwise it is refused."),
  case_status: z.string().max(40).optional().describe("Optional. A new case always starts with the office's starting Case Status (Active), the same as + Case."),
  phone: z.string().max(40).optional().describe("Patient's phone number (10 digits). Optional: leave it out (or blank) when there is no phone."),
  date_of_injury: z.string().max(20).optional().describe("MM/DD/YYYY. Leave out when not known yet (it can be added later in NoteGoat). Ignored for cash patients."),
  date_of_loss: z.string().max(20).optional().describe("Same as date_of_injury (either name works)."),
  date_of_birth: z.string().max(20).optional().describe("MM/DD/YYYY. Optional."),
  attorney: z.string().max(120).optional().describe('Attorney or law firm. Leave out for "Self" (no attorney).'),
  cash_patient: z.boolean().optional().describe("true for a cash (non-PI) patient."),
  email: z.string().max(120).optional(),
  sex: z.enum(["Male", "Female", "Other"]).optional(),
  marital_status: z.enum(["Single", "Married", "Divorced", "Widowed"]).optional(),
  address: z.string().max(240).optional().describe("Full address as one line. Or give street / unit / city / state / zip instead."),
  street: z.string().max(120).optional(),
  unit: z.string().max(40).optional().describe("Apartment / unit."),
  city: z.string().max(80).optional(),
  state: z.string().max(20).optional(),
  zip: z.string().max(12).optional(),
  case_type: z.string().max(40).optional().describe('"PI" / "Personal Injury" (default) or "Cash". Cash is the same as cash_patient: true.'),
  notes: z.string().max(500).optional().describe("One short note for the patient's chart (no clinical notes)."),
  location: z.string().max(80).optional().describe("Location name or nickname. Needed when the office has more than one location."),
  first_visit_date: z.string().max(20).optional().describe("Optional first (New Patient) visit date: MM/DD/YYYY, YYYY-MM-DD, \"today\" or \"tomorrow\"."),
  first_visit_time: z.string().max(20).optional().describe('Optional first visit time, e.g. "3:00 PM". Needs first_visit_date.'),
  allow_duplicate: z.boolean().optional().describe("Only after the person was told about a matching chart and said to add it anyway."),
});

interface PatientClaims {
  patient: PatientRecord;
  visit: ScheduleAppointmentRecord | null;
  dupOk: boolean;
}

function dupSummary(p: { id: string; full_name: string; dob: string; date_of_loss: string; case_status: string }) {
  return {
    patient_id: p.id,
    name: displayName(p.full_name),
    date_of_birth: p.dob ? usDate(p.dob) : "",
    date_of_injury: p.date_of_loss ? usDate(p.date_of_loss) : "",
    status: p.case_status || "Active",
  };
}

async function prepareNewPatient(caller: McpCaller, a: z.infer<typeof newPatientInput>, now: Date): Promise<ToolResult> {
  let first = cleanString(a.first_name).replace(/\s+/g, " ");
  let last = cleanString(a.last_name).replace(/\s+/g, " ");
  const fullIn = cleanString(a.full_name).replace(/\s+/g, " ");
  if ((!first || !last) && fullIn) {
    if (fullIn.includes(",")) {
      const [l, f] = fullIn.split(",").map((x) => x.trim());
      last = last || l;
      first = first || f;
    } else {
      const parts = fullIn.split(" ");
      if (parts.length >= 2) {
        first = first || parts.slice(0, -1).join(" ");
        last = last || parts[parts.length - 1];
      }
    }
  }
  const problems: string[] = [];
  if (!first || !last) problems.push("Both a first and last name are needed (first_name + last_name, or full_name).");
  if (isObviouslyBadPatientName(first, last)) problems.push("That doesn't look like a real first and last name.");
  const phoneRaw = cleanString(a.phone);
  const phoneProblem = optionalPatientPhoneProblem(phoneRaw);
  if (phoneProblem) problems.push(phoneProblem);
  const today = isoDateInZone(now, caller.timezone);
  const caseType = cleanString(a.case_type).toLowerCase();
  if (caseType && !/^(pi|personal injury|personal-injury|cash|cash patient|non-pi|non pi)$/.test(caseType)) problems.push('case_type must be "PI" or "Cash".');
  const cash = a.cash_patient === true || /^cash|^non/.test(caseType);
  const doiIn = cleanString(a.date_of_injury) || cleanString(a.date_of_loss) || cleanString(a.doi);
  let doi = "";
  if (!cash && doiIn) {
    const iso = realDate(doiIn);
    if (!iso) problems.push("Date of injury must be a real date like 03/14/2026 (or left out).");
    else if (iso > today) problems.push("Date of injury can't be in the future.");
    else doi = iso;
  }
  let dob = "";
  const dobIn = cleanString(a.date_of_birth) || cleanString(a.dob);
  if (dobIn) {
    const iso = realDate(dobIn);
    if (!iso || iso >= today) problems.push("Date of birth must be a real past date like 07/21/1985 (or left out).");
    else dob = iso;
  }
  let visitIso = "";
  if (cleanString(a.first_visit_time) && !cleanString(a.first_visit_date)) problems.push("A first visit time needs a first visit date.");
  if (cleanString(a.first_visit_date)) {
    const iso = parseDateInput(a.first_visit_date, today);
    if (!iso || !realDate(iso)) problems.push("The first visit date must be a real date like 12/21/2026.");
    else if (iso < today) problems.push("The first visit date can't be in the past.");
    else visitIso = iso;
  }
  // The location the office needs. One location fills itself in.
  const locs = officeLocations(caller);
  let locationId = "";
  if (locs.length === 1) locationId = locs[0].id;
  else if (locs.length > 1) {
    const v = (cleanString(a.location) || cleanString(a.location_id)).toLowerCase();
    const hit = v ? locs.find((l) => l.id.toLowerCase() === v || l.nickname.trim().toLowerCase() === v || l.name.trim().toLowerCase() === v) : undefined;
    if (hit) locationId = hit.id;
    else problems.push(v ? `There is no location called "${cleanString(a.location) || cleanString(a.location_id)}".` : "Which location is this patient at?");
    if (!hit) problems.push(`The locations are: ${locs.map((l) => locationLabel(l)).join(", ")}.`);
  }
  if (visitIso && caller.access.access("appointments") !== "edit") {
    problems.push("Your NoteGoat role can't book appointments, so leave out the first visit (or ask someone who can).");
  }
  if (problems.length) return { ok: false, reason: "input", refusal: `Nothing was saved. ${problems.join(" ")}` };

  const [patients, kv] = await Promise.all([
    loadPatients(caller),
    loadKv(caller, [KEYS.schedule, APPOINTMENT_TYPES_KEY, KEYS.keyDates, CASE_STATUSES_KEY, KEYS.contacts]),
  ]);
  if (!patients || !kv) return { ok: false, refusal: CANT_VERIFY, reason: "error" };

  // Matching charts: same name + date of injury (the app's own duplicate rule),
  // or the same name + date of birth. A plain same-name chart is only mentioned.
  const asDup = patients.map((p) => ({ id: p.id, fullName: p.full_name, dateOfLoss: p.date_of_loss }));
  const sameCase = new Set(findDuplicateCases(asDup, { firstName: first, lastName: last, dateOfLoss: doi }).map((p) => p.id));
  const sameName = patients.filter((p) => {
    const n = splitPatientName(p.full_name);
    return norm(n.first) === norm(first) && norm(n.last) === norm(last);
  });
  const sameDob = dob ? sameName.filter((p) => duplicateDateIso(p.dob) === dob && !sameCase.has(p.id)) : [];
  const exact = [...patients.filter((p) => sameCase.has(p.id)), ...sameDob];
  const nameOnly = sameName.filter((p) => !exact.some((e) => e.id === p.id));
  // Same phone + same date of injury (a different spelling of the name) is also surfaced.
  const phoneKey = phoneDigits(phoneRaw);
  const phoneDoi = phoneKey.length === 10 && doi
    ? patients.filter((p) => phoneDigits(p.phone ?? "") === phoneKey && duplicateDateIso(p.date_of_loss) === doi && !sameCase.has(p.id) && !sameName.includes(p))
    : [];
  const potentialDuplicates = [
    ...exact.map((p) => ({ ...dupSummary(p), why: "Same name and same date of birth or injury" })),
    ...nameOnly.map((p) => ({ ...dupSummary(p), why: "Same name" })),
    ...phoneDoi.map((p) => ({ ...dupSummary(p), why: "Same phone and same date of injury" })),
  ].slice(0, 8);
  if (exact.length && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        nothing_saved: true,
        duplicate_found: true,
        question: "A chart with the same name and the same date of birth or injury is already in NoteGoat. Ask whether to add this as another case anyway. If they say yes, call goat_prepare_new_patient again with allow_duplicate set to true. Do not save without asking.",
        matches: exact.slice(0, 5).map(dupSummary),
        potential_duplicates: potentialDuplicates,
      },
    };
  }

  const types = normalizeAppointmentTypes(kv.get(APPOINTMENT_TYPES_KEY));
  const settings = settingsFor(caller, kv, locationId);
  const keyDates = activeKeyDates(normalizeKeyDates(kv.get(KEYS.keyDates)));
  const appts = visitIso ? await caller.reader.appointments(caller.workspaceId, { from: visitIso, to: visitIso }) : null;
  if (appts && !appts.ok) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
  const dayAppts = appts && appts.ok ? appts.data.map(toScheduleRecord) : [];

  // The first visit goes through the New Patient popup's own review.
  let visit: ScheduleAppointmentRecord | null = null;
  let initialExamIso = "";
  const warnings: string[] = [];
  const id = `PT-${now.getTime()}-${String(randomInt(1000)).padStart(3, "0")}`;
  const caseSettings = normalizeCaseStatusSettings(kv.get(CASE_STATUSES_KEY));
  const caseStatus = (caseSettings.statuses.find((s) => s.name.trim().toLowerCase() === "active")?.name ?? caseSettings.statuses[0]?.name ?? "Active") as PatientRecord["caseStatus"];
  const wantStatus = cleanString(a.case_status);
  if (wantStatus && wantStatus.toLowerCase() !== String(caseStatus).toLowerCase()) {
    return { ok: false, reason: "input", refusal: `Nothing was saved. A new case always starts as ${caseStatus}, the same as + Case. Change the Case Status on the patient file after it's added.` };
  }
  const lien = caseSettings.lienOptions.find((o) => o.trim().toLowerCase() === "pending") ?? caseSettings.lienOptions[0] ?? "Not Set";

  if (visitIso) {
    const closed = closedDateHit(keyDates, visitIso);
    if (closed) {
      return { ok: true, data: { nothing_saved: true, visit_problem: `The office is closed on ${mdy(visitIso)}${closed.reason ? ` (${closed.reason})` : ""}. Ask for another first visit date, or leave the visit out.` } };
    }
    const reviewed = reviewCasePopup(
      { attorney: a.attorney ?? "", attorneyPhone: "", dateOfLoss: doi ? mdy(doi) : "", evalDate: mdy(visitIso), evalTime: cleanString(a.first_visit_time) },
      { appointments: dayAppts, settings, types },
    );
    if (!reviewed.ok) {
      const open = reviewed.conflict?.suggestions ?? [];
      return {
        ok: true,
        data: {
          nothing_saved: true,
          visit_problem: reviewed.message,
          ...(open.length ? { open_times_nearby: open.map(to12hLabel) } : {}),
          question: "The patient was NOT added. Ask whether to use one of the open times, another day, or add the patient without a first visit.",
        },
      };
    }
    if (reviewed.visit) {
      initialExamIso = cash ? "" : reviewed.initialExamIso;
      const base = officeDefaultsForDraft({ provider: "", location: "" }, { doctorName: caller.office.doctorName, officeName: caller.office.officeName });
      visit = {
        id: randomUUID(),
        patientId: id,
        patientName: `${last}, ${first}`,
        provider: base.provider,
        location: base.location,
        appointmentType: reviewed.visit.type,
        caseLabel: cash ? "" : scheduleCaseLabel(doi, `${last}, ${first}`),
        room: "",
        date: reviewed.visit.iso,
        startTime: reviewed.visit.time,
        durationMin: reviewed.visit.durationMin,
        status: "Scheduled",
        note: "",
        overrideOfficeHours: false,
      };
      if (!reviewed.visit.time) warnings.push("The first visit has a date but no time, so it will show as \"No time\" on the Schedule.");
    }
  }

  let attorneyText = cleanString(a.attorney).replace(/\s+/g, " ");
  let attorneyMatch: Record<string, unknown> | null = null;
  if (!cash && attorneyText && isSelfRepresentedAttorney(attorneyText)) attorneyText = "Self";
  if (!cash && attorneyText && attorneyText !== "Self") {
    // Same Contacts filter and name key as the + Case attorney dropdown on the Patient List.
    const contactKey = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
    const firms = normalizeContacts(kv.get(KEYS.contacts)).filter((c) => contactKey(c.category) === "attorney");
    const key = contactKey(attorneyText);
    let hits = firms.filter((c) => contactKey(c.name) === key);
    if (!hits.length) {
      const core = normalizeAttorneyKey(attorneyText);
      hits = core ? firms.filter((c) => normalizeAttorneyKey(c.name) === core) : [];
    }
    const names = [...new Set(hits.map((c) => c.name.trim()))];
    if (names.length === 1) {
      attorneyText = names[0];
      attorneyMatch = { matched: true, contact_name: names[0], contact_phone: hits[0].phone ? formatUsPhoneInput(phoneDigits(hits[0].phone)) : "" };
    } else if (names.length > 1) {
      return { ok: true, data: { nothing_saved: true, needs_choice: true, attorney_choices: names, question: `More than one attorney in Contacts matches "${attorneyText}". Ask which one.` } };
    } else {
      attorneyMatch = { matched: false, note: `"${attorneyText}" is not in Contacts. It will be saved as typed, the same as typing a new attorney in + Case.` };
    }
  }
  const attorney = cash ? "" : attorneyText || "Self";
  const record = buildNewPatientRecord(
    {
      firstName: first,
      lastName: last,
      sex: a.sex,
      maritalStatus: a.marital_status,
      address: patientAddress(a),
      attorney,
      dob,
      dateOfLoss: cash ? "" : doi,
      initialExam: initialExamIso,
      phone: phoneRaw ? formatUsPhoneInput(phoneDigits(phoneRaw)) : undefined,
      email: cleanString(a.email),
      caseStatus,
      lienStatus: cash ? "" : lien,
      priorCare: "",
      notes: cleanString(a.notes),
      isCashPatient: cash,
      locationId: locationId || undefined,
    },
    { id, createdAtIso: now.toISOString(), todayIso: today, caseNumberFormat: caller.office.caseNumberFormat, existingCaseSeqs: patients.map((p) => p.matrix?.caseSeq) },
  );
  if (!record) return { ok: false, reason: "input", refusal: "Nothing was saved. Both a first and last name are needed." };
  const wantCase = cleanString(a.case_number).replace(/\s+/g, "").toUpperCase();
  const builtCase = cash ? "" : caseNumberOf(record);
  if (wantCase && wantCase !== builtCase.toUpperCase()) {
    return { ok: false, reason: "input", refusal: `Nothing was saved. NoteGoat builds the Case # itself from the date of injury and name${builtCase ? ` (${builtCase})` : " (blank until there is a date of injury)"}, the same as + Case. Leave case_number out.` };
  }

  // Where the new chart shows up (the Intake rule from #339, computed the same way as the Patient List).
  const intakeAppts = [...dayAppts, ...(visit ? [visit] : [])].map((v) => ({
    id: v.id, patient_id: v.patientId, patient_name: v.patientName, provider: v.provider, location: v.location, appointment_type: v.appointmentType, room: "", date: v.date, start_time: v.startTime, duration_min: v.durationMin, status: v.status,
  }));
  const ctx = intakeIndexOf(intakeAppts, today);
  const inIntake = isInNewPatientIntake({ id, fullName: record.fullName, attorney: record.attorney, isCashPatient: record.isCashPatient === true, matrix: record.matrix }, ctx.index, ctx.todayIso);

  if (nameOnly.length) warnings.push(`${nameOnly.length === 1 ? "A chart" : `${nameOnly.length} charts`} with the same name already exist (different birth or injury date). This will be a separate new chart.`);
  if (exact.length) warnings.push("Matching charts exist, and you said to add this one anyway.");
  if (!cash && !doi) warnings.push("No date of injury yet. It can be added later in NoteGoat.");

  const claims: PatientClaims = { patient: record, visit, dupOk: a.allow_duplicate === true };
  const token = mintConfirmToken(caller.confirmSecret, { k: "patient", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const aw = attorneyWords(record.attorney);
  return {
    ok: true,
    data: {
      nothing_saved_yet: true,
      preview: {
        name: displayName(record.fullName),
        stored_name: record.fullName,
        phone: hasPatientPhone(record.phone) ? record.phone : "No phone",
        email: record.email || "",
        address: record.address || "",
        marital_status: record.maritalStatus ?? "",
        date_of_birth: record.dob ? usDate(record.dob) : "",
        sex: record.sex ?? "",
        case_type: cash ? "Cash (non-PI)" : "Personal injury",
        attorney: cash ? "" : aw.attorney,
        date_of_injury: record.dateOfLoss ? usDate(record.dateOfLoss) : "",
        case_number: cash ? "" : caseNumberOf(record),
        case_status: record.caseStatus,
        lien: cash ? "" : lien,
        location: locationId ? locationLabel(locs.find((l) => l.id === locationId)!) : "",
        chart_note: cleanString(a.notes),
        initial_exam: record.matrix?.initialExam ? usDate(record.matrix.initialExam) : "",
        first_visit: visit ? visitWords(visit) : null,
        shows_up_in: cash ? "The Patient List (cash patient)." : inIntake ? "New Patient Intake, until a visit is checked in (the same rule as the New Patient screen)." : "The Patient List.",
      },
      warnings,
      potential_duplicates: potentialDuplicates,
      ...(attorneyMatch ? { attorney_match: attorneyMatch } : {}),
      confirm_token: token,
      expires_in_minutes: PREVIEW_MINUTES,
      next_step: "Show the person this preview in plain words and ask if they want it saved. Only after a clear yes, call goat_confirm_new_patient with this confirm_token, unchanged. To change anything, call goat_prepare_new_patient again. Nothing is saved until then.",
      note: NOTHING_SENT,
    },
  };
}

async function confirmNewPatient(caller: McpCaller, a: { confirm_token: string }, now: Date): Promise<ToolResult> {
  const opened = openConfirmToken<PatientClaims>(caller.confirmSecret, a.confirm_token, { k: "patient", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
  const { patient, visit, dupOk } = opened.claims.p;
  if (!patient?.id || !/^PT-\d+-\d{3}$/.test(patient.id) || !patient.fullName.trim() || (visit && visit.patientId !== patient.id)) {
    return { ok: false, reason: "input", refusal: TOKEN_REFUSAL.bad };
  }

  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.schedule, KEYS.keyDates])]);
  if (!patients || !kv) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
  const done = (extra: Record<string, unknown>): ToolResult => ({
    ok: true,
    recordId: patient.id,
    repeat: extra.already_saved === true,
    data: {
      saved: true,
      patient_id: patient.id,
      patient_url: `/patients/${patient.id}`,
      name: displayName(patient.fullName),
      full_name: displayName(patient.fullName),
      phone: hasPatientPhone(patient.phone) ? patient.phone : "No phone",
      date_of_injury: patient.dateOfLoss ? usDate(patient.dateOfLoss) : "",
      case_status: patient.caseStatus,
      case_number: patient.isCashPatient ? "" : caseNumberOf(patient),
      patient_page_url: `https://www.mynotegoat.com/patients/${patient.id}`,
      first_visit: visit ? visitWords(visit) : null,
      activity_log: "Logged in NoteGoat's Activity Log as G.O.A.T.+: Added Patient.",
      note: NOTHING_SENT,
      ...extra,
    },
  });

  // Confirming the same preview twice never adds a second patient.
  if (patients.some((p) => p.id === patient.id)) return done({ already_saved: true });

  if (!dupOk) {
    const { first, last } = splitPatientName(patient.fullName);
    const dupes = findDuplicateCases(patients.map((p) => ({ id: p.id, fullName: p.full_name, dateOfLoss: p.date_of_loss })), { firstName: first, lastName: last, dateOfLoss: patient.dateOfLoss });
    const dobDupes = patient.dob
      ? patients.filter((p) => norm(splitPatientName(p.full_name).first) === norm(first) && norm(splitPatientName(p.full_name).last) === norm(last) && duplicateDateIso(p.dob) === patient.dob)
      : [];
    if (dupes.length || dobDupes.length) {
      return { ok: false, reason: "duplicate", refusal: "A chart with the same name and date was added since the preview, so nothing was saved. Ask for a new preview." };
    }
  }
  if (visit) {
    const closed = closedDateHit(activeKeyDates(normalizeKeyDates(kv.get(KEYS.keyDates))), visit.date);
    const day = await caller.reader.appointments(caller.workspaceId, { from: visit.date, to: visit.date });
    if (!day.ok) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
    const settings = settingsFor(caller, kv, patient.locationId ?? "");
    const check = visit.startTime ? finishDraft({ patientId: patient.id, patientName: patient.fullName, date: visit.date, time: visit.startTime, type: visit.appointmentType, durationMin: visit.durationMin, notes: [] }, day.data.map(toScheduleRecord), settings) : null;
    if (closed || (check && (check.taken || (check.outsideHours && settings.enforceOfficeHours)))) {
      return { ok: false, reason: "conflict", refusal: "That first visit time is no longer available, so nothing was saved. Ask for a new preview." };
    }
  }

  const written = await caller.writer.insertPatient(patientRowFrom(patient, caller.workspaceId, null));
  if (patient.matrix?.initialExam) noteTitsRule("PT-03");
  if (!written.ok && !written.alreadyThere) return { ok: false, reason: "error", refusal: "NoteGoat couldn't save the patient, so nothing was saved. Please try again." };
  if (!visit) return done({});
  const booked = await caller.writer.insertAppointment(appointmentRowFrom(visit, caller.workspaceId));
  if (!booked.ok && !booked.alreadyThere) {
    return done({ first_visit: null, first_visit_saved: false, warning: "The patient WAS saved, but the first visit could not be booked. Book it with goat_prepare_booking or on the Schedule." });
  }
  return done({ first_visit_saved: true });
}

// ---- Book Appointment ------------------------------------------------------------------

const bookingInput = z.object({
  patient: z.string().min(1).max(120).describe("Patient name (or patient_id)."),
  date: z.string().min(1).max(30).describe('Day: MM/DD/YYYY, YYYY-MM-DD, "today", "tomorrow", or "Friday".'),
  time: z.string().max(20).optional().describe('Time, e.g. "3:00 PM". Leave out for the first open time that day.'),
  appointment_type: z.string().max(80).optional().describe('e.g. "Follow-Up Visit", "Re-Exam". Leave out to repeat the patient\'s last type.'),
});

interface BookingClaims {
  visit: ScheduleAppointmentRecord;
}

async function prepareBooking(caller: McpCaller, a: z.infer<typeof bookingInput>, now: Date): Promise<ToolResult> {
  const today = isoDateInZone(now, caller.timezone);
  const [patients, kv] = await Promise.all([loadPatients(caller), loadKv(caller, [KEYS.schedule, APPOINTMENT_TYPES_KEY, KEYS.keyDates])]);
  if (!patients || !kv) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
  const picked = pickPatient(caller, patients, a.patient);
  if (!("patient" in picked)) return picked;
  const p = picked.patient;

  const day = parseDateInput(a.date, today) ?? resolveRequestedDay(a.date, today)?.iso ?? null;
  if (!day || !realDate(day)) return { ok: false, reason: "input", refusal: "Nothing was saved. I couldn't tell which day that is. Use a date like 12/21/2026 or a day like tomorrow." };
  if (day < today) return { ok: false, reason: "input", refusal: `Nothing was saved. ${mdy(day)} is in the past.` };

  const closed = closedDateHit(activeKeyDates(normalizeKeyDates(kv.get(KEYS.keyDates))), day);
  if (closed) {
    return { ok: true, data: { nothing_saved: true, can_book: false, problem: `The office is closed on ${mdy(day)}${closed.reason ? ` (${closed.reason})` : ""}. Ask for another day.` } };
  }
  const dayRes = await caller.reader.appointments(caller.workspaceId, { from: day, to: day });
  const mineRes = await caller.reader.appointments(caller.workspaceId, { patientIds: [p.id] });
  if (!dayRes.ok || !mineRes.ok) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
  const dayAppts = dayRes.data.map(toScheduleRecord);
  const mine = mineRes.data.map(toScheduleRecord).sort((x, y) => (x.date + x.startTime).localeCompare(y.date + y.startTime));
  const last = mine[mine.length - 1];

  const types = normalizeAppointmentTypes(kv.get(APPOINTMENT_TYPES_KEY));
  const settings = settingsFor(caller, kv, p.location_id ?? "");
  const wanted = cleanString(a.appointment_type);
  const chosen = bookingType(wanted, types.map((t) => t.name), last?.appointmentType);
  const cfg = types.find((t) => t.name === chosen.type);
  const durationMin = cfg?.durationMin || last?.durationMin || Math.max(5, settings.appointmentIntervalMin || 15);
  const notes: string[] = [];
  if (chosen.guessed) notes.push(`Visit type: ${chosen.type} (${last ? "the same as the last visit" : "the office default"}). Say another type to change it.`);

  let time = "";
  if (cleanString(a.time)) {
    const t = parseBookingTime(`at ${a.time}`);
    if (!t) return { ok: false, reason: "input", refusal: 'Nothing was saved. I couldn\'t read that time. Use something like "3:00 PM".' };
    const snapped = snapToOfficeHours(t, settings, day);
    time = snapped.time;
    if (snapped.note) notes.push(snapped.note);
  } else {
    const open = firstOpenTime(dayAppts, settings, day, durationMin, p.id);
    if (!open) return { ok: true, data: { nothing_saved: true, can_book: false, problem: `There is no open time on ${mdy(day)}. Ask for another day.` } };
    time = open;
    notes.push("No time was given, so this is the first open time that day.");
  }

  const draft: BookingDraft = finishDraft({ patientId: p.id, patientName: p.full_name, date: day, time, type: chosen.type, durationMin, notes }, dayAppts, settings);
  const blocked = draft.taken || (draft.outsideHours && settings.enforceOfficeHours);
  if (blocked) {
    return {
      ok: true,
      data: {
        nothing_saved: true,
        can_book: false,
        conflict: draft.taken ? "That time is already taken (or this patient is already booked then)." : "That time is outside office hours.",
        asked_for: `${mdy(day)} at ${to12hLabel(time)}`,
        open_times_nearby: draft.suggestions.map(to12hLabel),
        question: "Nothing was booked. Ask which open time they want, or another day.",
      },
    };
  }

  const warnings: string[] = [];
  if (draft.outsideHours) warnings.push("That time is outside office hours (the office allows it).");
  // Slot overlap warning (even when the slot still has room under the office's per-slot limit).
  const startMin = toMin(time);
  const endMin = startMin + durationMin;
  const overlapping = dayAppts.filter((v) => {
    if (/cancel|no.?show/i.test(v.status) || !v.startTime) return false;
    const s0 = toMin(v.startTime);
    return s0 < endMin && startMin < s0 + (v.durationMin || settings.appointmentIntervalMin || 15);
  });
  if (overlapping.length) {
    warnings.push(`${overlapping.length === 1 ? "1 appointment is" : `${overlapping.length} appointments are`} already booked in that slot (${overlapping.map((v) => `${time12(v.startTime)} ${displayName(v.patientName)}`.trim()).join("; ")}).`);
  }
  const sameDay = mine.filter((v) => v.date === day && !/cancel|no.?show/i.test(v.status));
  if (sameDay.length) warnings.push(`${displayName(p.full_name)} already has a visit that day at ${sameDay.map((v) => time12(v.startTime)).join(", ")}.`);
  if (caller.closedStatuses.some((c) => c.trim().toLowerCase() === (p.case_status || "Active").trim().toLowerCase())) warnings.push(`This case is ${p.case_status} (a closed status).`);

  const defaults = officeDefaultsForDraft({ provider: last?.provider ?? "", location: last?.location ?? "" }, { doctorName: caller.office.doctorName, officeName: caller.office.officeName });
  const visit: ScheduleAppointmentRecord = {
    id: randomUUID(),
    patientId: p.id,
    patientName: p.full_name,
    provider: defaults.provider,
    location: defaults.location,
    appointmentType: draft.type,
    caseLabel: p.is_cash_patient ? "" : scheduleCaseLabel(p.date_of_loss || "", p.full_name),
    room: "",
    date: day,
    startTime: time,
    durationMin,
    status: "Scheduled",
    note: "Booked with G.O.A.T.",
    overrideOfficeHours: false,
  };
  const token = mintConfirmToken(caller.confirmSecret, { k: "booking", u: caller.userId, w: caller.workspaceId, p: { visit } satisfies BookingClaims }, now.getTime());
  return {
    ok: true,
    data: {
      nothing_saved_yet: true,
      preview: { patient: displayName(p.full_name), patient_id: p.id, ...visitWords(visit), status: "Scheduled" },
      notes: draft.notes,
      warnings,
      confirm_token: token,
      expires_in_minutes: PREVIEW_MINUTES,
      next_step: "Show the person this preview in plain words and ask if they want it booked. Only after a clear yes, call goat_confirm_booking with this confirm_token, unchanged. To change anything, call goat_prepare_booking again. Nothing is booked until then.",
      note: NOTHING_SENT,
    },
  };
}

async function confirmBooking(caller: McpCaller, a: { confirm_token: string }, now: Date): Promise<ToolResult> {
  const opened = openConfirmToken<BookingClaims>(caller.confirmSecret, a.confirm_token, { k: "booking", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
  const visit = opened.claims.p?.visit;
  if (!visit?.id || !visit.patientId || !/^\d{4}-\d{2}-\d{2}$/.test(visit.date) || !/^\d{2}:\d{2}$/.test(visit.startTime) || visit.status !== "Scheduled") {
    return { ok: false, reason: "input", refusal: TOKEN_REFUSAL.bad };
  }
  const [patients, kv, day] = await Promise.all([
    loadPatients(caller),
    loadKv(caller, [KEYS.schedule, KEYS.keyDates]),
    caller.reader.appointments(caller.workspaceId, { from: visit.date, to: visit.date }),
  ]);
  if (!patients || !kv || !day.ok) return { ok: false, refusal: CANT_VERIFY, reason: "error" };
  const patient = patients.find((p) => p.id === visit.patientId);
  if (!patient) return { ok: false, reason: "conflict", refusal: "That patient is no longer in NoteGoat, so nothing was booked." };
  const done = (extra: Record<string, unknown>): ToolResult => ({
    ok: true,
    recordId: visit.id,
    repeat: extra.already_booked === true,
    data: {
      booked: true,
      appointment_id: visit.id,
      patient_url: `/patients/${visit.patientId}`,
      patient: displayName(patient.full_name),
      ...visitWords(visit),
      status: "Scheduled",
      activity_log: "Logged in NoteGoat's Activity Log as G.O.A.T.+: Booked Appointment.",
      note: NOTHING_SENT,
      ...extra,
    },
  });
  // Confirming the same preview twice never books twice.
  if (day.data.some((x) => x.id === visit.id)) return done({ already_booked: true });
  if (closedDateHit(activeKeyDates(normalizeKeyDates(kv.get(KEYS.keyDates))), visit.date)) {
    return { ok: false, reason: "conflict", refusal: "The office is now closed that day, so nothing was booked. Ask for a new preview." };
  }
  const settings = settingsFor(caller, kv, patient.location_id ?? "");
  const check = finishDraft({ patientId: visit.patientId, patientName: visit.patientName, date: visit.date, time: visit.startTime, type: visit.appointmentType, durationMin: visit.durationMin, notes: [] }, day.data.map(toScheduleRecord), settings);
  if (check.taken || (check.outsideHours && settings.enforceOfficeHours)) {
    return { ok: false, reason: "conflict", refusal: "That time was taken since the preview, so nothing was booked. Ask for a new preview." };
  }
  const written = await caller.writer.insertAppointment(appointmentRowFrom(visit, caller.workspaceId));
  if (!written.ok && !written.alreadyThere) return { ok: false, reason: "error", refusal: "NoteGoat couldn't save the appointment, so nothing was booked. Please try again." };
  return done({});
}

// ---- The tool list ------------------------------------------------------------------------

const confirmInput = z.object({ confirm_token: z.string().min(20).max(6000).describe("The confirm_token from the preview, unchanged.") });

export const prepareNewPatientTool: ToolDef<typeof newPatientInput> = {
  name: "goat_prepare_new_patient",
  title: "Preview New Patient",
  logTitle: "Previewed New Patient",
  description:
    "Step 1 of Add New Patient. Checks the details the way the New Patient screen does (name, phone, dates, duplicates, an optional first visit's time and open slot) and returns EXACTLY what would be saved, plus a confirm_token. It saves NOTHING. Show the preview to the person and ask. Only after a clear yes call goat_confirm_new_patient.",
  kind: "prepare",
  area: "patients",
  input: newPatientInput,
  gate: patientGate,
  run: (caller, args, now) => prepareNewPatient(caller, args, now),
};

export const confirmNewPatientTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_new_patient",
  title: "Add New Patient",
  logTitle: "Added Patient",
  description:
    "Step 2 of Add New Patient. Saves exactly the previewed patient (and the previewed first visit, if any) using the confirm_token from goat_prepare_new_patient. Only call after the person clearly said yes to that preview. It never edits or deletes an existing patient.",
  kind: "confirm",
  area: "patients",
  input: confirmInput,
  gate: patientGate,
  run: (caller, args, now) => confirmNewPatient(caller, args, now),
};

export const prepareBookingTool: ToolDef<typeof bookingInput> = {
  name: "goat_prepare_booking",
  title: "Preview Appointment",
  logTitle: "Previewed Appointment",
  description:
    "Step 1 of Book Appointment. Finds the patient, checks the day and time against office hours, closed days and the schedule (an overlapping or full slot is refused with open times nearby), and returns EXACTLY what would be booked, plus a confirm_token. It saves NOTHING. Show the preview and ask. Only after a clear yes call goat_confirm_booking.",
  kind: "prepare",
  area: "appointments",
  input: bookingInput,
  gate: bookingGate,
  run: (caller, args, now) => prepareBooking(caller, args, now),
};

export const confirmBookingTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_booking",
  title: "Book Appointment",
  logTitle: "Booked Appointment",
  description:
    "Step 2 of Book Appointment. Books exactly the previewed visit using the confirm_token from goat_prepare_booking. Only call after the person clearly said yes to that preview. It never moves, changes, or cancels an existing appointment, and sends no text or email.",
  kind: "confirm",
  area: "appointments",
  input: confirmInput,
  gate: bookingGate,
  run: (caller, args, now) => confirmBooking(caller, args, now),
};

/**
 * Extra names for the same two pairs: goat_create_patient / goat_book_appointment.
 * Same code, same records, same confirm tokens as the original pair names, so a
 * preview from either name can be confirmed with either matching confirm tool.
 */
function alias<T extends ToolDef>(tool: T, name: string, title: string, description: string, logTitle: string): ToolDef {
  return { ...tool, name, title, description, logTitle } as ToolDef;
}

export const createPatientTool = alias(
  prepareNewPatientTool as unknown as ToolDef,
  "goat_create_patient",
  "Preview New Patient",
  "Step 1 of 2 to add a NEW patient, e.g. from a text Mike pastes in (add this new patient and book them Tuesday at 11). Saves NOTHING. Needs first_name and last_name; phone is OPTIONAL (blank is fine). Optional: date_of_birth, sex, email, attorney, date_of_injury, cash_patient, notes, location, and an optional first visit (first_visit_date / first_visit_time; or book later with goat_book_appointment using the new patient_id). Checks for a matching chart (same name + same date of birth or injury) and warns instead of double-creating. Builds the record exactly the way the New Patient screen's Create Patient does. Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_create_patient with the confirm_token unchanged.",
  "Previewed New Patient",
);
export const confirmCreatePatientTool = alias(
  confirmNewPatientTool as unknown as ToolDef,
  "goat_confirm_create_patient",
  "Save New Patient",
  "Step 2 of 2: saves exactly the new patient shown by goat_create_patient (or goat_prepare_new_patient). Call it ONLY after you read that preview back and the person clearly said yes. Confirming twice saves nothing new. Returns the new patient_id and patient_url.",
  "Added Patient",
);
export const bookAppointmentTool = alias(
  prepareBookingTool as unknown as ToolDef,
  "goat_book_appointment",
  "Preview Appointment",
  "Step 1 of 2 to book ONE appointment for an existing patient (including a patient just added with goat_confirm_create_patient). Saves NOTHING. Give the patient, the day (MM/DD/YYYY, tomorrow, Tuesday), the time (e.g. 11:00 AM) and optionally appointment_type (left out = the patient's last visit type). Uses the office's saved visit types and their default duration, the office default provider/location, and status Scheduled, the same as the Schedule's New Appointment. Checks office hours, closed days and the schedule: an overlapping or full slot is refused with open times nearby. Returns the full preview plus a confirm_token. Only after a clear yes, call goat_confirm_book_appointment with the confirm_token unchanged.",
  "Previewed Appointment",
);
export const confirmBookAppointmentTool = alias(
  confirmBookingTool as unknown as ToolDef,
  "goat_confirm_book_appointment",
  "Book Appointment",
  "Step 2 of 2: books exactly the appointment shown by goat_book_appointment (or goat_prepare_booking). Call it ONLY after you read that preview back and the person clearly said yes. It never moves, changes, or cancels an existing appointment, and sends no text or email. Confirming twice books nothing new. Returns the appointment_id and patient_url.",
  "Booked Appointment",
);

export const WRITE_TOOLS: ToolDef[] = [
  prepareNewPatientTool as unknown as ToolDef,
  confirmNewPatientTool as unknown as ToolDef,
  prepareBookingTool as unknown as ToolDef,
  confirmBookingTool as unknown as ToolDef,
  createPatientTool,
  confirmCreatePatientTool,
  bookAppointmentTool,
  confirmBookAppointmentTool,
];

/** Used by tests. */
export const __internals = { realDate };
