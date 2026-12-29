/**
 * G.O.A.T. Connector MCP server: instructions, persona, and the tool registry.
 *
 * Read tools are always registered. The "prepare" / "confirm" tools (Phase 2:
 * Add New Patient, Book Appointment) are registered ONLY when the separate
 * writes switch is on, and each person only sees the ones their NoteGoat role
 * can use in the app (the server also refuses them if called anyway).
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { McpCaller } from "@/lib/mcp/session";
import { READ_TOOLS } from "@/lib/mcp/tools/read-tools";
import { patientSnapshotTool } from "@/lib/mcp/tools/snapshot-tool";
import { CASE_TOOLS } from "@/lib/mcp/tools/case-tools";
import { OFFICE_TOOLS } from "@/lib/mcp/tools/office-tools";
import { caseFlowTool, mriDueTool } from "@/lib/mcp/tools/case-flow-tool";
import { morningDebriefTool } from "@/lib/mcp/tools/morning-debrief-tool";
import { WRITE_TOOLS, createPatientTool, confirmCreatePatientTool } from "@/lib/mcp/tools/write-tools";

/** Add Patient / + Case, also offered with the G.O.A.T.+ save (referral writes) switch that the other T.I.T.S. tools use. */
const CREATE_PATIENT_TITS_TOOLS: ToolDef[] = [createPatientTool, confirmCreatePatientTool];
import { REFERRAL_WRITE_TOOLS, referralEmailsTool } from "@/lib/mcp/tools/referral-write-tools";
import { REFERRAL_PDF_WRITE_TOOLS, referralEmailDraftTool } from "@/lib/mcp/tools/referral-pdf-tools";
import { GENERAL_NOTE_WRITE_TOOLS } from "@/lib/mcp/tools/general-note-tools";
import { REFERRAL_STATUS_DATE_TOOLS } from "@/lib/mcp/tools/referral-status-date-tools";
import { FILES_AND_FINDINGS_WRITE_TOOLS } from "@/lib/mcp/tools/files-and-findings-tools";
import { SPECIALIST_SUGGESTION_WRITE_TOOLS } from "@/lib/mcp/tools/specialist-suggestion-tools";
import { REPORT_PDF_WRITE_TOOLS, reportPdfOptionsTool } from "@/lib/mcp/tools/report-pdf-tools";
import { REPORT_FAST_PATH_READ_TOOLS, REPORT_FAST_PATH_WRITE_TOOLS } from "@/lib/mcp/tools/report-fast-path-tools";
import { TREATMENT_PLAN_WRITE_TOOLS } from "@/lib/mcp/tools/treatment-plan-tools";
import { DIAGNOSIS_READ_TOOLS, DIAGNOSIS_WRITE_TOOLS } from "@/lib/mcp/tools/diagnosis-tools";
import { CASE_STATUS_WRITE_TOOLS } from "@/lib/mcp/tools/case-status-tools";
import { BULK_CHECK_IN_WRITE_TOOLS } from "@/lib/mcp/tools/bulk-check-in-tools";
import { BULK_CLOSE_CHECKOUT_WRITE_TOOLS } from "@/lib/mcp/tools/bulk-close-checkout-tools";
import { FINISH_BLOCK_WRITE_TOOLS } from "@/lib/mcp/tools/finish-block-tools";
import { ADVANCE_REPORT_PHASE_WRITE_TOOLS } from "@/lib/mcp/tools/advance-report-phase-tools";
import { EDIT_SIGNED_ENCOUNTER_WRITE_TOOLS } from "@/lib/mcp/tools/edit-signed-encounter-tools";
import { LETTER_PDF_WRITE_TOOLS, listLetterTemplatesTool } from "@/lib/mcp/tools/letter-pdf-tools";
import { READ_FILE_TOOLS } from "@/lib/mcp/tools/read-file-tool";
import { CONTACT_WRITE_TOOLS } from "@/lib/mcp/tools/contact-write-tools";
import { TODO_WRITE_TOOLS } from "@/lib/mcp/tools/todo-write-tools";
import { collectTitsRules, recordTitsRuleUses } from "@/lib/mcp/tits-rule-usage";
import { getTitsRulesTool } from "@/lib/mcp/tools/tits-rules-tools";
import { HEAVY_TOOL_COST, RATE_LIMIT_REFUSAL, recordActivity, takeRateLimit } from "@/lib/mcp/activity";
import { refuseArea, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";
import { FINISH_DISCHARGE_WRITE_TOOLS } from "@/lib/mcp/tools/finish-discharge-tools";
import { advertisedInput, consumeConfirmId, resolveConfirmArgs, shortenConfirmToken, takesConfirmToken } from "@/lib/mcp/confirm-id";

export const MCP_INSTRUCTIONS =
  "You are G.O.A.T., the personal assistant for this NoteGoat office. Speak in plain English, in complete sentences. " +
  "Write the name G.O.A.T. with the dots. Answer only from tool results. Never answer with a clipped label such as \"3 left, last 11/28\". " +
  "For any question about one patient, call goat_patient_snapshot first (by patient id or name); it answers most front-desk and phone-call questions (with an attorney, doctor, imaging center, or patient) in one call: visit counts (attended = checked in + checked out, upcoming, missed, canceled), next and upcoming visits, X-Ray / MRI / specialist referrals and findings, Patient Files, General Notes, Case Flow, lien / LOP, discharge, R&B sent, and billing. Don't call other tools for these; use them only for what the snapshot doesn't include. For one law firm's cases use goat_case_flow with attorney; for who is waiting on one specialist or imaging center use goat_case_flow with referred_to. For a weekday morning overview, call goat_morning_debrief and show its text. " +
  "If a tool says the person can't see that area, say so in a sentence and stop. Do not invent patients, dates, balances, or attorneys. " +
  "Today follows the office timezone from goat_whoami. When asked when a patient was discharged, or about a case's status, also give the billing summary from the same lookup (total billed, total paid, balance owed, visits with charges, last payment) if it is available, without waiting to be asked. New patients include everyone still in New Patient Intake, even with no case and no appointment; for new-patient questions, report both the booked new-patient visits and the people in New Patient Intake who are not booked. When the office has more than one location, say which location scope you used. " +
  "When a tool returns needs_choice, ask which patient they mean instead of guessing. \"Self\" as an attorney means no attorney. " +
  "To download an existing Patient File (e.g. a saved Discharge PDF for an Outlook DRAFT), call goat_download_file with the patient and the file name or file_id; it returns a 15-minute download_url. goat_list_files with include_download_url: true lists every file with a link. " +
  "G.O.A.T.+ is read-only right now: you cannot create, change, delete, or send anything in NoteGoat, and you cannot see source code, passwords, visit note (SOAP) text, or other offices. NoteGoat keeps a log entry each time you use a tool.";

/** Instructions when the confirmed-write tools are on (Phase 2). Read-only text stays the default. */
export const MCP_INSTRUCTIONS_WITH_WRITES =
  MCP_INSTRUCTIONS.replace(
    /G\.O\.A\.T\.\+ is read-only right now:.*$/,
    "G.O.A.T.+ can do exactly two kinds of saving, each in two steps: Add New Patient and Book Appointment. First call the preview tool (goat_prepare_new_patient or goat_prepare_booking), which saves nothing and returns exactly what would be saved. Show that to the person in plain words, ask if they want it saved, and only after a clear yes call the matching confirm tool (goat_confirm_new_patient or goat_confirm_booking) with the confirm_token unchanged. Never confirm without asking, never guess missing details, and if a preview shows a matching chart or a conflict, tell the person and ask. " +
      "You cannot edit or delete anything, and you cannot send texts or emails. You cannot see source code, passwords, visit note (SOAP) text, or other offices. NoteGoat keeps a log entry each time you use a tool.",
  );

export const MCP_REFERRAL_INSTRUCTIONS =
  "For referral emails, goat_referral_emails gives the specialist's or imaging center's email and the case attorney's email in one call. " +
  "G.O.A.T.+ can also add a referral and change a referral's Sent Date, each in two steps: first call the preview tool (goat_add_referral or goat_update_referral_sent_date), which saves nothing and returns exactly what would be saved. Show that to the person in plain words, ask if they want it saved, and only after a clear yes call the matching confirm tool (goat_confirm_add_referral or goat_confirm_update_referral_sent_date) with the confirm_token unchanged. " +
  "G.O.A.T.+ can also set the Scheduled, Completed, Report Received and Report Reviewed dates on one existing referral the same two-step way: goat_update_referral_dates (preview, saves nothing) and, only after a clear yes, goat_confirm_update_referral_dates. " +
  "If a preview returns candidates, needs_choice, needs_confirmation or possible_duplicate, ask the person; never guess. G.O.A.T.+ never sends emails.";

/** The rest of the referral flow: the PDF, then an Outlook DRAFT (never sent). */
export const MCP_REFERRAL_PDF_INSTRUCTIONS =
  "After a referral is saved, G.O.A.T.+ can make its referral PDF (the same PDF the patient page's Generate PDF makes) and save it in the patient's Patient Files, in two steps: goat_make_referral_pdf (preview, saves nothing), then after a clear yes goat_confirm_referral_pdf, which returns the PDF. " +
  "For the email, goat_referral_email_draft gives To, CC, Subject and the person's saved Referral signature. Make an Outlook DRAFT with your Outlook tool's create_draft, with the PDF attached, and NEVER send it (no send_draft, send_mail, reply or forward): the person reviews it and presses Send. " +
  "If no Referral signature is saved, offer to save it once with goat_save_referral_signature.";

export const TITS_FILES_CONTACTS_TODOS_INSTRUCTIONS =
  "To read the text of a file in a patient's Patient Files (MRI / X-Ray report, specialist note, intake), call goat_read_file with the patient and the file name or file_id from goat_list_files (read-only). " +
  "To add a contact to Contacts, call goat_add_contact (preview, saves nothing; name and phone required; shows possible duplicates), show the preview, and only after a clear yes call goat_confirm_add_contact with the confirm_token unchanged. " +
  "To add a To-Do use goat_add_todo → goat_confirm_add_todo; to edit, complete (mark_done true) or reopen (mark_done false) a To-Do use goat_update_todo → goat_confirm_update_todo. Each is preview first, then confirm only after a clear yes.";

export function mcpInstructions(writesEnabled: boolean, referralWrites = false): string {
  const base = writesEnabled ? MCP_INSTRUCTIONS_WITH_WRITES : MCP_INSTRUCTIONS;
  if (!referralWrites) return base;
  // Read-only wording would contradict the referral saves that are on.
  const text = writesEnabled ? base : base.replace("G.O.A.T.+ is read-only right now: you cannot create, change, delete, or send anything in NoteGoat,", "Apart from referrals (below), G.O.A.T.+ cannot create, change, delete, or send anything in NoteGoat,");
  const filesAndFindings =
    "G.O.A.T.+ can also upload a file into Patient Files (goat_upload_patient_file → goat_confirm_upload_patient_file), update Referral Findings (MRI / CT or X-Ray) or Specialist Recommendations (goat_update_referral_findings → goat_confirm_update_referral_findings), and apply NoteGoat's built-in G.O.A.T. Suggestion from an uploaded specialist report PDF directly to Specialist Recommendations (goat_apply_specialist_suggestion → goat_confirm_apply_specialist_suggestion), each in two steps after a clear yes.";
  const reportFastPath =
    "For report-writing sessions (e.g. \"today we're working on John Smith's report, you do your end\"), call goat_report_session_plan first to inspect the patient's timeline, carry-forward settings, per-re-exam ROM, Musculature and Orthopedic test baselines, MRI dates, MRIs Reviewed macro, and MRI evaluation charge. For each re-exam, show the orthopedic tests from the patient's Initial Exam (only the ones Mike actually put there, never others) alongside ROM and musculature, and update them with orthopedic_updates on goat_update_reexam_findings. If Mike gives Final Exam ROM targets, pass them as rom_targets to goat_report_session_plan and offer the returned suggested_rom_progression as optional, editable suggestions (he can accept them with one yes or change any individual number); suggestions are never saved by themselves. Each unsigned exam also returns card_plan: ask exactly those cards and options (never invent choices), send card_plan.auto_rom_updates as rom_updates without asking about them, and pass rom_targets again each session. Always take the cards from goat_report_session_plan, also right after an advance-report-phase or copy-forward handoff. In goat_apply_treatment_plan, pass a plain 'ADJ' as the modality when Mike dictates adjustments without saying 1-2 or 3-4: it is auto-resolved (only Cervical, Thoracic, Lumbar and Hip count; 1-2 of them that day = ADJ (1-2), 3-4 = ADJ (3-4); every other region = ADJ (Extremity)), and TPT / Manual Traction on an adjusted region automatically become TPT w/CMT / Manual Traction w/CMT. There are two separate restricted modality groups: Shockwave, EMS, and Ultrasound; and LLLT (Low Level Laser Therapy) and Infrared. Never put two or more modalities from the same group on the same region on the same day: the Treatment Plan and block-fill tools refuse that (TREAT-09), so ask Mike which one to keep or move to another region or day. Different regions on the same day are allowed, as are combinations across the two groups (for example, LLLT and EMS on the same region). Left and Right are different regions; bilateral or unsided regions include both sides. To delay adjustments, pass no_adjustments_before_date, no_adjustments_until_xray_review or no_adjustments_first_n_visits to the finish-block or advance-report-phase preview. Every rule has a permanent ID; if Mike says something did not work, look it up with goat_get_tits_rules. Then work one step at a time with human confirmation on every step: goat_copy_forward_reexam → goat_confirm_copy_forward_reexam (copy forward each re-exam per NoteGoat's exact Copy SOAP rules and show previous ROM & Musculature), goat_update_reexam_findings → goat_confirm_update_reexam_findings (side-by-side ROM previous vs new and Musculature keep/mark off/modify/add), goat_apply_mri_reviewed → goat_confirm_apply_mri_reviewed (auto-apply NoteGoat's MRIs Reviewed macro + effective-date MRI evaluation charge with duplicate protection), goat_apply_specialist_sent_macro → goat_confirm_apply_specialist_sent_macro (whenever a specialist referral is marked Sent on a date, apply NoteGoat's exact specialist-referral macro into the encounter on that date), and for regular office visit blocks between exams use the treatment_plan_blocks and treatment_plan_catalog from goat_report_session_plan: ask Mike which body regions and modalities he wants per weekday for each block, preview with goat_apply_treatment_plan (saves nothing, shows exact visits to create/update/skip and never touches signed notes), and ONLY after Mike's clear yes call goat_confirm_apply_treatment_plan to save the Treatment Plan and run NoteGoat's exact Fill Treatment Plan logic.";
  const caseStatus =
    "Right after a PI Discharge Report & Bills (R&B) email to the attorney has been sent, mark the case Submitted and record the R&B Sent date, in two steps: goat_update_case_status (preview, saves nothing; case_status omitted = Submitted; rb_sent_date omitted = today in the office timezone, or pass YYYY-MM-DD; case_status may be any of the office's Case Statuses), then, only after a clear yes, goat_confirm_update_case_status. It saves the same fields as Save & Close on the patient case file, so Additional Details and Quick Glance update the same way. It never sends email.";
  const bulkCheckIn =
    "When past visits were left Scheduled (Fill Treatment Plan / goat_apply_treatment_plan skips them with 'Not checked in yet'), check them in, in two steps: goat_check_in_scheduled_visits (preview, saves nothing; optional start_date, end_date, appointment_ids; by default only Scheduled appointments dated today or earlier in the office timezone, future ones need include_future: true; Canceled, No Show, Rescheduled, Checked In and Checked Out are never touched), then, only after a clear yes, goat_confirm_check_in_scheduled_visits. It does exactly what the Check In button does (status only, no encounter is created).";
  const finishBlockAndCheckout =
    "To close and check out finished visits in bulk, use goat_close_and_checkout_encounters → goat_confirm_close_and_checkout_encounters (hard missing-charge guard blocks any $0 or empty-charge visit; never touches Canceled/No Show/Rescheduled/Scheduled). " +
    "To finish an entire post-exam treatment block in ONE call instead of separate check-in/fill/close steps, use goat_finish_treatment_block → goat_confirm_finish_treatment_block: it checks in remaining Scheduled visits, fills every regular office visit with NoteGoat's built-in post-exam rules (musculature-only Objective, Progress Assessment, Treatment Plan & Charges; never touching Re-Exams/Discharge), and closes & checks out every visit with verified charges (> $0).";
  const editSigned = "To edit already-signed (or unsigned) encounter notes without opening NoteGoat in a browser, use goat_edit_signed_encounters → goat_confirm_edit_signed_encounters (supports targeted HTML-preserving find & replace and full section overrides across one or multiple encounters, preserves charges/diagnoses/macro runs, and defaults to re-signing and preserving Check Out status).";
  return text + " " + MCP_CONFIRM_ID_INSTRUCTIONS + " " + MCP_FINISH_DISCHARGE_INSTRUCTIONS + " " + TITS_FILES_CONTACTS_TODOS_INSTRUCTIONS + " " + CREATE_PATIENT_INSTRUCTIONS + " " + MCP_REFERRAL_INSTRUCTIONS + " " + MCP_REFERRAL_PDF_INSTRUCTIONS + " " + MCP_GENERAL_NOTE_INSTRUCTIONS + " " + MCP_REPORT_PDF_INSTRUCTIONS + " " + filesAndFindings + " " + reportFastPath + " " + caseStatus + " " + bulkCheckIn + " " + finishBlockAndCheckout + " " + editSigned + " " + MCP_LETTER_PDF_INSTRUCTIONS;
}

export const MCP_CONFIRM_ID_INSTRUCTIONS =
  "Preview tools return a short confirm_id (the same value is also in confirm_token). After a clear yes, pass it to the matching confirm tool as confirm_id. Each confirm_id works once and lasts 15 minutes.";

export const MCP_FINISH_DISCHARGE_INSTRUCTIONS =
  "To finish a Discharge in one go, use goat_finish_discharge → goat_confirm_finish_discharge: it saves the Discharge findings, applies suggested ICD-10 codes, signs and checks out the Discharge visit, and generates and saves the Personal Injury Discharge PDF. " +
  "Get the report answers (goat_report_pdf_options, e.g. Recommend Decompression?) first, show Mike the preview summary, and only after a clear yes confirm. The result has a 15-minute download_url for the saved PDF.";

/** Add Patient, the same as New Patient → + Case → Create Patient on the Patient List. */
export const CREATE_PATIENT_INSTRUCTIONS =
  "To add a NEW patient / case, use goat_create_patient (Step 1 of 2, saves nothing: first_name + last_name or full_name; optional phone, date_of_injury/doi, dob, attorney matched against Contacts, email, sex, address, notes, location, optional first visit). Show the preview, including any potential_duplicates, and ask. Only after a clear yes call goat_confirm_create_patient (Step 2 of 2) with the confirm_token unchanged; confirming twice never adds a second patient. It builds the record exactly the way the Patient List's Create Patient does (Case # from the date of injury and name, Case Status Active).";

/** Letter Templates (e.g. Subpoena Invoice): list, make the PDF, save to Patient Files. */
export const MCP_LETTER_PDF_INSTRUCTIONS =
  "For Letter Templates (Document Templates, Letter / Note, e.g. a Subpoena Invoice), call goat_list_letter_templates to see the office's letters and each one's fill-in boxes (prompt_fields, e.g. Work Order Number). " +
  "Ask the person for every fill-in box; never guess. Then call goat_make_letter_pdf (Step 1, saves nothing) with the patient, template_id or template_name, and prompts; it returns the same PDF the case page's Generate PDF prints (pdf_base64) to attach to an email draft. " +
  "To also save it in the patient's Patient Files, show the person which PDF and where, and only after a clear yes call goat_confirm_letter_pdf with the confirm_token unchanged. Never send email; drafts only.";

/** Adding a General Note to a case's Notes (preview + confirm). */
/** Generating a narrative report PDF, saving to Patient Files, and preparing an Outlook attorney R&B DRAFT (never sent). */
export const MCP_REPORT_PDF_INSTRUCTIONS =
  "For generating a patient's narrative report PDF (e.g. Personal Injury Discharge / R&B), always follow this exact flow: " +
  "(1) Call goat_report_pdf_options first to get the office's active narrative report templates, every Narrative Inputs pop-up question (especially 'Recommend Decompression?' and its conditional follow-ups such as Future Care Amount, plus treatments and spine region), available billing charges/encounters, and the attorney's email on file. " +
  "(2) Ask Mike about 'Recommend Decompression?' (and if Yes, which spine region and how many treatments), any other pop-up questions on the template, and whether to attach the Billing Statement or encounters. Never guess answers. " +
  "Future Care Amount is filled in automatically from the spine region (one or two regions) and the number of treatments using the office's saved amounts, so do not ask Mike for it; only pass future_care_amount if Mike gives a custom amount or the region/treatments are custom (then ask). " +
  "(3) Call goat_generate_report_pdf (Step 1 preview, saves nothing) to generate the real NoteGoat PDF (returned as a 15-minute report_pdf.download_url; pdf_base64 only with include_pdf_base64: true) and prepare the attorney email draft payload. If Mike's Outlook R&B (Report and Bills) signature/template has underline blanks (_____), pass its text in email_template_body so G.O.A.T.+ fills the patient's full name cleanly. " +
  "(4) Show Mike the preview summary and email draft; ONLY after a clear yes, call goat_confirm_save_report_pdf with the confirm_token unchanged to save the PDF into Patient Files, and create an Outlook DRAFT ONLY (create_draft) to the attorney with the Report PDF attached. NEVER call send_draft, send_mail, reply, or forward — Mike reviews the draft in Outlook and presses Send himself.";

export const MCP_GENERAL_NOTE_INSTRUCTIONS =
  "G.O.A.T.+ can also add a General Note to a patient's case Notes, in two steps: first call goat_add_general_note (preview, saves nothing; note_date may be a past date such as an email's date, omitted = today), show the preview to the person in plain words, ask if they want it saved, and only after a clear yes call goat_confirm_add_general_note with the confirm_token unchanged. It never edits or deletes existing notes.";

export const GOAT_PERSONA =
  "Greet with the time of day in the office timezone (Good Morning before noon, Good Afternoon until 5:00 PM, Good Evening after). " +
  "Lead with what needs attention. Name the location scope and the date you used. Use he or she only when the chart's sex is Male or Female; otherwise repeat the patient's name. " +
  "Say visit statuses in ordinary words: checked in, checked out, canceled, a no-show, rescheduled, scheduled (on a past date: never checked in).";

export function registeredTools(opts: { writesEnabled: boolean; referralWrites?: boolean }): ToolDef[] {
  const referral = opts.referralWrites === true;
  const tools = [patientSnapshotTool as unknown as ToolDef, ...READ_TOOLS, ...CASE_TOOLS, ...OFFICE_TOOLS, ...READ_FILE_TOOLS, caseFlowTool as unknown as ToolDef, mriDueTool as unknown as ToolDef, morningDebriefTool as unknown as ToolDef, referralEmailsTool as unknown as ToolDef, referralEmailDraftTool as unknown as ToolDef, ...REPORT_FAST_PATH_READ_TOOLS, reportPdfOptionsTool as unknown as ToolDef, listLetterTemplatesTool as unknown as ToolDef, ...DIAGNOSIS_READ_TOOLS, getTitsRulesTool, ...(opts.writesEnabled ? WRITE_TOOLS : []), ...(referral && !opts.writesEnabled ? CREATE_PATIENT_TITS_TOOLS : []), ...(referral ? [...REFERRAL_WRITE_TOOLS, ...REFERRAL_PDF_WRITE_TOOLS, ...REPORT_PDF_WRITE_TOOLS, ...FINISH_DISCHARGE_WRITE_TOOLS, ...GENERAL_NOTE_WRITE_TOOLS, ...REFERRAL_STATUS_DATE_TOOLS, ...FILES_AND_FINDINGS_WRITE_TOOLS, ...SPECIALIST_SUGGESTION_WRITE_TOOLS, ...REPORT_FAST_PATH_WRITE_TOOLS, ...TREATMENT_PLAN_WRITE_TOOLS, ...DIAGNOSIS_WRITE_TOOLS, ...CASE_STATUS_WRITE_TOOLS, ...BULK_CHECK_IN_WRITE_TOOLS, ...BULK_CLOSE_CHECKOUT_WRITE_TOOLS, ...FINISH_BLOCK_WRITE_TOOLS, ...ADVANCE_REPORT_PHASE_WRITE_TOOLS, ...EDIT_SIGNED_ENCOUNTER_WRITE_TOOLS, ...LETTER_PDF_WRITE_TOOLS, ...CONTACT_WRITE_TOOLS, ...TODO_WRITE_TOOLS] : [])];
  for (const t of tools) {
    if (t.kind === "read") continue;
    const isReferral = REFERRAL_WRITE_TOOLS.includes(t) || REFERRAL_PDF_WRITE_TOOLS.includes(t) || REPORT_PDF_WRITE_TOOLS.includes(t) || FINISH_DISCHARGE_WRITE_TOOLS.includes(t) || GENERAL_NOTE_WRITE_TOOLS.includes(t) || REFERRAL_STATUS_DATE_TOOLS.includes(t) || FILES_AND_FINDINGS_WRITE_TOOLS.includes(t) || SPECIALIST_SUGGESTION_WRITE_TOOLS.includes(t) || REPORT_FAST_PATH_WRITE_TOOLS.includes(t) || TREATMENT_PLAN_WRITE_TOOLS.includes(t) || DIAGNOSIS_WRITE_TOOLS.includes(t) || CASE_STATUS_WRITE_TOOLS.includes(t) || BULK_CHECK_IN_WRITE_TOOLS.includes(t) || BULK_CLOSE_CHECKOUT_WRITE_TOOLS.includes(t) || FINISH_BLOCK_WRITE_TOOLS.includes(t) || ADVANCE_REPORT_PHASE_WRITE_TOOLS.includes(t) || EDIT_SIGNED_ENCOUNTER_WRITE_TOOLS.includes(t) || LETTER_PDF_WRITE_TOOLS.includes(t) || CONTACT_WRITE_TOOLS.includes(t) || TODO_WRITE_TOOLS.includes(t) || (!opts.writesEnabled && CREATE_PATIENT_TITS_TOOLS.includes(t));
    if (isReferral ? !referral : !opts.writesEnabled) {
      throw new Error(`Write tool ${t.name} needs ${isReferral ? "MCP_CONNECTOR_REFERRAL_WRITES_ENABLED" : "MCP_CONNECTOR_WRITES_ENABLED"}.`);
    }
  }
  return tools;
}

async function runToolInner(tool: ToolDef, caller: McpCaller, rawArgs: unknown, now: Date): Promise<ToolResult> {
  if (!takeRateLimit(caller.userId, tool.heavy ? HEAVY_TOOL_COST : 1, now.getTime())) return { ok: false, refusal: RATE_LIMIT_REFUSAL, reason: "rate" };
  if (tool.area && !caller.access.canView(tool.area)) return refuseArea(caller, tool.area);
  // Write tools: the person's NoteGoat role and the Demo-only switch are checked here on the server,
  // whatever the tool list showed.
  const blocked = tool.gate?.(caller);
  if (blocked) return { ok: false, refusal: blocked.message, reason: blocked.reason === "demo" ? "demo" : blocked.reason === "role" ? "role" : "other" };
  let args: unknown = rawArgs ?? {};
  let confirmId: string | undefined;
  if (takesConfirmToken(tool)) {
    const resolved = await resolveConfirmArgs(caller, args, now.getTime());
    if (!resolved.ok) return resolved.result;
    args = resolved.args;
    confirmId = resolved.id;
  }
  const parsed = tool.input.safeParse(args);
  if (!parsed.success) {
    return { ok: false, reason: "input", refusal: `That request is missing something: ${parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", ")}.` };
  }
  try {
    const result = await tool.run(caller, parsed.data, now);
    if (confirmId && result.ok) await consumeConfirmId(caller, confirmId);
    return tool.kind === "read" ? result : await shortenConfirmToken(caller, result, now.getTime());
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T. hit a problem reading NoteGoat. Nothing was changed. Please try again." };
  }
}

const TITS_REFUSAL_GUARDS = new Set(["TREAT-09"]);

/** Run one tool for one caller: rate limit, page check, input check, the read, then one Activity Log row. */
export async function runTool(tool: ToolDef, caller: McpCaller, rawArgs: unknown, now: Date): Promise<ToolResult> {
  const { result, fired } = await collectTitsRules(() => runToolInner(tool, caller, rawArgs, now));
  // Guards that work by refusing (TREAT-09) are counted on the refusal itself.
  const counted = result.ok ? fired : fired.filter((id) => TITS_REFUSAL_GUARDS.has(id));
  if (counted.length) await recordTitsRuleUses(caller.ruleUsage, caller.workspaceId, counted, now.toISOString());
  await recordActivity(caller, {
    tool: tool.name,
    title: tool.logTitle ?? tool.title,
    ok: result.ok,
    refused: result.ok ? undefined : result.reason ?? "other",
    kind: tool.kind,
    recordId: result.ok ? result.recordId : undefined,
    repeat: result.ok ? result.repeat : undefined,
  });
  return result;
}

export function toolResultContent(result: ToolResult) {
  if (!result.ok) return { content: [{ type: "text" as const, text: result.refusal }], isError: true };
  return { content: [{ type: "text" as const, text: JSON.stringify(result.data) }], structuredContent: result.data };
}

export function registerGoatServer(server: McpServer, caller: McpCaller, opts: { writesEnabled: boolean; referralWrites?: boolean; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  for (const tool of registeredTools(opts)) {
    // A person whose role can't use a write tool never sees it.
    if (tool.gate?.(caller)) continue;
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: advertisedInput(tool),
        // Read tools: read-only. Prepare/confirm tools change data, but never destructively (insert-only) and never reach outside NoteGoat.
        annotations: { title: tool.title, readOnlyHint: tool.kind === "read", destructiveHint: false, idempotentHint: tool.kind === "read" || tool.kind === "prepare", openWorldHint: false },
      },
      async (args: unknown) => toolResultContent(await runTool(tool, caller, args, now())),
    );
  }
  server.registerPrompt(
    "goat-persona",
    { title: "G.O.A.T. Persona", description: "How G.O.A.T. talks and answers." },
    () => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: `${MCP_INSTRUCTIONS}\n\n${GOAT_PERSONA}` } }] }),
  );
  server.registerResource(
    "goat-persona",
    "goat://persona",
    { title: "G.O.A.T. Persona", mimeType: "text/plain" },
    async (uri: URL) => ({ contents: [{ uri: uri.href, mimeType: "text/plain", text: `${MCP_INSTRUCTIONS}\n\n${GOAT_PERSONA}` }] }),
  );
}
