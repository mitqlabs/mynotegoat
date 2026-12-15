/**
 * G.O.A.T.+ MRI Referral: the first G.O.A.T.+ save that changes an existing
 * case, in two steps.
 *
 *   goat_prepare_mri_referral  → finds the case, matches the imaging center in
 *                                Contacts, and returns EXACTLY what would be
 *                                saved plus a confirm token. Saves NOTHING.
 *   goat_confirm_mri_referral  → after the person says yes: adds the MRI / CT
 *                                entry to the case's MRI / CT section (same
 *                                entry, same Case Flow dates as Add on the case
 *                                page), prints the office's Imaging Request PDF
 *                                (same template, same print page as Generate
 *                                PDF), saves it into the patient's file, writes
 *                                the MRI Sent Auto-Note when the office has that
 *                                rule on, and returns a short-lived download link
 *                                plus the attorney's and imaging center's email.
 *
 * NoteGoat sends NOTHING: no email, fax or text. Emailing the PDF is up to the
 * person's own email app (e.g. the G.O.A.T. + bot drafting it in Outlook).
 *
 * Off unless MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + MCP_CONFIRM_SECRET are set,
 * the office owner turned on "G.O.A.T.+ Can Save Changes", and the person's
 * role can edit cases (Patient List: Edit). Shared logic, not copies:
 * src/lib/imaging-referral.ts, src/lib/document-context.ts,
 * src/lib/printable-document.ts, src/lib/file-records.ts, src/lib/auto-notes.ts.
 */
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { z } from "zod";
import { AUTO_NOTE_AUTHOR, AUTO_NOTES_KEY, buildAutoNote, isAutoNoteOn, normalizeAutoNoteSettings } from "@/lib/auto-notes";
import { CASE_NOTE_ENTRIES_KEY, makeEntry, normalizeEntries } from "@/lib/case-note-entries";
import { buildCommonDocumentContext } from "@/lib/document-context";
import {
  DOCUMENT_TEMPLATES_KEY,
  collectDocumentTemplatePromptIds,
  humanizeTemplatePromptId,
  normalizeDocumentTemplateLibrary,
  renderDocumentTemplate,
  type DocumentTemplate,
  type DocumentTemplateLibrary,
} from "@/lib/document-templates";
import type { FileFolder, FileManagerState, FileRecord } from "@/lib/file-manager";
import { addFileRecord, createFileId, patientFolderIdFor, uploadStoragePath } from "@/lib/file-records";
import { caseNumberOf } from "@/lib/follow-up-queue";
import {
  emptyImagingFormState,
  findingsTokensFor,
  formatImagingRegionsSummary,
  imagingMatrixFields,
  imagingRequestTokens,
  mriRegionLabels,
  supportsRegionLaterality,
  type ImagingLaterality,
  type ImagingReferral,
} from "@/lib/imaging-referral";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { buildDocumentTitle, buildPrintableDocumentHtml } from "@/lib/printable-document";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import { KEYS, normalizeContacts, type ContactLite } from "@/lib/mcp/records";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { OFFICE_SETTINGS_KEY, type McpCaller } from "@/lib/mcp/session";
import { patientSummary, pickPatient } from "@/lib/mcp/tools/read-tools";
import { attorneyWords, displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

/** The download link lasts this long. */
export const REFERRAL_LINK_SECONDS = 15 * 60;
const SAVE_TRIES = 3;
const NOTHING_SENT = "NoteGoat did not email, fax or text anything. Nothing goes to the attorney or the imaging center unless the person sends it themselves.";

// ---- Who may use it -------------------------------------------------------------

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

export function referralGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return {
      reason: "off",
      message: "The office owner hasn't turned on G.O.A.T.+ Can Save Changes (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved.",
    };
  }
  if (caller.access.access("patients") !== "edit") {
    return {
      reason: "role",
      message: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't edit cases in NoteGoat, so G.O.A.T.+ can't add an MRI referral either. Nothing was saved.`,
    };
  }
  // The PDF goes into the patient's file, so this also needs what the chart's Patient Files panel needs.
  if (caller.access.access("myFiles") !== "edit" || caller.access.sectionHidden("patientFiles")) {
    return {
      reason: "role",
      message: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't add files to a patient's file in NoteGoat, so G.O.A.T.+ can't save the referral PDF either. Nothing was saved.`,
    };
  }
  return null;
}

// ---- Body parts -----------------------------------------------------------------

const SIDE_WORDS: Record<string, ImagingLaterality> = {
  l: "L",
  lt: "L",
  left: "L",
  r: "R",
  rt: "R",
  right: "R",
  b: "BL",
  bl: "BL",
  both: "BL",
  bilateral: "BL",
  bilat: "BL",
};
const SIDE_WORD_LABEL: Record<ImagingLaterality, string> = { L: "Left", R: "Right", BL: "Both" };

const REGION_ALIASES: Record<string, string> = {
  "c spine": "Cervical",
  "cervical spine": "Cervical",
  neck: "Cervical",
  "t spine": "Thoracic",
  "thoracic spine": "Thoracic",
  "mid back": "Thoracic",
  "middle back": "Thoracic",
  "upper back": "Thoracic",
  "l spine": "Lumbar",
  "lumbar spine": "Lumbar",
  "low back": "Lumbar",
  "lower back": "Lumbar",
  "lumbosacral": "Lumbar",
  head: "Brain",
  sacral: "Sacrum",
  shoulders: "Shoulder",
  knees: "Knee",
  hips: "Hip",
  wrists: "Wrist",
  ankles: "Ankle",
  elbows: "Elbow",
  hands: "Hand",
  feet: "Foot",
};

const words = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface RegionPick {
  regions: string[];
  lateralityByRegion: Record<string, ImagingLaterality>;
  problems: string[];
  /** Regions that take a side but none was given (allowed, same as the case page). */
  noSide: string[];
}

/** "left shoulder" / { region: "Shoulder", side: "Left" } → the case page's region chips. */
export function pickRegions(input: { region: string; side?: string }[], modality: "MRI" | "CT"): RegionPick {
  const labels = mriRegionLabels();
  const out: RegionPick = { regions: [], lateralityByRegion: {}, problems: [], noSide: [] };
  for (const item of input) {
    let text = words(item.region);
    let side: ImagingLaterality | undefined = item.side ? SIDE_WORDS[words(item.side)] : undefined;
    if (item.side && !side) {
      out.problems.push(`"${item.side}" isn't a side. Use Left, Right or Both.`);
      continue;
    }
    const first = text.split(" ")[0];
    if (text.includes(" ") && SIDE_WORDS[first]) {
      const fromText = SIDE_WORDS[first];
      if (side && side !== fromText) {
        out.problems.push(`"${item.region}" and side "${item.side}" don't agree.`);
        continue;
      }
      side = fromText;
      text = text.slice(first.length).trim();
    }
    const label = labels.find((l) => words(l) === text) ?? REGION_ALIASES[text];
    if (!label || !labels.includes(label)) {
      out.problems.push(`"${item.region}" isn't one of the ${modality} body parts in NoteGoat (${labels.join(", ")}).`);
      continue;
    }
    if (side && !supportsRegionLaterality(label)) {
      out.problems.push(`${label} doesn't take a side in NoteGoat. Leave the side out.`);
      continue;
    }
    if (out.regions.includes(label)) {
      const had = out.lateralityByRegion[label];
      if (had !== side) out.problems.push(`${label} was asked for twice with different sides. One entry holds one side per body part, so use Both.`);
      continue;
    }
    out.regions.push(label);
    if (side) out.lateralityByRegion[label] = side;
    else if (supportsRegionLaterality(label)) out.noSide.push(label);
  }
  if (!out.regions.length && !out.problems.length) out.problems.push("Say which body parts to image.");
  return out;
}

// ---- Imaging center -------------------------------------------------------------

export type FacilityMatch =
  | { ok: true; contact: ContactLite }
  | { ok: false; question: string; candidates: { name: string; category: string; address: string }[] };

const isCenter = (c: ContactLite) => words(c.category) === "imaging center";

/**
 * The imaging center must already be in Contacts. An exact name (ignoring
 * case and punctuation) under Imaging Center is used; anything else comes
 * back as a question with the closest Contacts, never a guess and never a
 * new contact.
 */
export function matchFacility(contacts: ContactLite[], name: string): FacilityMatch {
  const want = words(name);
  const centers = contacts.filter(isCenter);
  const exact = centers.find((c) => words(c.name) === want);
  if (exact) return { ok: true, contact: exact };
  const toCandidate = (c: ContactLite) => ({ name: c.name, category: c.category || "No Category", address: c.address });
  const elsewhere = contacts.filter((c) => !isCenter(c) && words(c.name) === want);
  if (elsewhere.length) {
    return {
      ok: false,
      question: `"${elsewhere[0].name}" is in Contacts, but filed under ${elsewhere[0].category || "no category"}, not Imaging Center. Ask whether to use it anyway (then fix its category in Contacts) or which imaging center they meant. Nothing was saved.`,
      candidates: elsewhere.slice(0, 5).map(toCandidate),
    };
  }
  const wantWords = want.split(" ").filter((w) => w.length > 1 && !["imaging", "center", "centre", "the", "of", "mri"].includes(w));
  const close = centers.filter((c) => {
    const have = words(c.name).split(" ");
    return wantWords.length > 0 && wantWords.every((w) => have.some((h) => h.startsWith(w) || w.startsWith(h)));
  });
  return {
    ok: false,
    question: close.length
      ? `No imaging center in Contacts is named exactly "${name}". Ask which one of these they mean, then preview again with that exact name. Nothing was saved.`
      : `"${name}" isn't an imaging center in this office's Contacts. Ask them to add it in Contacts (category Imaging Center) or pick one that's there. G.O.A.T.+ won't guess or add a contact. Nothing was saved.`,
    candidates: (close.length ? close : centers).slice(0, 8).map(toCandidate),
  };
}

// ---- Case -----------------------------------------------------------------------

/** One case from a name: open cases first; a closed one only when it's the only match. */
function pickCase(caller: McpCaller, patients: PatientRowLite[], query: string): ToolResult | { patient: PatientRowLite } {
  const closed = new Set(caller.closedStatuses.map((s) => s.trim().toLowerCase()));
  const open = patients.filter((p) => !closed.has((p.case_status || "").trim().toLowerCase()));
  const first = pickPatient(caller, open, query);
  if ("patient" in first || first.ok) return first;
  return pickPatient(caller, patients, query);
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

function nameParts(fullName: string) {
  const [lastName = "", firstName = ""] = fullName.split(",").map((v) => v.trim());
  return { firstName, lastName };
}

function sameEntry(a: Record<string, unknown>, entry: ImagingReferral): boolean {
  const regions = asList(a.regions).map(str).sort().join("|");
  return (
    words(str(a.center)) === words(entry.center) &&
    str(a.sentDate) === entry.sentDate &&
    regions === [...entry.regions].sort().join("|") &&
    Boolean(a.isCt) === Boolean(entry.isCt) &&
    a.isPrior !== true
  );
}

// ---- The referral document ------------------------------------------------------

export function imagingRequestTemplateOf(library: DocumentTemplateLibrary): DocumentTemplate | null {
  const list = library.templates.filter((t) => t.scope === "imagingRequest");
  return list.find((t) => t.active) ?? list[0] ?? null;
}

interface DocInputs {
  caller: McpCaller;
  now: Date;
  person: PatientRowLite;
  caseRow: Record<string, unknown>;
  entry: ImagingReferral;
  contacts: ContactLite[];
  library: DocumentTemplateLibrary;
  officeRaw: unknown;
  answers: Record<string, string>;
}

/** The same title, values and printable HTML the case page's Generate PDF builds for this entry. */
export function buildReferralDocument(d: DocInputs): { title: string; fileName: string; html: string; templateName: string } | null {
  const template = imagingRequestTemplateOf(d.library);
  if (!template) return null;
  const office = normalizeOfficeSettings(d.officeRaw);
  const { firstName, lastName } = nameParts(d.person.full_name || "");
  const matrix = asObj(d.caseRow.matrix) as Record<string, string>;
  const dateOfLoss = str(d.caseRow.date_of_loss) || d.person.date_of_loss || "";
  const caseNumber = caseNumberOf({ dateOfLoss, fullName: d.person.full_name || "", matrix });
  const attorney = str(d.caseRow.attorney) || d.person.attorney || "";
  const att = attorneyWords(attorney);
  const attorneyContact = att.hasAttorney ? d.contacts.find((c) => words(c.category) === "attorney" && words(c.name) === words(attorney)) ?? null : null;
  const center = d.contacts.find((c) => isCenter(c) && words(c.name) === words(d.entry.center)) ?? null;
  const toUs = (v: string) => (v ? usDate(parseDateInput(v, "") ?? v) : "");
  const mriReferrals = [...(asList(d.caseRow.mri_referrals) as ImagingReferral[]).filter((r) => r && r.id !== d.entry.id), d.entry];
  const findings = findingsTokensFor({
    xrayReferrals: asList(d.caseRow.xray_referrals) as ImagingReferral[],
    mriReferrals,
    specialistReferrals: asList(d.caseRow.specialist_referrals) as { specialist: string; recommendations?: string }[],
    legacyXrayFindings: matrix.xrayFindings ?? "",
    legacyMriFindings: matrix.mriCtFindings ?? "",
    legacySpecialistRecommendations: matrix.specialistRecommendations ?? "",
  });
  const context: Record<string, string> = {
    ...buildCommonDocumentContext({
      todayUs: usDate(isoDateInZone(d.now, d.caller.timezone)),
      office,
      firstName,
      lastName,
      sex: d.person.sex ?? "",
      maritalStatus: str(d.caseRow.marital_status),
      dobUs: toUs(d.person.dob || ""),
      dateOfInjuryUs: toUs(dateOfLoss),
      primaryDoiIso: parseDateInput(dateOfLoss, "") ?? dateOfLoss,
      additionalDoisRaw: matrix.additionalDois ?? "",
      phone: d.person.phone || "",
      email: d.person.email ?? "",
      caseNumber,
      attorney,
      attorneyContact: attorneyContact ? { phone: attorneyContact.phone, fax: attorneyContact.fax, email: attorneyContact.email, address: attorneyContact.address } : null,
      findings,
    }),
    ...imagingRequestTokens(d.entry, "mri", center ? { phone: center.phone, fax: center.fax, email: center.email, address: center.address } : null, toUs),
  };
  const header = d.library.header;
  const renderedHeader = header.active ? renderDocumentTemplate(header.body, context, undefined, d.answers) : "";
  const renderedBody = renderDocumentTemplate(template.body, context, undefined, d.answers);
  const title = buildDocumentTitle(caseNumber, lastName, firstName, `${template.name} - ${d.entry.modalityLabel}`);
  const html = buildPrintableDocumentHtml({
    title,
    headerHtml: renderedHeader,
    bodyHtml: renderedBody,
    headerFontFamily: header.fontFamily,
    fontFamily: template.fontFamily,
    includeLogo: header.active ? header.showOfficeLogo : template.showOfficeLogo,
    logoDataUrl: office.logoDataUrl,
  });
  return { title, fileName: `${title.replace(/[\\/:*?"<>|]+/g, "-").trim()}.pdf`, html, templateName: template.name };
}

// ---- Prepare ----------------------------------------------------------------------

const prepareInput = z.object({
  ...patientLookupShape,
  patient: z.string().min(1).max(120).optional().describe("The patient's name as said (or a patient id from an earlier answer). Open cases are matched first. You may also send it as query, patient_id, or id."),
  regions: z
    .array(
      z.object({
        region: z.string().min(1).max(40).describe('Body part, e.g. "Cervical", "Lumbar", "Shoulder". "Left Shoulder" also works.'),
        side: z.string().max(12).optional().describe("Left, Right or Both. Only for shoulder, elbow, wrist, hand, hip, knee, ankle, foot."),
      }),
    )
    .min(1)
    .max(12)
    .describe('One item per body part. "3 MRIs cervical, lumbar and left shoulder" = [{region:"Cervical"},{region:"Lumbar"},{region:"Shoulder",side:"Left"}]. They become ONE MRI entry with those body parts, the same as checking those chips on the case page.'),
  facility: z.string().min(1).max(120).describe("The imaging center's name, as said. It must already be an Imaging Center in Contacts."),
  sent_date: z.string().min(1).max(20).describe('The referral date ("as of"), saved as the entry\'s Sent Date: MM/DD/YYYY, YYYY-MM-DD, "today" or "tomorrow".'),
  study: z.enum(["MRI", "CT"]).optional().describe("MRI (default) or CT."),
  template_answers: z
    .record(z.string(), z.string().max(500))
    .optional()
    .describe("Only when a preview asked for them: answers to the referral template's questions, by id."),
  allow_duplicate: z.boolean().optional().describe("Only after the person was told the case already has this same referral and said to add it again."),
});

export interface MriReferralClaims {
  /** Case (patient row) id. */
  pid: string;
  entry: ImagingReferral;
  answers: Record<string, string>;
  fileId: string;
}

async function loadReferralKv(caller: McpCaller) {
  return loadKv(caller, [KEYS.contacts, DOCUMENT_TEMPLATES_KEY, OFFICE_SETTINGS_KEY, AUTO_NOTES_KEY]);
}

function autoNotePreview(caller: McpCaller, kv: Map<string, unknown>, person: PatientRowLite, entry: ImagingReferral, now: Date, officeName: string): string {
  const settings = normalizeAutoNoteSettings(kv.get(AUTO_NOTES_KEY));
  if (!isAutoNoteOn(settings, "mriSent")) return "";
  const note = buildAutoNote(
    settings,
    {
      event: "mriSent",
      patient: { id: person.id, fullName: person.full_name, dob: person.dob, dateOfLoss: person.date_of_loss, attorney: person.attorney },
      date: entry.sentDate,
      details: entry.center,
      ref: entry.id,
      officeName,
      today: isoDateInZone(now, caller.timezone),
    },
    [],
  );
  return note?.text ?? "";
}

async function prepareReferral(caller: McpCaller, a: z.infer<typeof prepareInput>, now: Date): Promise<ToolResult> {
  const [patients, kv] = await Promise.all([loadPatients(caller), loadReferralKv(caller)]);
  if (!patients || !kv) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again." };

  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked;
  const person = picked.patient;

  const study = a.study ?? "MRI";
  const regions = pickRegions(a.regions, study);
  const today = isoDateInZone(now, caller.timezone);
  const sentIso = parseDateInput(a.sent_date, today);
  const problems = [...regions.problems];
  if (!sentIso || usDate(sentIso).length !== 10 || Number.isNaN(new Date(`${sentIso}T12:00:00Z`).getTime()) || new Date(`${sentIso}T12:00:00Z`).toISOString().slice(0, 10) !== sentIso) {
    problems.push("The referral date must be a real date like 12/21/2026.");
  }
  if (problems.length) return { ok: false, reason: "input", refusal: `Nothing was saved. ${problems.join(" ")}` };

  const contacts = normalizeContacts(kv.get(KEYS.contacts));
  const facility = matchFacility(contacts, a.facility);
  if (!facility.ok) {
    return { ok: true, data: { needs_confirmation: true, about: "imaging_center", question: facility.question, imaging_centers_in_contacts: facility.candidates, nothing_saved: true } };
  }

  const caseRes = await caller.cases.caseForUpdate(caller.workspaceId, person.id);
  if (!caseRes.ok || !caseRes.data) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't open that case just now. Nothing was saved. Please try again." };
  const caseRow = caseRes.data.row;

  const entry: ImagingReferral = {
    ...emptyImagingFormState("mri"),
    id: `mri-${now.getTime()}`,
    modalityLabel: study,
    isCt: study === "CT",
    sentDate: usDate(sentIso!),
    center: facility.contact.name,
    regions: regions.regions,
    lateralityByRegion: regions.lateralityByRegion,
  };

  const library = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const template = imagingRequestTemplateOf(library);
  if (!template) {
    return { ok: false, reason: "other", refusal: "This office has no Imaging Request template (Settings → Templates), so G.O.A.T.+ can't make the referral PDF. Nothing was saved." };
  }
  const promptIds = collectDocumentTemplatePromptIds(template.body, library.header.active ? library.header.body : "");
  const answers = Object.fromEntries(Object.entries(a.template_answers ?? {}).filter(([k]) => promptIds.includes(k)).map(([k, v]) => [k, v.trim()]));
  const missing = promptIds.filter((id) => !(id in answers));
  if (missing.length) {
    return {
      ok: true,
      data: {
        needs_answers: true,
        question: `The office's ${template.name} template asks for ${missing.length === 1 ? "one thing" : `${missing.length} things`} before the PDF can be made. Ask the person, then preview again with template_answers. Nothing was saved.`,
        questions: missing.map((id) => ({ id, label: humanizeTemplatePromptId(id) })),
        nothing_saved: true,
      },
    };
  }

  const existing = asList(caseRow.mri_referrals).map(asObj);
  const duplicate = existing.some((x) => sameEntry(x, entry));
  if (duplicate && a.allow_duplicate !== true) {
    return {
      ok: true,
      data: {
        possible_duplicate: true,
        question: `${displayName(person.full_name)}'s case already has this same ${study} referral (${formatImagingRegionsSummary(entry, "mri")} at ${entry.center}, sent ${entry.sentDate}). Ask whether to add it again; only then preview again with allow_duplicate true. Nothing was saved.`,
        nothing_saved: true,
      },
    };
  }

  const doc = buildReferralDocument({ caller, now, person, caseRow, entry, contacts, library, officeRaw: kv.get(OFFICE_SETTINGS_KEY), answers });
  if (!doc) return { ok: false, reason: "other", refusal: "G.O.A.T.+ couldn't build the referral PDF. Nothing was saved." };
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const autoNote = autoNotePreview(caller, kv, person, entry, now, office.officeName);
  const attorney = str(caseRow.attorney) || person.attorney || "";
  const att = attorneyWords(attorney);
  const attorneyContact = att.hasAttorney ? contacts.find((c) => words(c.category) === "attorney" && words(c.name) === words(attorney)) ?? null : null;

  const claims: MriReferralClaims = { pid: person.id, entry, answers, fileId: createFileId() };
  const token = mintConfirmToken(caller.confirmSecret, { k: "mri_referral", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());
  const warnings: string[] = [];
  if (regions.noSide.length) warnings.push(`No side was given for ${regions.noSide.join(" and ")}. The entry will show it without Left, Right or Both. Ask if that's right.`);
  if (duplicate) warnings.push("The case already has this same referral; the person said to add it again.");
  if (!facility.contact.email) warnings.push(`${facility.contact.name} has no email in Contacts.`);
  if (att.hasAttorney && !attorneyContact?.email) warnings.push(`The attorney (${att.attorney}) has no email in Contacts.`);
  const status = person.case_status || "Active";
  if (caller.closedStatuses.some((s) => s.toLowerCase() === status.toLowerCase())) warnings.push(`This case's status is ${status}, which counts as closed.`);

  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        study,
        body_parts: formatImagingRegionsSummary(entry, "mri"),
        body_parts_spoken: entry.regions.map((r) => (entry.lateralityByRegion[r] ? `${SIDE_WORD_LABEL[entry.lateralityByRegion[r]]} ${r}` : r)),
        imaging_center: { name: facility.contact.name, phone: facility.contact.phone, fax: facility.contact.fax, email: facility.contact.email, address: facility.contact.address },
        sent_date: entry.sentDate,
        attorney: att.hasAttorney ? { name: att.attorney, email: attorneyContact?.email ?? "" } : { name: "Self (no attorney)", email: "" },
        referral_pdf: { template: doc.templateName, file_name: doc.fileName, saved_to: "Patient File" },
        auto_note: autoNote || null,
      },
      will_save: [
        `One ${study} entry in the case's MRI / CT section: ${formatImagingRegionsSummary(entry, "mri")}, ${entry.center}, Sent ${entry.sentDate}.`,
        `The ${doc.templateName} PDF, saved into the patient's file as "${doc.fileName}".`,
        ...(autoNote ? [`An Auto-Note in the case's Notes: "${autoNote}"`] : []),
      ],
      nothing_saved_yet: true,
      nothing_sent: NOTHING_SENT,
      warnings,
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_mri_referral with this confirm_token unchanged.",
    },
  };
}

// ---- Confirm ----------------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(20000).describe("The confirm_token from goat_prepare_mri_referral, unchanged."),
});

function filesState(value: unknown): { raw: Record<string, unknown>; state: FileManagerState } {
  const raw = asObj(value);
  return {
    raw,
    state: {
      folders: asList(raw.folders).filter((f): f is FileFolder => Boolean(f) && typeof (f as FileFolder).id === "string"),
      files: asList(raw.files).filter((f): f is FileRecord => Boolean(f) && typeof (f as FileRecord).id === "string"),
    },
  };
}

async function confirmReferral(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const check = openConfirmToken<MriReferralClaims>(caller.confirmSecret, a.confirm_token, { k: "mri_referral", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, entry, answers, fileId } = check.claims.p;
  const ws = caller.workspaceId;

  const [patients, kv, firstCase] = await Promise.all([loadPatients(caller), loadReferralKv(caller), caller.cases.caseForUpdate(ws, pid)]);
  const person = patients?.find((p) => p.id === pid);
  if (!patients || !kv || !firstCase.ok) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again." };
  if (!person || !firstCase.data) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const contacts = normalizeContacts(kv.get(KEYS.contacts));
  const center = contacts.find((c) => isCenter(c) && words(c.name) === words(entry.center)) ?? null;
  const attorney = str(firstCase.data.row.attorney) || person.attorney || "";
  const att = attorneyWords(attorney);
  const attorneyContact = att.hasAttorney ? contacts.find((c) => words(c.category) === "attorney" && words(c.name) === words(attorney)) ?? null : null;
  const emails = {
    attorney: att.hasAttorney ? { name: att.attorney, email: attorneyContact?.email ?? "" } : null,
    imaging_center: { name: entry.center, email: center?.email ?? "", fax: center?.fax ?? "" },
  };

  const filesSnap = await caller.cases.kvSnapshot(ws, KEYS.files);
  if (!filesSnap.ok) return { ok: false, reason: "error", refusal: "G.O.A.T. couldn't read the patient's files just now. Nothing was saved. Please try again." };

  // Confirmed twice: the entry is already on the case. Nothing new is written.
  const already = asList(firstCase.data.row.mri_referrals).some((r) => asObj(r).id === entry.id);
  if (already) {
    const saved = filesState(filesSnap.data.value).state.files.find((f) => f.id === fileId && !f.deleted);
    const link = saved ? await caller.cases.signedUrl(saved.storagePath, REFERRAL_LINK_SECONDS) : null;
    return {
      ok: true,
      repeat: true,
      recordId: entry.id,
      about: { id: person.id, name: person.full_name },
      data: {
        saved: true,
        already_saved: true,
        message: "This referral was already saved from this preview. Nothing new was added.",
        referral_pdf: saved ? { file_name: saved.name, download_url: link ?? "", link_expires_in_minutes: link ? REFERRAL_LINK_SECONDS / 60 : 0 } : null,
        emails,
        nothing_sent: NOTHING_SENT,
      },
    };
  }

  // 1. The PDF (nothing saved yet if this fails).
  const library = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const doc = buildReferralDocument({ caller, now, person, caseRow: firstCase.data.row, entry, contacts, library, officeRaw: kv.get(OFFICE_SETTINGS_KEY), answers });
  if (!doc) return { ok: false, reason: "other", refusal: "This office has no Imaging Request template anymore, so nothing was saved." };
  let bytes: Uint8Array;
  try {
    bytes = await caller.renderPdf(doc.html);
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't make the referral PDF just now. Nothing was saved. Please try again." };
  }

  // 2. Upload it as a NEW file in the patient's folder (never overwrites).
  const folderId = patientFolderIdFor(filesState(filesSnap.data.value).state.folders, pid);
  const storagePath = uploadStoragePath(caller.userId, folderId, doc.fileName, now.getTime());
  const up = await caller.cases.uploadPdf(storagePath, bytes);
  if (!up.ok) return { ok: false, reason: "error", refusal: "G.O.A.T.+ couldn't save the referral PDF just now. Nothing was saved. Please try again." };

  // 3. The MRI / CT entry + Case Flow dates, only onto the case as it is right now.
  const sentIso = parseDateInput(entry.sentDate, "") ?? "";
  let caseRow = firstCase.data;
  let caseSaved = false;
  for (let i = 0; i < SAVE_TRIES && !caseSaved; i += 1) {
    if (i > 0) {
      const again = await caller.cases.caseForUpdate(ws, pid);
      if (!again.ok || !again.data) break;
      caseRow = again.data;
      if (asList(caseRow.row.mri_referrals).some((r) => asObj(r).id === entry.id)) {
        caseSaved = true;
        break;
      }
    }
    const nextReferrals = [...asList(caseRow.row.mri_referrals), entry];
    const matrix = { ...(asObj(caseRow.row.matrix) as Record<string, string>), ...imagingMatrixFields("mri", { sent: sentIso, scheduled: "", done: "", received: "", reviewed: "" }) };
    const res = await caller.cases.updateCaseImaging(ws, pid, caseRow.updatedAt, { mri_referrals: nextReferrals, matrix, last_update: isoDateInZone(now, caller.timezone) });
    if (res.ok) caseSaved = true;
    else if (!res.conflict) break;
  }
  if (!caseSaved) {
    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone was changing this case at the same moment, so G.O.A.T.+ didn't add the MRI entry (the case is unchanged). Please ask for a new preview and try again.",
    };
  }

  // 4. List the PDF in the patient's file (same record the upload button adds).
  let fileListed = false;
  let snap = filesSnap.data;
  for (let i = 0; i < SAVE_TRIES && !fileListed; i += 1) {
    if (i > 0) {
      const again = await caller.cases.kvSnapshot(ws, KEYS.files);
      if (!again.ok) break;
      snap = again.data;
    }
    const { raw, state } = filesState(snap.value);
    if (state.files.some((f) => f.id === fileId)) {
      fileListed = true;
      break;
    }
    const added = addFileRecord(state, { folderId, name: doc.fileName, storagePath, mimeType: "application/pdf", sizeBytes: bytes.byteLength }, fileId, now.toISOString());
    const record = added.files[added.files.length - 1];
    const next = { ...raw, folders: asList(raw.folders), files: [...asList(raw.files), record] };
    const res = await caller.cases.kvReplace(ws, KEYS.files, next, snap.updatedAt);
    if (res.ok) fileListed = true;
    else if (!res.conflict) break;
  }

  // 5. The office's MRI Sent Auto-Note, the same note the case page writes.
  let autoNoteAdded = "";
  const settings = normalizeAutoNoteSettings(kv.get(AUTO_NOTES_KEY));
  if (isAutoNoteOn(settings, "mriSent")) {
    const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
    for (let i = 0; i < SAVE_TRIES; i += 1) {
      const notesSnap = await caller.cases.kvSnapshot(ws, CASE_NOTE_ENTRIES_KEY);
      if (!notesSnap.ok) break;
      const rawList = asList(notesSnap.data.value);
      const note = buildAutoNote(
        settings,
        {
          event: "mriSent",
          patient: { id: person.id, fullName: person.full_name, dob: person.dob, dateOfLoss: person.date_of_loss, attorney },
          date: entry.sentDate,
          details: entry.center,
          ref: entry.id,
          officeName: office.officeName,
          today: isoDateInZone(now, caller.timezone),
        },
        normalizeEntries(rawList),
      );
      if (!note) break;
      const made = makeEntry({ patientId: person.id, text: note.text, author: AUTO_NOTE_AUTHOR, authorUserId: caller.userId, now });
      if (!made) break;
      const res = await caller.cases.kvReplace(ws, CASE_NOTE_ENTRIES_KEY, [...rawList, { ...made, date: note.date, autoKey: note.autoKey }], notesSnap.data.updatedAt);
      if (res.ok) {
        autoNoteAdded = note.text;
        break;
      }
      if (!res.conflict) break;
    }
  }

  const link = await caller.cases.signedUrl(storagePath, REFERRAL_LINK_SECONDS);
  const warnings: string[] = [];
  if (!fileListed) warnings.push("The PDF was saved but couldn't be listed in the patient's file yet. Tell the person to check Patient Files; the download link below still works.");
  if (!link) warnings.push("The download link couldn't be made; the PDF is in the patient's file in NoteGoat.");

  return {
    ok: true,
    recordId: entry.id,
    about: { id: person.id, name: person.full_name },
    data: {
      saved: true,
      summary: `Added ${entry.modalityLabel} referral for ${displayName(person.full_name)}: ${formatImagingRegionsSummary(entry, "mri")} at ${entry.center}, Sent ${entry.sentDate}. The referral PDF is in the patient's file.`,
      mri_entry: { study: entry.modalityLabel, body_parts: formatImagingRegionsSummary(entry, "mri"), imaging_center: entry.center, sent_date: entry.sentDate },
      referral_pdf: {
        file_name: doc.fileName,
        saved_to: "Patient File",
        listed_in_patient_file: fileListed,
        download_url: link ?? "",
        link_expires_in_minutes: link ? REFERRAL_LINK_SECONDS / 60 : 0,
      },
      emails,
      auto_note_added: autoNoteAdded || null,
      warnings,
      nothing_sent: NOTHING_SENT,
    },
  };
}

// ---- Tool definitions ------------------------------------------------------------

export const prepareMriReferralTool: ToolDef<typeof prepareInput> = {
  name: "goat_prepare_mri_referral",
  title: "Preview MRI Referral",
  description:
    "Step 1 of 2 for an MRI or CT referral, e.g. \"refer Andre for MRIs of the cervical, lumbar and left shoulder to Insight Imaging as of 12/21/2026\". " +
    "Saves NOTHING. Finds the patient's case, matches the imaging center in Contacts, and returns exactly what would be saved: one MRI / CT entry on the case (all the body parts in one entry, like the case page), the Imaging Request PDF saved into the patient's file, and the office's Auto-Note if it has one. " +
    "If it returns needs_choice, needs_confirmation, needs_answers or possible_duplicate, ask the person and preview again; never guess. " +
    "Otherwise read the preview back in plain words and ask if it's right. Only after a clear yes, call goat_confirm_mri_referral with the confirm_token unchanged.",
  kind: "prepare",
  area: "patients",
  input: prepareInput,
  logTitle: "Previewed MRI Referral",
  gate: referralGate,
  run: prepareReferral,
};

export const confirmMriReferralTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_mri_referral",
  title: "Save MRI Referral",
  description:
    "Step 2 of 2: saves exactly the MRI referral shown by goat_prepare_mri_referral. Call it ONLY after you read that preview back and the person clearly said yes. " +
    "Adds the MRI / CT entry to the case, saves the referral PDF into the patient's file, and returns a download link (good for 15 minutes) plus the attorney's and the imaging center's email from Contacts so the person's own email app can send it. NoteGoat itself never emails, faxes or texts anything.",
  kind: "confirm",
  area: "patients",
  input: confirmInput,
  logTitle: "Added MRI Referral",
  gate: referralGate,
  run: confirmReferral,
};

export const REFERRAL_TOOLS: ToolDef[] = [prepareMriReferralTool as unknown as ToolDef, confirmMriReferralTool as unknown as ToolDef];
