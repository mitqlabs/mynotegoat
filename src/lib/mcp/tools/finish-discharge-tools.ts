/**
 * goat_finish_discharge (preview) → goat_confirm_finish_discharge (save).
 *
 * Runs the end-of-Discharge steps in order with NoteGoat's own tools:
 *   1. goat_update_reexam_findings      Discharge findings
 *   2. goat_apply_diagnoses             suggested ICD-10 codes
 *   3. goat_close_and_checkout_encounters  sign + check out the Discharge visit
 *   4. goat_generate_report_pdf + goat_confirm_save_report_pdf
 */
import { z } from "zod";
import { classifyVisitKind, contentFingerprint } from "@/lib/encounter-copy-forward";
import { toUsDateString } from "@/lib/price-schedules";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatientsForLookup } from "@/lib/mcp/data";
import type { McpCaller } from "@/lib/mcp/session";
import { closeAndCheckoutEncountersTool, closeCheckoutGate, confirmCloseAndCheckoutEncountersTool } from "@/lib/mcp/tools/bulk-close-checkout-tools";
import { applyDiagnosesTool, confirmApplyDiagnosesTool, diagnosisWriteGate } from "@/lib/mcp/tools/diagnosis-tools";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import {
  confirmUpdateReexamFindingsTool,
  encounterWriteGate,
  musculatureUpdatesSchema,
  orthopedicUpdatesSchema,
  promptUpdatesSchema,
  romUpdateSchema,
  updateReexamFindingsTool,
} from "@/lib/mcp/tools/report-fast-path-tools";
import {
  checkDischargeReportInputs,
  generateAndSaveReportPdf,
  generateReportPdfTool,
  reportPdfWriteGate,
  type GenerateReportPdfArgs,
} from "@/lib/mcp/tools/report-pdf-tools";
import { displayName, isoDateInZone, parseDateInput, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;
type Data = Record<string, unknown>;

const list = (v: unknown): Data[] => (Array.isArray(v) ? (v as Data[]) : []);
const obj = (v: unknown): Data => (v && typeof v === "object" && !Array.isArray(v) ? (v as Data) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

function finishDischargeGate(caller: McpCaller): Gate {
  return encounterWriteGate(caller) ?? closeCheckoutGate(caller) ?? reportPdfWriteGate(caller);
}

const report = generateReportPdfTool.input.shape;
const dx = applyDiagnosesTool.input.shape;

const reportShape = {
  template_id: report.template_id,
  template_name: report.template_name,
  prompt_answers: report.prompt_answers,
  recommend_decompression: report.recommend_decompression,
  future_care_amount: report.future_care_amount,
  how_many_treatments: report.how_many_treatments,
  spine_region: report.spine_region,
  attach_all_encounters: report.attach_all_encounters,
  attach_encounter_ids: report.attach_encounter_ids,
  exclude_diagnosis_codes: report.exclude_diagnosis_codes,
  period_start_date: report.period_start_date,
  period_end_date: report.period_end_date,
  prepare_attorney_draft: report.prepare_attorney_draft,
  filename: report.filename,
  email_template_name: report.email_template_name,
  email_template_subject: report.email_template_subject,
  email_template_body: report.email_template_body,
};

const finishInput = z.object({
  ...patientLookupShape,
  encounter_id: z.string().trim().min(1).max(120).optional().describe("The Discharge encounter id. Omit to use the patient's latest Discharge encounter."),
  visit_date: z.string().trim().min(1).max(40).optional().describe("The Discharge visit date (MM/DD/YYYY or YYYY-MM-DD), instead of encounter_id."),
  rom_updates: z.array(romUpdateSchema).max(60).optional().describe("Same as goat_update_reexam_findings."),
  musculature_updates: musculatureUpdatesSchema.optional().describe("Same as goat_update_reexam_findings."),
  orthopedic_updates: orthopedicUpdatesSchema.optional().describe("Same as goat_update_reexam_findings."),
  ortho_updates: orthopedicUpdatesSchema.optional().describe("Alias for orthopedic_updates."),
  prompt_updates: promptUpdatesSchema.optional().describe("Same as goat_update_reexam_findings: Subjective, Objective, Assessment and Plan macro prompt changes."),
  apply_diagnoses: z.boolean().optional().describe("Default true. Apply NoteGoat's suggested ICD-10 diagnosis codes."),
  include_diagnosis_codes: dx.include_codes,
  skip_diagnosis_codes: dx.exclude_codes,
  include_specialist_pdfs: dx.include_specialist_pdfs,
  ...reportShape,
});

type FinishArgs = z.infer<typeof finishInput>;

interface FinishClaims {
  pid: string;
  name: string;
  eid: string;
  date: string;
  findings?: string;
  diagnoses?: string;
  checkout?: string;
  report: GenerateReportPdfArgs;
}

function dateIso(raw: string): string {
  return raw.trim() ? (parseDateInput(raw, "2026-01-01") ?? "") : "";
}

function codes(v: unknown): string[] {
  return list(v).map((d) => str(d.code)).filter(Boolean);
}

function reportArgsOf(a: FinishArgs, pid: string): GenerateReportPdfArgs {
  const out: Data = { patient_id: pid };
  for (const key of Object.keys(reportShape)) {
    const v = (a as Data)[key];
    if (v !== undefined) out[key] = v;
  }
  return out as GenerateReportPdfArgs;
}

function compactDiff(v: unknown): Data {
  const out: Data = {};
  for (const [k, val] of Object.entries(obj(v))) {
    if (k === "previous" || k === "kept" || k === "current" || k === "next") continue;
    if (Array.isArray(val) && val.length) out[k] = val;
  }
  return out;
}

async function runFinishDischarge(caller: McpCaller, a: FinishArgs, now: Date): Promise<ToolResult> {
  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const patients = await loadPatientsForLookup(caller, who, { isExplicitId: Boolean(a.patient_id) });
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;
  const name = displayName(person.full_name);
  const about = { id: person.id, name };

  const encRes = await caller.encounters.encountersForPatient(caller.workspaceId, person.id);
  if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const discharges = encRes.data
    .filter((e) => classifyVisitKind(e.appointment_type) === "discharge")
    .sort((x, y) => dateIso(x.encounter_date).localeCompare(dateIso(y.encounter_date)));
  let enc = discharges.at(-1);
  if (a.encounter_id) enc = discharges.find((e) => e.id === a.encounter_id);
  else if (a.visit_date) {
    const want = parseDateInput(a.visit_date, isoDateInZone(now, caller.timezone));
    const hits = discharges.filter((e) => want && dateIso(e.encounter_date) === want);
    if (hits.length > 1) {
      return { ok: true, about, data: { needs_choice: true, question: "More than one Discharge encounter is on that date. Pass encounter_id.", encounters: hits.map((e) => ({ encounter_id: e.id, appointment_type: e.appointment_type })), nothing_saved: true } };
    }
    enc = hits[0];
  }
  if (!enc) return { ok: false, reason: "other", refusal: `I couldn't find that Discharge encounter for ${name}. Nothing was saved.` };
  const date = toUsDateString(enc.encounter_date) || enc.encounter_date;

  const applyDx = a.apply_diagnoses !== false;
  if (applyDx) {
    const blocked = diagnosisWriteGate(caller);
    if (blocked) return { ok: false, reason: "role", refusal: blocked.message + " Pass apply_diagnoses: false to skip diagnosis codes." };
  }

  const reportArgs = reportArgsOf(a, person.id);
  const todayIso = isoDateInZone(now, caller.timezone);
  const pStart = a.period_start_date ? parseDateInput(a.period_start_date, todayIso) : "";
  const pEnd = a.period_end_date ? parseDateInput(a.period_end_date, todayIso) : "";
  if (pStart === null || pEnd === null || (pStart && pEnd && pStart > pEnd)) {
    return { ok: false, reason: "input", refusal: "Check the treatment period dates (MM/DD/YYYY or YYYY-MM-DD, start before end). Nothing was saved." };
  }

  const ortho = a.orthopedic_updates ?? a.ortho_updates;
  const hasFindings = Boolean(a.rom_updates?.length || a.musculature_updates || ortho || a.prompt_updates?.length);

  const [reportCheck, findings, diagnoses, checkout] = await Promise.all([
    checkDischargeReportInputs(caller, reportArgs, now),
    hasFindings
      ? updateReexamFindingsTool.run(caller, {
          patient_id: person.id,
          encounter_id: enc.id,
          rom_updates: a.rom_updates,
          musculature_updates: a.musculature_updates,
          orthopedic_updates: ortho,
          prompt_updates: a.prompt_updates,
        }, now)
      : null,
    applyDx
      ? applyDiagnosesTool.run(caller, {
          patient_id: person.id,
          include_codes: a.include_diagnosis_codes,
          exclude_codes: a.skip_diagnosis_codes,
          include_specialist_pdfs: a.include_specialist_pdfs,
        }, now)
      : null,
    closeAndCheckoutEncountersTool.run(caller, { patient_id: person.id, encounter_ids: [enc.id] }, now),
  ]);

  if (!reportCheck.ok) return reportCheck.result;
  for (const step of [findings, diagnoses, checkout]) {
    if (step && !step.ok) return step;
  }
  const f = findings?.ok ? findings.data : null;
  const d = diagnoses?.ok ? diagnoses.data : null;
  const c = checkout.ok ? checkout.data : {};

  const notApplied = list(f?.prompt_not_applied);
  if (notApplied.length) {
    return { ok: true, about, data: { status: "needs_inputs", saved: false, question: "Some prompt_updates couldn't be applied. Fix them and preview again. Nothing was saved.", prompt_not_applied: notApplied } };
  }

  const blockedVisits = [...list(c.blocked_missing_charges), ...list(c.skipped)];
  if (blockedVisits.length || (!c.confirm_token && !c.already_done_count)) {
    const why = str(blockedVisits[0]?.reason) || str(c.summary) || "it isn't ready to close";
    return { ok: false, reason: "conflict", refusal: `The Discharge visit on ${date} can't be signed and checked out: ${why} Nothing was saved.` };
  }

  const finalCodes = d ? codes(d.proposed_final_order) : [];
  const excluded = new Set((a.exclude_diagnosis_codes ?? []).map((x) => x.trim().toUpperCase()));
  const hasCodes = d ? finalCodes.some((x) => !excluded.has(x.toUpperCase())) : reportCheck.diagnosisCount > 0;
  if (!hasCodes) {
    return { ok: false, reason: "input", refusal: "There are no ICD-10 diagnosis codes for this Discharge report. Add them with include_diagnosis_codes first. Nothing was saved." };
  }

  const claims: FinishClaims = {
    pid: person.id,
    name,
    eid: enc.id,
    date,
    ...(f?.confirm_token ? { findings: str(f.confirm_token) } : {}),
    ...(d?.confirm_token ? { diagnoses: str(d.confirm_token) } : {}),
    ...(c.confirm_token ? { checkout: str(c.confirm_token) } : {}),
    report: { ...reportArgs, template_id: reportCheck.templateId },
  };
  const token = mintConfirmToken(caller.confirmSecret, { k: "finish_discharge", u: caller.userId, w: caller.workspaceId, p: claims }, now.getTime());

  const target = list(c.will_close_and_checkout)[0];
  const specialistSuggestions = list(d?.specialist_report_suggestions);
  return {
    ok: true,
    about,
    data: {
      preview: true,
      saved: false,
      patient: { id: person.id, name },
      encounter: { encounter_id: enc.id, visit_date: date, appointment_type: enc.appointment_type },
      steps: {
        findings: f
          ? {
              will_save: true,
              rom_changes: list(f.rom_comparison).filter((r) => r.changed !== false),
              musculature_changes: compactDiff(f.musculature_diff),
              orthopedic_changes: compactDiff(f.orthopedic_diff),
              prompt_changes: list(f.prompt_changes),
            }
          : { will_save: false, message: "No findings changes; the Discharge note stays as it is." },
        diagnoses: d
          ? {
              will_save: Boolean(d.confirm_token),
              adding: codes(d.proposed_additions),
              final_order: finalCodes,
              ...(specialistSuggestions.length ? { specialist_report_suggestions_not_added: specialistSuggestions } : {}),
            }
          : { will_save: false, message: "Skipped (apply_diagnoses: false)." },
        sign_and_checkout: target
          ? { will_save: true, action: target.action, charge_count: target.charge_count, total_amount: target.total_amount }
          : { will_save: false, message: "Already signed and checked out." },
        discharge_pdf: {
          will_save: true,
          template_name: reportCheck.templateName,
          prompt_answers: reportCheck.applied,
          attaches: "Initial Exam, Discharge visit and Billing Statement",
          saved_to: "Patient Files",
        },
      },
      confirm_token: token,
      expires_in_minutes: CONFIRM_TTL_MS / 60_000,
      next_step: "Show Mike this summary. Only after a clear yes, call goat_confirm_finish_discharge with the confirm_id.",
      nothing_sent: NOTHING_SENT,
    },
  };
}

const confirmInput = z.object({
  confirm_token: z.string().trim().min(10).max(1_000_000).describe("The confirm_id from goat_finish_discharge."),
});

/** True when the previewed findings are already on the encounter. */
async function findingsAlreadySaved(caller: McpCaller, token: string, now: Date): Promise<boolean> {
  const opened = openConfirmToken<{ encounter_id: string; next_objective_hash: string; section_updates?: Array<{ section: "subjective" | "assessment" | "plan"; next_hash: string }> }>(
    caller.confirmSecret, token, { k: "reexam_findings", u: caller.userId, w: caller.workspaceId }, now.getTime(),
  );
  if (!opened.ok) return false;
  const p = opened.claims.p;
  const res = await caller.encounters.encounterById(caller.workspaceId, p.encounter_id);
  const enc = res.ok ? res.data : null;
  return Boolean(
    enc &&
      contentFingerprint(enc.soap.objective ?? "") === p.next_objective_hash &&
      (p.section_updates ?? []).every((s) => contentFingerprint(enc.soap[s.section] ?? "") === s.next_hash),
  );
}

async function runConfirmFinishDischarge(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  const opened = openConfirmToken<FinishClaims>(caller.confirmSecret, a.confirm_token, { k: "finish_discharge", u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
  const c = opened.claims.p;
  if (c.diagnoses) {
    const blocked = diagnosisWriteGate(caller);
    if (blocked) return { ok: false, reason: "role", refusal: blocked.message };
  }

  const done: string[] = [];
  const stop = (step: string, r: ToolResult): ToolResult => {
    const why = r.ok ? str(r.data.question) || str(r.data.message) || "it needs more input" : r.refusal;
    const sofar = done.length ? `Already saved: ${done.join(", ")}.` : "Nothing was saved.";
    return { ok: false, reason: r.ok ? "other" : (r.reason ?? "other"), refusal: `Finish Discharge stopped at ${step}: ${why} ${sofar}` };
  };

  const steps: Data = {};
  if (c.findings) {
    if (!(await findingsAlreadySaved(caller, c.findings, now))) {
      const r = await confirmUpdateReexamFindingsTool.run(caller, { confirm_token: c.findings }, now);
      if (!r.ok) return stop("saving findings", r);
      steps.findings = { saved: true, rom_changed: r.data.rom_changed, musculature_changed: r.data.musculature_changed, orthopedic_changed: r.data.orthopedic_changed, prompt_changed: r.data.prompt_changed ?? 0 };
    } else {
      steps.findings = { saved: true, already_saved: true };
    }
    done.push("findings");
  } else steps.findings = { saved: false, skipped: true };

  if (c.diagnoses) {
    const r = await confirmApplyDiagnosesTool.run(caller, { confirm_token: c.diagnoses }, now);
    if (!r.ok) return stop("saving diagnosis codes", r);
    steps.diagnoses = { saved: true, added: codes(r.data.added_codes), final_order: codes(r.data.diagnoses) };
    done.push("diagnosis codes");
  } else steps.diagnoses = { saved: false, skipped: true };

  if (c.checkout) {
    const r = await confirmCloseAndCheckoutEncountersTool.run(caller, { confirm_token: c.checkout }, now);
    if (!r.ok) return stop("signing and checking out", r);
    const failed = [...list(r.data.blocked_missing_charges), ...list(r.data.skipped)];
    if (failed.length) return stop("signing and checking out", { ok: false, reason: "conflict", refusal: str(failed[0].reason) || "the visit couldn't be closed." });
    const note = str(list(r.data.completed)[0]?.note);
    if (/check-out failed/.test(note)) return stop("checking out", { ok: false, reason: "error", refusal: note });
    steps.sign_and_checkout = { saved: true, ...(note ? { note } : {}), closed: Number(r.data.closed_count) > 0, checked_out: Number(r.data.checked_out_count) > 0 };
    done.push("sign and check out");
  } else steps.sign_and_checkout = { saved: false, already_done: true };

  // The PDF is printed from the saved chart, so it carries every step above.
  const pdf = await generateAndSaveReportPdf(caller, c.report, now);
  if (!pdf.ok || pdf.data.saved !== true) return stop("the Discharge PDF", pdf);
  const meta = obj(pdf.data.report_pdf);

  return {
    ok: true,
    about: { id: c.pid, name: c.name },
    recordId: pdf.recordId ?? c.eid,
    data: {
      saved: true,
      summary: `Finished Discharge for ${c.name} (${c.date}) and saved "${str(meta.display_name) || str(meta.file_name)}" in Patient Files.`,
      patient: { id: c.pid, name: c.name },
      encounter: { encounter_id: c.eid, visit_date: c.date },
      steps,
      report_pdf: meta,
      download_url: meta.download_url,
      ...(pdf.data.attorney_email_draft ? { attorney_email_draft: pdf.data.attorney_email_draft } : {}),
      next_step: "Create an Outlook DRAFT ONLY (create_draft) with the PDF from download_url attached. NEVER send the email automatically.",
      nothing_sent: NOTHING_SENT,
    },
  };
}

export const finishDischargeTool: ToolDef<typeof finishInput> = {
  name: "goat_finish_discharge",
  title: "Finish Discharge (Preview)",
  logTitle: "Previewed Finish Discharge",
  description:
    "Step 1 of 2 (preview, saves NOTHING). Plans the whole end of a Discharge in one call: (1) save Discharge findings with the same rom_updates / musculature_updates / orthopedic_updates / prompt_updates as goat_update_reexam_findings, " +
    "(2) apply suggested ICD-10 codes like goat_apply_diagnoses (apply_diagnoses: false to skip), (3) sign and check out the Discharge visit like goat_close_and_checkout_encounters, " +
    "(4) generate and save the Personal Injury Discharge PDF like goat_generate_report_pdf (same report answers, e.g. recommend_decompression). " +
    "Returns a compact summary of all four steps and a confirm_id. Only after a clear yes call goat_confirm_finish_discharge.",
  kind: "prepare",
  area: "encounters",
  heavy: true,
  input: finishInput,
  gate: finishDischargeGate,
  run: runFinishDischarge,
};

export const confirmFinishDischargeTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_finish_discharge",
  title: "Finish Discharge",
  logTitle: "Finished Discharge",
  description:
    "Step 2 of 2. Runs the previewed goat_finish_discharge steps in order: saves findings, applies ICD-10 codes, signs and checks out the Discharge visit, then generates and saves the Discharge PDF in Patient Files. " +
    "Returns the saved file and a 15-minute download_url. Call ONLY after Mike clearly confirmed. Sends nothing.",
  kind: "confirm",
  area: "encounters",
  heavy: true,
  input: confirmInput,
  gate: finishDischargeGate,
  run: runConfirmFinishDischarge,
};

export const FINISH_DISCHARGE_WRITE_TOOLS: ToolDef[] = [finishDischargeTool as unknown as ToolDef, confirmFinishDischargeTool as unknown as ToolDef];
