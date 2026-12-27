/**
 * Combined report phase handoff tools:
 * - goat_advance_report_phase (preview — saves NOTHING, returns compact confirm_token)
 * - goat_confirm_advance_report_phase (confirm — runs all 3 phases in order)
 *
 * Collapses the entire Re-Exam -> Treatment Block (+ X-Ray / MRI Review BEFORE close) ->
 * Next Re-Exam transition into ONE preview + ONE confirm, returning the full saved
 * summary (saved ROM by Left/Right, Daily Note Objective headings, MRI line & charge,
 * closed/checked-out counts, X-Ray review lines, and exact macro_choices for next_reexam) so @G.O.A.T. +
 * needs zero extra read-backs.
 */
import { asMriReferrals } from "@/lib/mcp/tools/report-fast-path-tools";
import { adjustmentHoldShape, hasAdjustment, isAdjustmentHeld, noteAdjustmentHeld, resolveAdjustmentHold, stripAdjustmentCharges, treatmentVisitDatesOf, type AdjustmentHold } from "@/lib/tits-adjustment-hold";
import { applyMriSentAssessment } from "@/lib/mcp/tits-mri-sent";
import { z } from "zod";
import {
  applyObjectiveMusculatureUpdates,
  applyObjectiveOrthopedicUpdates,
  applyObjectiveRomUpdates,
  buildChargeEntry,
  classifyVisitKind,
  contentFingerprint,
  copyForwardSoap,
  extractObjectiveMusculature,
  extractObjectiveOrthopedic,
  extractObjectiveRom,
  filterOrthopedicToInitial,
  findMriReviewedMacro,
  findXrayReviewMacro,
  hasActivePlanCoverage,
  htmlToPlainText,
  renderMriReviewedMacro,
  renderXrayReviewMacro,
  resolveMriEvaluationCharge,
  type MusculatureUpdatesInput,
  type OrthopedicUpdatesInput,
  type RomUpdateInput,
} from "@/lib/encounter-copy-forward";
import { mriEvaluationSkipReason } from "@/lib/exam-evaluation-charge";
import {
  createEncounterChargeId,
  type EncounterChargeEntry,
  type EncounterMacroRunRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { buildRomChipLookup } from "@/lib/objective-rom-html";
import { toUsDateString } from "@/lib/price-schedules";
import { cleanInspectionLines } from "@/lib/report-inspection-cleanup";
import {
  appendPlanSnippetsToSoap,
  buildPlanSnippetsFromCoverage,
  copySourceSoaSections,
  reconcileLinkedChargesPure,
  resolvePlanCoverageForDate,
} from "@/lib/treatment-plan-fill";
import type { TreatmentPlanSettings } from "@/lib/treatment-plan-settings";
import type { TreatmentPlan } from "@/lib/treatment-plans";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatientById, loadPatientsForLookup, mapLimit } from "@/lib/mcp/data";
import type { EncounterFullRow, EncounterInsertRow } from "@/lib/mcp/encounter-writer";
import {
  applyMacroPromptUpdates,
  buildMacroChoicesForExam,
  type MacroPromptUpdateInput,
} from "@/lib/mcp/macro-choices";
import type { AppointmentRowLite } from "@/lib/mcp/reader";
import { closeBlockVisits, writeBlockVisits, type BlockWriteJob } from "@/lib/mcp/tools/block-fill-writes";
import {
  assessEncounterCharges,
  executeCloseAndCheckoutTarget,
} from "@/lib/mcp/tools/bulk-close-checkout-tools";
import {
  finishBlockGate,
  planFinishBlock,
  resolveBlockSourceEncounter,
  resolveBlockTreatmentPlan,
} from "@/lib/mcp/tools/finish-block-tools";
import { MISSING_PATIENT } from "@/lib/mcp/tools/patient-arg";
import { findShockwaveEmsConflict, shockwaveEmsBlockRefusal } from "@/lib/tits-shockwave-ems";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import {
  applyReexamAssessmentAndPlanRules,
  applyReexamObjectiveCleanup,
  buildMacroDateContext,
  buildRenderContext,
  examChargeAlreadyOn,
  extractMriRegionsFromPatient,
  hasAnySoapText,
  loadOfficeReportConfig,
  musculatureUpdatesSchema,
  normalizeDateToUs,
  orthopedicUpdatesSchema,
  pickDefaultSourceEncounter,
  previewExamCharge,
  promptUpdatesSchema,
  reportPatientArgOf,
  romUpdateSchema,
  sortEncountersChrono,
  type ReexamSectionOverrides,
} from "@/lib/mcp/tools/report-fast-path-tools";
import { displayName, isoDateInZone, parseDateInput, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. hit a problem reading NoteGoat. Nothing was changed. Please try again.";
const NOTHING_SENT = "Nothing was emailed, faxed, or sent outside NoteGoat.";

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function sha256(v: string): string {
  return contentFingerprint(v);
}

function dateKey(raw: string): string {
  const s = (raw ?? "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return "";
}

function prevIsoDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1));
  return d.toISOString().slice(0, 10);
}

function groupRomBySide(rom: ReturnType<typeof extractObjectiveRom>): {
  Left: typeof rom;
  Right: typeof rom;
  Spine: typeof rom;
} {
  const Left: typeof rom = [];
  const Right: typeof rom = [];
  const Spine: typeof rom = [];
  for (const r of rom) {
    if (/^left\b|\bleft$/i.test(r.region)) Left.push(r);
    else if (/^right\b|\bright$/i.test(r.region)) Right.push(r);
    else Spine.push(r);
  }
  return { Left, Right, Spine };
}

function extractObjectiveHeadings(html: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const text = htmlToPlainText(html ?? "");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.length > 90) continue;
    if (
      /\b(exam|range of motion|palpation|orthopedic|neurological|myotomes|dermatomes|reflexes|inspection|musculature|vital signs)\b/i.test(
        line,
      ) &&
      !line.includes("°") &&
      !/\d+\/\d+/.test(line)
    ) {
      const key = line.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(line);
      }
    }
  }
  return out;
}

const mriReviewItemSchema = z.object({
  visit_date: z.string().trim().min(1).max(40).describe("Visit date of the block encounter where the MRI review is documented."),
  mri_completed_date: z.string().trim().min(1).max(40).optional().describe("Date the MRI was completed/taken (MM/DD/YYYY or YYYY-MM-DD), NOT the review visit date."),
  mri_date: z.string().trim().min(1).max(40).optional().describe("Backward-compatible alias for mri_completed_date."),
  regions: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  add_charge: z.boolean().optional().describe("Also add MRI evaluation charge if eligible (default: true)."),
  charge_code: z.string().trim().min(1).max(40).optional(),
  section: z.enum(["subjective", "objective", "assessment", "plan"]).optional(),
});

const xrayReviewItemSchema = z.object({
  visit_date: z.string().trim().min(1).max(40).describe("Visit date of the block encounter where the X-Ray review is documented (the X-Ray review day)."),
  xray_completed_date: z.string().trim().min(1).max(40).optional().describe("Date the X-Ray was completed/taken (MM/DD/YYYY or YYYY-MM-DD), NOT the review visit date. Omit to use NoteGoat's own 'Date of Xray' Fill From prefill (X-Ray Completed)."),
  xray_date: z.string().trim().min(1).max(40).optional().describe("Alias for xray_completed_date."),
  regions: z.array(z.string().trim().min(1).max(80)).max(12).optional().describe("Optional X-Ray body regions (e.g. [\"Cervical\", \"Lumbar\"]). Omit to use NoteGoat's own region prefill from the patient's X-Ray referral."),
  section: z.enum(["subjective", "objective", "assessment", "plan"]).optional().describe("Optional SOAP section override (defaults to the X-Ray Review macro's configured section, usually Assessment)."),
});

const currentReexamInputSchema = z.object({
  encounter_id: z.string().trim().min(1).max(120).optional(),
  visit_date: z.string().trim().min(1).max(40).optional(),
  rom_updates: z.array(romUpdateSchema).max(60).optional(),
  musculature_updates: musculatureUpdatesSchema.optional(),
  orthopedic_updates: orthopedicUpdatesSchema.optional(),
  ortho_updates: orthopedicUpdatesSchema.optional(),
  prompt_updates: promptUpdatesSchema.optional(),
  close_and_checkout: z.boolean().optional().describe("Close (sign) the finished Re-Exam and mark its appointment Check Out (default: true)."),
});

const treatmentBlockInputSchema = z.object({
  start_date: z.string().trim().min(1).max(40).optional(),
  end_date: z.string().trim().min(1).max(40).optional(),
  source_encounter_id: z.string().trim().min(1).max(120).optional(),
  treatment_plan_id: z.string().trim().min(1).max(120).optional(),
  check_in_scheduled: z.boolean().optional(),
  close_and_checkout: z.boolean().optional(),
  include_future: z.boolean().optional(),
  ...adjustmentHoldShape,
  mri_reviews: z.array(mriReviewItemSchema).max(12).optional().describe("MRI reviews to apply to matching block visits BEFORE closing/signing them."),
  xray_reviews: z.array(xrayReviewItemSchema).max(12).optional().describe("X-Ray review days: applies ONLY NoteGoat's exact 'X-Ray Review' macro (Radiological Exam) to each matching block visit BEFORE closing/signing it. Never adds a billing charge. Shape: [{ visit_date, xray_completed_date?, xray_date?, regions?, section? }]."),
});

const nextReexamInputSchema = z.object({
  encounter_id: z.string().trim().min(1).max(120).optional(),
  visit_date: z.string().trim().min(1).max(40).optional(),
  source: z.string().trim().min(1).max(120).optional().describe("Optional source encounter id (alias for source_encounter_id). Defaults to prior Exam, never a Daily Note."),
  source_encounter_id: z.string().trim().min(1).max(120).optional(),
  include_exam_charge: z.boolean().optional(),
  assessment_macro: z.string().trim().min(1).max(120).optional(),
  assessment_regions: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  assessment_text: z.string().trim().min(1).max(4000).optional(),
  plan_macro: z.string().trim().min(1).max(120).optional(),
  plan_text: z.string().trim().min(1).max(4000).optional(),
});

interface PlannedMriReview {
  visit_date_us: string;
  visit_date_iso: string;
  mri_completed_date_us: string;
  regions: string[];
  add_charge: boolean;
  charge_code?: string;
  section?: EncounterSection;
}

interface PlannedXrayReview {
  visit_date_us: string;
  visit_date_iso: string;
  xray_completed_date_us: string;
  regions: string[];
  section?: EncounterSection;
}

interface AdvanceReportPhasePayload {
  patient_id: string;
  patient_name: string;
  current_reexam?: {
    encounter_id: string;
    visit_date_us: string;
    appointment_id: string | null;
    expected_objective_hash: string;
    rom_updates: RomUpdateInput[];
    musculature_updates?: MusculatureUpdatesInput;
    orthopedic_updates?: OrthopedicUpdatesInput;
    prompt_updates: MacroPromptUpdateInput[];
    close_and_checkout: boolean;
  };
  treatment_block?: {
    start_date_iso: string;
    end_date_iso: string;
    source_encounter_id: string;
    treatment_plan_id: string;
    check_in_scheduled: boolean;
    close_and_checkout: boolean;
    include_future: boolean;
    adjustment_hold?: AdjustmentHold | null;
    mri_reviews: PlannedMriReview[];
    xray_reviews?: PlannedXrayReview[];
  };
  next_reexam?: {
    target_encounter_id: string | null;
    new_encounter_id: string;
    visit_date_us: string;
    appointment_type: string;
    provider: string;
    start_time: string;
    source_encounter_id: string;
    protect_plan: boolean;
    exam_charge: EncounterChargeEntry | null;
    section_overrides?: ReexamSectionOverrides;
  };
}

function findMatchingApptId(appts: readonly AppointmentRowLite[], visitDateUs: string): string | null {
  const k = dateKey(visitDateUs);
  if (!k) return null;
  const hit = appts.find((a) => dateKey(a.date) === k && a.status !== "Canceled" && a.status !== "No Show");
  return hit?.id ?? null;
}

function applyReexamEditsToEncounter(input: {
  enc: EncounterFullRow;
  romUpdates: RomUpdateInput[];
  muscUpdates?: MusculatureUpdatesInput;
  orthoUpdates?: OrthopedicUpdatesInput;
  promptUpdates: MacroPromptUpdateInput[];
  macroLibrary: NonNullable<Awaited<ReturnType<typeof loadOfficeReportConfig>>>["macroLibrary"];
}): {
  nextSoap: Record<EncounterSection, string>;
  nextMacroRuns: EncounterMacroRunRecord[];
  romChanged: number;
  muscChanged: number;
  orthoChanged: number;
  promptChanged: number;
  errors: string[];
} {
  let nextObjective = input.enc.soap.objective ?? "";
  let romChanged = 0;
  let muscChanged = 0;
  let orthoChanged = 0;
  let promptChanged = 0;
  const errors: string[] = [];

  if (input.romUpdates.length) {
    const chipLookup = buildRomChipLookup(input.macroLibrary.templates ?? []);
    const r = applyObjectiveRomUpdates(nextObjective, input.romUpdates, chipLookup);
    nextObjective = r.html;
    romChanged = r.changedCount;
    // Note: unmatched/ambiguous ROM rows are surfaced via r.comparison (previous === null && !changed)
  }

  if (input.muscUpdates) {
    const m = applyObjectiveMusculatureUpdates(nextObjective, input.muscUpdates);
    nextObjective = m.html;
    muscChanged = m.changedCount;
  }

  if (input.orthoUpdates) {
    const o = applyObjectiveOrthopedicUpdates(nextObjective, input.orthoUpdates);
    nextObjective = o.html;
    orthoChanged = o.changedCount;
  }

  const nextSoap: Record<EncounterSection, string> = {
    ...input.enc.soap,
    objective: nextObjective,
  };
  let nextMacroRuns: EncounterMacroRunRecord[] = Array.isArray(input.enc.macro_runs) ? [...input.enc.macro_runs] : [];

  if (input.promptUpdates.length) {
    const pr = applyMacroPromptUpdates(nextSoap, nextMacroRuns, input.promptUpdates, input.macroLibrary);
    Object.assign(nextSoap, pr.soap);
    if (Array.isArray(pr.macroRuns)) {
      nextMacroRuns = pr.macroRuns as EncounterMacroRunRecord[];
    }
    promptChanged = pr.changedCount;
    for (const nf of pr.notApplied) {
      errors.push(`Prompt not matched: ${nf.label || nf.prompt_id || nf.section || "prompt"} (${nf.reason})`);
    }
  }

  return {
    nextSoap,
    nextMacroRuns,
    romChanged,
    muscChanged,
    orthoChanged,
    promptChanged,
    errors,
  };
}

export const advanceReportPhaseTool: ToolDef = {
  name: "goat_advance_report_phase",
  title: "Preview Report Phase Handoff",
  area: "patients",
  kind: "prepare",
  description:
    "Preview a combined report phase handoff in ONE step (saves NOTHING): (1) update & optionally close/check-out the finished Re-Exam, (2) fill the treatment block, apply any X-Ray reviews (X-Ray Review macro only, no charge) and MRI reviews (MRI Review macro + MRI evaluation charge) BEFORE closing, and close & check out the block, and (3) copy forward the next Re-Exam (with auto Assessment/Plan rules + exact office macro_choices). Returns a single confirm_token for goat_confirm_advance_report_phase.",
  input: z.object({
    patient_id: z.string().trim().min(1).max(120).optional(),
    patient: z.string().trim().min(1).max(120).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    date_of_loss: z.string().trim().min(1).max(40).optional(),
    dob: z.string().trim().min(1).max(40).optional(),
    current_reexam: currentReexamInputSchema.optional(),
    treatment_block: treatmentBlockInputSchema.optional(),
    next_reexam: nextReexamInputSchema.optional(),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const denied = finishBlockGate(caller);
    if (denied) return { ok: false, reason: denied.reason === "off" ? "other" : denied.reason, refusal: denied.message };

    const args = rawArgs as Record<string, unknown>;
    const arg = reportPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const curIn = args.current_reexam as z.infer<typeof currentReexamInputSchema> | undefined;
    const blkIn = args.treatment_block as z.infer<typeof treatmentBlockInputSchema> | undefined;
    const nxtIn = args.next_reexam as z.infer<typeof nextReexamInputSchema> | undefined;
    if (!curIn && !blkIn && !nxtIn) {
      return {
        ok: false,
        reason: "input",
        refusal: "Provide at least one of current_reexam, treatment_block, or next_reexam to preview.",
      };
    }

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;

    const [encRes, apptRes, cfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok || !apptRes.ok || !cfg) return { ok: false, reason: "error", refusal: CANT_READ };
    const tpSettings: TreatmentPlanSettings = cfg.treatmentPlanSettings;

    const todayIso = isoDateInZone(now, caller.timezone);
    const nowIso = now.toISOString();
    const encounters = sortEncountersChrono(encRes.data);
    const appointments = apptRes.data;
    const simulatedEncounters: EncounterFullRow[] = encounters.map((e) => structuredClone(e));

    const payload: AdvanceReportPhasePayload = {
      patient_id: patient.id,
      patient_name: displayName(patient.full_name),
    };
    const preview: Record<string, unknown> = {
      patient: { id: patient.id, name: displayName(patient.full_name) },
    };

    let currentReexamEnc: EncounterFullRow | null = null;

    // ---- Phase 1 Preview: current_reexam ----
    if (curIn) {
      const targetDateUs = curIn.visit_date ? normalizeDateToUs(curIn.visit_date, todayIso) : null;
      const found = curIn.encounter_id
        ? simulatedEncounters.find((e) => e.id === curIn.encounter_id) ?? null
        : targetDateUs
          ? simulatedEncounters.find((e) => dateKey(e.encounter_date) === dateKey(targetDateUs)) ?? null
          : null;
      if (!found) {
        return {
          ok: false,
          reason: "other",
          refusal: `Could not find current_reexam encounter${curIn.visit_date ? ` on ${curIn.visit_date}` : ""} for ${displayName(patient.full_name)}.`,
        };
      }
      if (found.signed) {
        return {
          ok: false,
          reason: "conflict",
          refusal: `The current_reexam encounter on ${toUsDateString(found.encounter_date) || found.encounter_date} is already closed (signed).`,
        };
      }
      const romUpdates = (curIn.rom_updates ?? []) as RomUpdateInput[];
      const muscUpdates = curIn.musculature_updates as MusculatureUpdatesInput | undefined;
      const orthoUpdates = (curIn.orthopedic_updates ?? curIn.ortho_updates) as OrthopedicUpdatesInput | undefined;
      const promptUpdates = (curIn.prompt_updates ?? []) as MacroPromptUpdateInput[];
      const edited = applyReexamEditsToEncounter({
        enc: found,
        romUpdates,
        muscUpdates,
        orthoUpdates,
        promptUpdates,
        macroLibrary: cfg.macroLibrary,
      });
      if (edited.errors.length) {
        return {
          ok: false,
          reason: "input",
          refusal: `Could not match all current_reexam updates: ${edited.errors.join("; ")}.`,
        };
      }

      const closeFlag = curIn.close_and_checkout !== false;
      const chargeGuard = assessEncounterCharges(found.charges);
      if (closeFlag && !chargeGuard.hasValidCharges) {
        return {
          ok: false,
          reason: "conflict",
          refusal: `Cannot close current_reexam on ${toUsDateString(found.encounter_date) || found.encounter_date}: ${chargeGuard.reason || "missing charges"}`,
        };
      }

      const visitDateUs = toUsDateString(found.encounter_date) || found.encounter_date;
      payload.current_reexam = {
        encounter_id: found.id,
        visit_date_us: visitDateUs,
        appointment_id: findMatchingApptId(appointments, visitDateUs),
        expected_objective_hash: sha256(found.soap.objective ?? ""),
        rom_updates: romUpdates,
        ...(muscUpdates ? { musculature_updates: muscUpdates } : {}),
        ...(orthoUpdates ? { orthopedic_updates: orthoUpdates } : {}),
        prompt_updates: promptUpdates,
        close_and_checkout: closeFlag,
      };

      found.soap = edited.nextSoap;
      found.macro_runs = edited.nextMacroRuns;
      if (closeFlag) found.signed = true;
      currentReexamEnc = found;

      preview.current_reexam = {
        encounter_id: found.id,
        visit_date: visitDateUs,
        rom_changed: edited.romChanged,
        musculature_changed: edited.muscChanged,
        orthopedic_changed: edited.orthoChanged,
        prompt_changed: edited.promptChanged,
        close_and_checkout: closeFlag,
        saved_rom_by_side_preview: groupRomBySide(extractObjectiveRom(found.soap.objective)),
      };
    }

    // ---- Phase 2 Preview: treatment_block (+ mri_reviews BEFORE close) ----
    if (blkIn) {
      const startDateUs = blkIn.start_date
        ? normalizeDateToUs(blkIn.start_date, todayIso)
        : currentReexamEnc
          ? toUsDateString(currentReexamEnc.encounter_date) || currentReexamEnc.encounter_date
          : null;
      const startIso = startDateUs ? parseDateInput(startDateUs, todayIso) : null;

      let endIso: string | null = null;
      if (blkIn.end_date) {
        endIso = parseDateInput(blkIn.end_date, todayIso);
      } else if (nxtIn?.visit_date) {
        const nxtIso = parseDateInput(nxtIn.visit_date, todayIso);
        if (nxtIso) endIso = prevIsoDay(nxtIso);
      } else {
        endIso = todayIso;
      }

      if (!startIso || !endIso) {
        return { ok: false, reason: "input", refusal: "Please provide valid treatment_block start_date and end_date." };
      }

      const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];
      const planRes = resolveBlockTreatmentPlan(patientPlans, {
        treatmentPlanId: blkIn.treatment_plan_id,
        anchorDateIso: startIso,
      });
      if (!planRes.ok) return { ok: false, reason: "other", refusal: planRes.refusal };
      const plan = planRes.plan;

      const sourceRes = blkIn.source_encounter_id
        ? resolveBlockSourceEncounter(simulatedEncounters, {
            sourceEncounterId: blkIn.source_encounter_id,
            startDateIso: startIso,
            planStartIso: dateKey(plan.startDate),
            planEndIso: dateKey(plan.endDate),
          })
        : currentReexamEnc
          ? ({ ok: true as const, encounter: currentReexamEnc })
          : resolveBlockSourceEncounter(simulatedEncounters, {
              startDateIso: startIso,
              planStartIso: dateKey(plan.startDate),
              planEndIso: dateKey(plan.endDate),
            });
      if (!sourceRes.ok) return { ok: false, reason: "other", refusal: sourceRes.refusal };
      const sourceEnc = sourceRes.encounter;

      const plannedMriReviews: PlannedMriReview[] = [];
      for (const mr of blkIn.mri_reviews ?? []) {
        const vUs = normalizeDateToUs(mr.visit_date, todayIso);
        const vIso = vUs ? parseDateInput(vUs, todayIso) : null;
        const mriRaw = (mr.mri_completed_date ?? mr.mri_date ?? "").trim();
        const mriUs = normalizeDateToUs(mriRaw, todayIso);
        if (!vUs || !vIso || !mriUs) {
          return {
            ok: false,
            reason: "input",
            refusal: `Invalid mri_reviews entry for visit_date "${mr.visit_date}". Provide valid visit_date and mri_completed_date (or mri_date).`,
          };
        }
        const regions = mr.regions?.length ? mr.regions : extractMriRegionsFromPatient(patient, mriUs);
        plannedMriReviews.push({
          visit_date_us: vUs,
          visit_date_iso: vIso,
          mri_completed_date_us: mriUs,
          regions,
          add_charge: mr.add_charge !== false,
          ...(mr.charge_code ? { charge_code: mr.charge_code } : {}),
          ...(mr.section ? { section: mr.section } : {}),
        });
      }

      const plannedXrayReviews: PlannedXrayReview[] = [];
      for (const xr of blkIn.xray_reviews ?? []) {
        const vUs = normalizeDateToUs(xr.visit_date, todayIso);
        const vIso = vUs ? parseDateInput(vUs, todayIso) : null;
        const xrayRaw = (xr.xray_completed_date ?? xr.xray_date ?? "").trim();
        const xrayUs = xrayRaw ? normalizeDateToUs(xrayRaw, todayIso) : "";
        if (!vUs || !vIso || (xrayRaw && !xrayUs)) {
          return {
            ok: false,
            reason: "input",
            refusal: 'Invalid xray_reviews entry for visit_date "' + xr.visit_date + '". Provide a valid visit_date (and, if given, a valid xray_completed_date or xray_date).',
          };
        }
        plannedXrayReviews.push({
          visit_date_us: vUs,
          visit_date_iso: vIso,
          xray_completed_date_us: xrayUs ?? "",
          regions: xr.regions?.length ? xr.regions : [],
          ...(xr.section ? { section: xr.section } : {}),
        });
      }

      const holdPick = resolveAdjustmentHold({
        request: blkIn,
        treatmentVisitDates: treatmentVisitDatesOf(simulatedEncounters, appointments),
        xrayReviewDates: [
          plannedXrayReviews.map((x) => x.visit_date_iso),
          asMriReferrals(patient.xray_referrals).map((r) => r.reportReviewedDate ?? ""),
        ],
      });
      if (!holdPick.ok) return { ok: false, reason: "input", refusal: holdPick.refusal };

      const blockPlan = planFinishBlock({
        adjustmentHold: holdPick.hold,
        patient,
        plan,
        allPatientPlans: patientPlans,
        sourceEncounter: sourceEnc,
        encounters: simulatedEncounters,
        appointments,
        macroLibrary: cfg.macroLibrary,
        billingLibrary: cfg.billingLibrary,
        priceSchedules: cfg.priceSchedules,
        tpSettings,
        todayIso,
        startDateIso: startIso,
        endDateIso: endIso,
        closeAndCheckout: blkIn.close_and_checkout !== false,
        includeFuture: blkIn.include_future === true,
      });

      if (blockPlan.shockwave_ems_conflicts.length) {
        return { ok: false, reason: "input", refusal: shockwaveEmsBlockRefusal(blockPlan.shockwave_ems_conflicts) };
      }

      payload.treatment_block = {
        start_date_iso: startIso,
        end_date_iso: endIso,
        source_encounter_id: sourceEnc.id,
        treatment_plan_id: plan.id,
        check_in_scheduled: blkIn.check_in_scheduled !== false,
        close_and_checkout: blkIn.close_and_checkout !== false,
        include_future: blkIn.include_future === true,
        adjustment_hold: holdPick.hold,
        mri_reviews: plannedMriReviews,
        xray_reviews: plannedXrayReviews,
      };

      preview.treatment_block = {
        start_date: toUsDateString(startIso),
        end_date: toUsDateString(endIso),
        source_encounter_id: sourceEnc.id,
        treatment_plan_id: plan.id,
        check_in_count: blockPlan.check_ins.length,
        visits_to_fill_count: blockPlan.visits.length,
        visits_to_fill_dates: blockPlan.visits.map((v) => v.date_us),
        ...(holdPick.hold
          ? { adjustment_hold: { rule: "TREAT-06", ...holdPick.hold, visits_without_adjustments: blockPlan.visits.filter((v) => isAdjustmentHeld(holdPick.hold, v.date_us)).map((v) => v.date_us) } }
          : {}),
        mri_reviews: plannedMriReviews.map((m) => ({
          visit_date: m.visit_date_us,
          mri_completed_date: m.mri_completed_date_us,
          regions: m.regions,
          add_charge: m.add_charge,
        })),
        ...(plannedXrayReviews.length
          ? {
              xray_reviews: plannedXrayReviews.map((x) => {
                const target = blockPlan.visits.find((v) => v.date_iso === x.visit_date_iso);
                const macro = findXrayReviewMacro(cfg.macroLibrary);
                const rendered = renderXrayReviewMacro({
                  library: cfg.macroLibrary,
                  xrayDateUs: x.xray_completed_date_us,
                  regions: x.regions,
                  renderContext: buildRenderContext(patient, x.visit_date_us),
                  dateContext: buildMacroDateContext(patient, x.visit_date_us),
                  existingSectionHtml: "",
                  existingMacroRuns: [],
                  sectionOverride: x.section,
                });
                return {
                  visit_date: x.visit_date_us,
                  xray_completed_date: rendered.xrayDateUs,
                  regions: rendered.regionsUsed,
                  button_name: macro.buttonName,
                  section: rendered.section,
                  rendered_text: rendered.plainText,
                  charge_added: false,
                  visit_in_block_fill: Boolean(target),
                };
              }),
            }
          : {}),
        close_and_checkout: blkIn.close_and_checkout !== false,
        skipped_count: blockPlan.skipped.length,
      };
    }

    // ---- Phase 3 Preview: next_reexam ----
    if (nxtIn) {
      const targetDateUs = nxtIn.visit_date ? normalizeDateToUs(nxtIn.visit_date, todayIso) : null;
      if (!nxtIn.encounter_id && !targetDateUs) {
        return { ok: false, reason: "input", refusal: "Provide next_reexam.visit_date or next_reexam.encounter_id." };
      }
      const targetEnc = nxtIn.encounter_id
        ? simulatedEncounters.find((e) => e.id === nxtIn.encounter_id) ?? null
        : targetDateUs
          ? simulatedEncounters.find((e) => dateKey(e.encounter_date) === dateKey(targetDateUs)) ?? null
          : null;
      if (targetEnc?.signed) {
        return {
          ok: false,
          reason: "conflict",
          refusal: `next_reexam on ${toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date} is already closed (signed).`,
        };
      }

      let resolvedDateUs = targetEnc ? (toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date) : (targetDateUs ?? "");
      let appointmentType = targetEnc?.appointment_type ?? "";
      let provider = targetEnc?.provider ?? "";
      let startTime = targetEnc?.start_time ?? "";

      if (!targetEnc) {
        const k = dateKey(resolvedDateUs);
        const appt = appointments.find((a) => dateKey(a.date) === k && a.status !== "Canceled" && a.status !== "No Show");
        if (!appt) {
          return {
            ok: false,
            reason: "other",
            refusal: `Could not find an encounter or scheduled appointment for next_reexam on ${resolvedDateUs}.`,
          };
        }
        resolvedDateUs = toUsDateString(appt.date) || resolvedDateUs;
        appointmentType = appt.appointment_type;
        provider = appt.provider;
        startTime = appt.start_time;
      }

      const explicitSourceId = (nxtIn.source_encounter_id ?? nxtIn.source ?? "").trim();
      const sourceEnc = explicitSourceId
        ? simulatedEncounters.find((e) => e.id === explicitSourceId) ?? null
        : currentReexamEnc ?? pickDefaultSourceEncounter(simulatedEncounters, resolvedDateUs, targetEnc?.id);
      if (!sourceEnc || !hasAnySoapText(sourceEnc)) {
        return {
          ok: false,
          reason: "other",
          refusal: `No prior exam encounter with SOAP notes was found before ${resolvedDateUs} to copy forward for next_reexam.`,
        };
      }

      const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];
      const protectPlan = hasActivePlanCoverage(patientPlans, resolvedDateUs);

      const previewCopy = copyForwardSoap({
        sourceSoap: sourceEnc.soap,
        sourceMacroRuns: sourceEnc.macro_runs,
        sourceAppointmentType: sourceEnc.appointment_type,
        targetSoap: targetEnc?.soap ?? { subjective: "", objective: "", assessment: "", plan: "" },
        targetMacroRuns: targetEnc?.macro_runs ?? [],
        targetAppointmentType: appointmentType,
        npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
        protectPlan,
        nowIso,
      });

      const targetKind = classifyVisitKind(appointmentType);
      if ((targetKind === "re_exam" || targetKind === "discharge") && previewCopy.nextSoap.objective) {
        previewCopy.nextSoap.objective = cleanInspectionLines(previewCopy.nextSoap.objective).html;
      }

      const sectionOverrides: ReexamSectionOverrides = {
        ...(nxtIn.assessment_macro ? { assessment_macro: nxtIn.assessment_macro } : {}),
        ...(nxtIn.assessment_regions ? { assessment_regions: nxtIn.assessment_regions } : {}),
        ...(nxtIn.assessment_text ? { assessment_text: nxtIn.assessment_text } : {}),
        ...(nxtIn.plan_macro ? { plan_macro: nxtIn.plan_macro } : {}),
        ...(nxtIn.plan_text ? { plan_text: nxtIn.plan_text } : {}),
      };
      const autoSections = applyReexamAssessmentAndPlanRules({
        soap: previewCopy.nextSoap,
        macroRuns: previewCopy.nextMacroRuns,
        targetAppointmentType: appointmentType,
        sourceAppointmentType: sourceEnc.appointment_type,
        visitDateUs: resolvedDateUs,
        patient,
        macroLibrary: cfg.macroLibrary,
        protectPlan,
        nowIso,
        overrides: sectionOverrides,
        priorEncounters: simulatedEncounters,
      });

      const examChargePreview = previewExamCharge({
        appointmentType,
        include: nxtIn.include_exam_charge !== false,
        canBill: caller.access.access("billing") === "edit",
        cfg,
        visitDateUs: resolvedDateUs,
        existingCharges: targetEnc?.charges ?? [],
        now,
      });

      const newEncounterId = targetEnc?.id ?? `enc-goat-${sha256(`${patient.id}:${resolvedDateUs}:${sourceEnc.id}`).slice(0, 12)}`;

      payload.next_reexam = {
        target_encounter_id: targetEnc?.id ?? null,
        new_encounter_id: newEncounterId,
        visit_date_us: resolvedDateUs,
        appointment_type: appointmentType,
        provider,
        start_time: startTime,
        source_encounter_id: sourceEnc.id,
        protect_plan: protectPlan,
        exam_charge: examChargePreview.charge,
        ...(Object.keys(sectionOverrides).length ? { section_overrides: sectionOverrides } : {}),
      };

      preview.next_reexam = {
        encounter_id: newEncounterId,
        visit_date: resolvedDateUs,
        appointment_type: appointmentType,
        will_create_new_encounter: !targetEnc,
        source_encounter_id: sourceEnc.id,
        source_date: toUsDateString(sourceEnc.encounter_date) || sourceEnc.encounter_date,
        assessment_auto_selected: autoSections.assessmentAutoSelected,
        plan_auto_selected: autoSections.planAutoSelected,
        exam_charge_preview: examChargePreview.preview,
        previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
        previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
        previous_orthopedic_tests: extractObjectiveOrthopedic(sourceEnc.soap.objective),
        macro_choices: buildMacroChoicesForExam(
          [
            { soap: previewCopy.nextSoap, macroRuns: previewCopy.nextMacroRuns },
            { soap: sourceEnc.soap, macroRuns: sourceEnc.macro_runs },
          ],
          cfg.macroLibrary,
          cfg.macroLibrarySource,
          { includeSubjectiveFallback: true },
        ),
      };
    }

    const confirm_token = mintConfirmToken(
      caller.confirmSecret,
      { k: "advance_report_phase", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    return {
      ok: true,
      recordId: patient.id,
      data: {
        saved: false,
        preview,
        confirm_token,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
        note: NOTHING_SENT,
      },
    };
  },
};

export const confirmAdvanceReportPhaseTool: ToolDef = {
  name: "goat_confirm_advance_report_phase",
  title: "Confirm Report Phase Handoff",
  area: "patients",
  kind: "confirm",
  description:
    "Confirm and execute a previewed goat_advance_report_phase handoff (Re-Exam update+close -> Treatment Block fill + X-Ray / MRI reviews BEFORE close + close/checkout -> Next Re-Exam copy-forward with macro_choices). Returns full saved summary so zero extra read-backs are needed.",
  input: z.object({
    confirm_token: z.string().trim().min(10).max(16000),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const denied = finishBlockGate(caller);
    if (denied) return { ok: false, reason: denied.reason === "off" ? "other" : denied.reason, refusal: denied.message };

    const token = str((rawArgs as Record<string, unknown>).confirm_token);
    const opened = openConfirmToken<AdvanceReportPhasePayload>(
      caller.confirmSecret,
      token,
      { k: "advance_report_phase", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) {
      return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
    }
    const p = opened.claims.p;

    const readChart = () => caller.encounters.encountersForPatient(caller.workspaceId, p.patient_id);
    const readAppts = () => caller.reader.appointments(caller.workspaceId, { patientIds: [p.patient_id] });
    // With no current_reexam to save first, the chart can be read along with everything else.
    const [patient, cfg, earlyChart, earlyAppts] = await Promise.all([
      loadPatientById(caller, p.patient_id),
      loadOfficeReportConfig(caller),
      !p.current_reexam && (p.treatment_block || p.next_reexam) ? readChart() : null,
      !p.current_reexam && p.treatment_block ? readAppts() : null,
    ]);
    if (!patient || !cfg) return { ok: false, reason: "error", refusal: CANT_READ };
    const tpSettings: TreatmentPlanSettings = cfg.treatmentPlanSettings;

    const todayIso = isoDateInZone(now, caller.timezone);
    const nowIso = now.toISOString();
    const result: Record<string, unknown> = {
      saved: true,
      patient: { id: patient.id, name: p.patient_name },
    };

    // TREAT-09: refuse before any phase writes, in case the plan changed since the preview.
    if (p.treatment_block) {
      const tb = p.treatment_block;
      const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];
      const plan = patientPlans.find((tp) => tp.id === tb.treatment_plan_id);
      const macroById = new Map(cfg.macroLibrary.templates.map((t) => [t.id, t]));
      const anyConflict = patientPlans.some((tp) =>
        Object.values(tp.days ?? {}).some((regions) => findShockwaveEmsConflict(regions ?? [], (id) => macroById.get(id))),
      );
      if (plan && anyConflict) {
        const [encRes, apptRes] = await Promise.all([earlyChart ?? readChart(), earlyAppts ?? readAppts()]);
        if (!encRes.ok || !apptRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
        const encounters = sortEncountersChrono(encRes.data);
        const sourceEnc = encounters.find((e) => e.id === tb.source_encounter_id);
        if (sourceEnc) {
          const check = planFinishBlock({
            adjustmentHold: tb.adjustment_hold,
            patient,
            plan,
            allPatientPlans: patientPlans,
            sourceEncounter: sourceEnc,
            encounters,
            appointments: apptRes.data,
            macroLibrary: cfg.macroLibrary,
            billingLibrary: cfg.billingLibrary,
            priceSchedules: cfg.priceSchedules,
            tpSettings,
            todayIso,
            startDateIso: tb.start_date_iso,
            endDateIso: tb.end_date_iso,
            closeAndCheckout: tb.close_and_checkout,
            includeFuture: tb.include_future,
          });
          if (check.shockwave_ems_conflicts.length) {
            return { ok: false, reason: "conflict", refusal: shockwaveEmsBlockRefusal(check.shockwave_ems_conflicts) };
          }
        }
      }
    }

    // ---- Phase 1 Confirm: current_reexam ----
    if (p.current_reexam) {
      const cr = p.current_reexam;
      let savedObjHtml = "";
      let romChanged = 0;
      let muscChanged = 0;
      let orthoChanged = 0;
      let promptChanged = 0;
      let updatedOk = false;

      for (let attempt = 0; attempt < 3; attempt++) {
        const encRes = await caller.encounters.encounterById(caller.workspaceId, cr.encounter_id);
        if (!encRes.ok || !encRes.data) return { ok: false, reason: "error", refusal: CANT_READ };
        const enc = encRes.data;
        if (enc.signed) {
          savedObjHtml = enc.soap.objective ?? "";
          updatedOk = true;
          break;
        }
        const edited = applyReexamEditsToEncounter({
          enc,
          romUpdates: cr.rom_updates,
          muscUpdates: cr.musculature_updates,
          orthoUpdates: cr.orthopedic_updates,
          promptUpdates: cr.prompt_updates,
          macroLibrary: cfg.macroLibrary,
        });
        const upd = await caller.encounters.updateEncounter(caller.workspaceId, enc.id, enc.updated_at, {
          soap: edited.nextSoap,
          macro_runs: edited.nextMacroRuns,
          updated_at_record: nowIso,
        });
        if (upd.ok) {
          savedObjHtml = edited.nextSoap.objective ?? "";
          romChanged = edited.romChanged;
          muscChanged = edited.muscChanged;
          orthoChanged = edited.orthoChanged;
          promptChanged = edited.promptChanged;
          updatedOk = true;
          break;
        }
        if (!upd.conflict) {
          return { ok: false, reason: "error", refusal: `Could not save current_reexam (${upd.error}).` };
        }
      }
      if (!updatedOk) {
        return { ok: false, reason: "conflict", refusal: "Someone else updated current_reexam concurrently. Please preview again." };
      }

      let closedOk = false;
      if (cr.close_and_checkout) {
        const closeRes = await executeCloseAndCheckoutTarget(
          caller,
          {
            encounter_id: cr.encounter_id,
            patient_id: patient.id,
            date_us: cr.visit_date_us,
            appointment_id: cr.appointment_id,
            action: "close_and_checkout",
          },
          nowIso,
        );
        if (closeRes.status === "blocked_missing_charges") {
          return { ok: false, reason: "conflict", refusal: `Blocked closing current_reexam: ${closeRes.reason}` };
        }
        closedOk = closeRes.status === "ok" && closeRes.encounter_closed;
      }

      result.current_reexam = {
        encounter_id: cr.encounter_id,
        visit_date: cr.visit_date_us,
        rom_changed: romChanged,
        musculature_changed: muscChanged,
        orthopedic_changed: orthoChanged,
        prompt_changed: promptChanged,
        saved_rom_by_side: groupRomBySide(extractObjectiveRom(savedObjHtml)),
        closed_and_checked_out: closedOk,
      };
    }

    // ---- Phase 2 Confirm: treatment_block (+ MRI reviews BEFORE close) ----
    if (p.treatment_block) {
      const tb = p.treatment_block;
      const [encRes, apptRes] = await Promise.all([earlyChart ?? readChart(), earlyAppts ?? readAppts()]);
      if (!encRes.ok || !apptRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };

      const encounters = sortEncountersChrono(encRes.data);
      const sourceEnc = encounters.find((e) => e.id === tb.source_encounter_id);
      if (!sourceEnc) {
        return { ok: false, reason: "other", refusal: "Source encounter for treatment_block no longer exists." };
      }

      const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];
      const plan: TreatmentPlan | null = patientPlans.find((tp) => tp.id === tb.treatment_plan_id) ?? null;
      if (!plan) {
        return { ok: false, reason: "other", refusal: "Treatment Plan for treatment_block no longer exists." };
      }
      const plansForCoverage = [plan, ...patientPlans.filter((tp) => tp.id !== plan.id)];
      const macroLibraryById = new Map(cfg.macroLibrary.templates.map((t) => [t.id, t]));

      const blockPlan = planFinishBlock({
        adjustmentHold: tb.adjustment_hold,
        patient,
        plan,
        allPatientPlans: patientPlans,
        sourceEncounter: sourceEnc,
        encounters,
        appointments: apptRes.data,
        macroLibrary: cfg.macroLibrary,
        billingLibrary: cfg.billingLibrary,
        priceSchedules: cfg.priceSchedules,
        tpSettings,
        todayIso,
        startDateIso: tb.start_date_iso,
        endDateIso: tb.end_date_iso,
        closeAndCheckout: tb.close_and_checkout,
        includeFuture: tb.include_future,
      });

      if (blockPlan.shockwave_ems_conflicts.length) {
        return { ok: false, reason: "conflict", refusal: shockwaveEmsBlockRefusal(blockPlan.shockwave_ems_conflicts) };
      }

      // Step 2a: Check In scheduled visits (runs alongside the fill below)
      const checkIns = tb.check_in_scheduled
        ? mapLimit(blockPlan.check_ins, 6, (c) =>
            caller.appointmentStatus.checkInScheduledAppointment(caller.workspaceId, patient.id, c.appointment_id),
          )
        : Promise.resolve([]);

      // Step 2b: Fill visits + apply any matching X-Ray / MRI reviews BEFORE closing
      const mriByDate = new Map(tb.mri_reviews.map((m) => [m.visit_date_iso, m]));
      const xrayByDate = new Map((tb.xray_reviews ?? []).map((x) => [x.visit_date_iso, x]));
      const knownForDecomp = encounters.map((e) => ({
        patientId: patient.id,
        encounterDate: toUsDateString(e.encounter_date) || e.encounter_date,
      }));
      const filledVisits: Array<{
        encounter_id: string;
        appointment_id: string | null;
        date_us: string;
        objective_html: string;
      }> = [];
      const mriReviewsApplied: Array<{
        visit_date: string;
        encounter_id: string;
        mri_completed_date: string;
        mri_line: string;
        charge_added: boolean;
      }> = [];
      const xrayReviewsApplied: Array<{
        visit_date: string;
        encounter_id: string;
        xray_completed_date: string;
        xray_line: string;
        section: EncounterSection;
        charge_added: false;
        already_applied: boolean;
      }> = [];

      const applyMriToDraft = (input: {
        soap: Record<EncounterSection, string>;
        macroRuns: EncounterMacroRunRecord[];
        charges: EncounterChargeEntry[];
        appointmentType: string;
        visitDateUs: string;
        mri: PlannedMriReview;
      }) => {
        const defaultSection = findMriReviewedMacro(cfg.macroLibrary).section;
        const targetSection = input.mri.section ?? defaultSection;
        const currentSectionHtml = input.soap[targetSection] ?? "";
        const macroRes = renderMriReviewedMacro({
          library: cfg.macroLibrary,
          mriDateUs: input.mri.mri_completed_date_us,
          regions: input.mri.regions,
          renderContext: buildRenderContext(patient, input.visitDateUs),
          dateContext: buildMacroDateContext(patient, input.visitDateUs),
          existingSectionHtml: currentSectionHtml,
          existingMacroRuns: input.macroRuns,
          sectionOverride: input.mri.section,
        });
        const nextMacroRuns = [...input.macroRuns];
        if (!macroRes.alreadyApplied) {
          input.soap[macroRes.section] = currentSectionHtml.trim()
            ? `${currentSectionHtml.trim()}\n${macroRes.html}`
            : macroRes.html;
          nextMacroRuns.push({
            id: macroRes.runId,
            section: macroRes.section,
            macroId: macroRes.macroId,
            macroName: macroRes.buttonName,
            body: macroRes.html,
            answers: macroRes.answers,
            generatedText: macroRes.html,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        const nextCharges = [...input.charges];
        let chargeAdded = false;
        if (input.mri.add_charge && !mriEvaluationSkipReason(input.appointmentType, input.charges)) {
          const chRes = resolveMriEvaluationCharge({
            billingLibrary: cfg.billingLibrary,
            priceSchedules: cfg.priceSchedules,
            serviceDateUs: input.visitDateUs,
            existingCharges: input.charges,
            chargeCodeOverride: input.mri.charge_code,
            now,
          });
          if (chRes.found && !chRes.alreadyPresent) {
            nextCharges.push({ ...buildChargeEntry(chRes), id: createEncounterChargeId() });
            chargeAdded = true;
          }
        }
        return {
          soap: input.soap,
          macroRuns: nextMacroRuns,
          charges: nextCharges,
          mriLine: macroRes.plainText,
          chargeAdded,
        };
      };

      // X-Ray review day: ONLY the office's X-Ray Review macro; never a charge.
      const applyXrayToDraft = (input: {
        soap: Record<EncounterSection, string>;
        macroRuns: EncounterMacroRunRecord[];
        visitDateUs: string;
        xray: PlannedXrayReview;
      }) => {
        const defaultSection = findXrayReviewMacro(cfg.macroLibrary).section;
        const targetSection = input.xray.section ?? defaultSection;
        const currentSectionHtml = input.soap[targetSection] ?? "";
        const macroRes = renderXrayReviewMacro({
          library: cfg.macroLibrary,
          xrayDateUs: input.xray.xray_completed_date_us,
          regions: input.xray.regions,
          renderContext: buildRenderContext(patient, input.visitDateUs),
          dateContext: buildMacroDateContext(patient, input.visitDateUs),
          existingSectionHtml: currentSectionHtml,
          existingMacroRuns: input.macroRuns,
          sectionOverride: input.xray.section,
        });
        const nextMacroRuns = [...input.macroRuns];
        if (!macroRes.alreadyApplied) {
          input.soap[macroRes.section] = currentSectionHtml.trim()
            ? currentSectionHtml.trim() + "\n" + macroRes.html
            : macroRes.html;
          nextMacroRuns.push({
            id: macroRes.runId,
            section: macroRes.section,
            macroId: macroRes.macroId,
            macroName: macroRes.buttonName,
            body: macroRes.html,
            answers: macroRes.answers,
            generatedText: macroRes.html,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        return {
          macroRuns: nextMacroRuns,
          section: macroRes.section,
          xrayLine: macroRes.plainText,
          xrayDateUs: macroRes.xrayDateUs,
          alreadyApplied: macroRes.alreadyApplied,
        };
      };

      // Draft every visit in order, then save them a few at a time.
      type FillMeta = {
        appointment_id: string | null;
        date_us: string;
        objective_html: string;
        xray: (typeof xrayReviewsApplied)[number] | null;
        mri: (typeof mriReviewsApplied)[number] | null;
      };
      const jobs: BlockWriteJob<FillMeta>[] = [];
      for (const v of blockPlan.visits) {
        const held = isAdjustmentHeld(tb.adjustment_hold, v.date_us);
        if (held) noteAdjustmentHeld();
        const coverage = resolvePlanCoverageForDate(plansForCoverage, v.date_us);
        if (!coverage) continue;
        const mriForDate = mriByDate.get(v.date_iso);
        const xrayForDate = xrayByDate.get(v.date_iso);
        const metaFor = (
          encounterId: string,
          objectiveHtml: string,
          xrayApplied: ReturnType<typeof applyXrayToDraft> | null,
          mriLine: string,
          mriChargeAdded: boolean,
        ): FillMeta => ({
          appointment_id: v.appointment_id,
          date_us: v.date_us,
          objective_html: objectiveHtml,
          xray:
            xrayForDate && xrayApplied
              ? {
                  visit_date: v.date_us,
                  encounter_id: encounterId,
                  xray_completed_date: xrayApplied.xrayDateUs,
                  xray_line: xrayApplied.xrayLine,
                  section: xrayApplied.section,
                  charge_added: false,
                  already_applied: xrayApplied.alreadyApplied,
                }
              : null,
          mri: mriForDate
            ? {
                visit_date: v.date_us,
                encounter_id: encounterId,
                mri_completed_date: mriForDate.mri_completed_date_us,
                mri_line: mriLine,
                charge_added: mriChargeAdded,
              }
            : null,
        });

        if (v.action === "create") {
          jobs.push({
            kind: "create",
            dateUs: v.date_us,
            plan: coverage.plan,
            draft: (decompIndex) => {
              const copied = copySourceSoaSections(sourceEnc.soap, sourceEnc.macro_runs, {
                sourceAppointmentType: sourceEnc.appointment_type,
                targetAppointmentType: v.appointment_type,
                npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
                macroLibrary: cfg.macroLibrary,
              });
              applyMriSentAssessment(copied, { patient, visitDateUs: v.date_us, targetAppointmentType: v.appointment_type, macroLibrary: cfg.macroLibrary });
              const snippets = buildPlanSnippetsFromCoverage({
                coverage,
                macroLibrary: cfg.macroLibrary,
                macroLibraryById,
                context: buildRenderContext(patient, v.date_us),
                decompVisitIndex: decompIndex(),
                holdAdjustments: held,
                pairWithCmt: true,
              });
              const { planHtml, planMacroRuns } = appendPlanSnippetsToSoap(snippets);
              const nextSoap: Record<EncounterSection, string> = {
                subjective: copied.soap.subjective,
                objective: copied.soap.objective,
                assessment: copied.soap.assessment,
                plan: planHtml,
              };
              let nextMacroRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...planMacroRuns];
              let charges: EncounterChargeEntry[] = reconcileLinkedChargesPure({
                existingCharges: [],
                macroRuns: nextMacroRuns,
                macroLibraryById,
                visitDateUs: v.date_us,
                priceSchedules: cfg.priceSchedules,
                billingLibrary: cfg.billingLibrary,
              }).charges;

              if (held) charges = stripAdjustmentCharges(charges);

              let xrayApplied: ReturnType<typeof applyXrayToDraft> | null = null;
              if (xrayForDate) {
                xrayApplied = applyXrayToDraft({
                  soap: nextSoap,
                  macroRuns: nextMacroRuns,
                  visitDateUs: v.date_us,
                  xray: xrayForDate,
                });
                nextMacroRuns = xrayApplied.macroRuns;
              }

              let mriLine = "";
              let mriChargeAdded = false;
              if (mriForDate) {
                const mriRes = applyMriToDraft({
                  soap: nextSoap,
                  macroRuns: nextMacroRuns,
                  charges,
                  appointmentType: v.appointment_type,
                  visitDateUs: v.date_us,
                  mri: mriForDate,
                });
                nextMacroRuns = mriRes.macroRuns;
                charges = mriRes.charges;
                mriLine = mriRes.mriLine;
                mriChargeAdded = mriRes.chargeAdded;
              }

              const row: EncounterInsertRow = {
                id: `enc-goat-${sha256(`${patient.id}:${v.date_us}:${v.appointment_id}`).slice(0, 12)}`,
                workspace_id: caller.workspaceId,
                patient_id: patient.id,
                patient_name: patient.full_name,
                provider: v.provider || sourceEnc.provider,
                appointment_type: v.appointment_type,
                encounter_date: v.date_us,
                start_time: v.start_time,
                soap: nextSoap,
                macro_runs: nextMacroRuns,
                diagnoses: [...sourceEnc.diagnoses],
                charges,
                signed: false,
                signed_at: "",
                created_at_record: nowIso,
                updated_at_record: nowIso,
              };
              return { row, meta: metaFor(row.id, nextSoap.objective ?? "", xrayApplied, mriLine, mriChargeAdded) };
            },
          });
        } else if (v.existing_encounter_id) {
          jobs.push({
            kind: "update",
            dateUs: v.date_us,
            plan: coverage.plan,
            encounterId: v.existing_encounter_id,
            draft: (enc, decompIndex) => {
              const copied = copySourceSoaSections(sourceEnc.soap, sourceEnc.macro_runs, {
                sourceAppointmentType: sourceEnc.appointment_type,
                targetAppointmentType: enc.appointment_type,
                npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
                macroLibrary: cfg.macroLibrary,
              });
              applyMriSentAssessment(copied, { patient, visitDateUs: v.date_us, targetAppointmentType: enc.appointment_type, macroLibrary: cfg.macroLibrary });
              const existingPlanEmpty = !(enc.soap.plan ?? "").trim();
              const existingChargeGuard = assessEncounterCharges(enc.charges);
              const applyPlan = (held && hasAdjustment(enc)) || existingPlanEmpty || !existingChargeGuard.hasValidCharges || tpSettings.planOverridesSalt;

              let nextPlanHtml = enc.soap.plan;
              let nextPlanRuns = enc.macro_runs.filter((r) => r.section === "plan");
              if (applyPlan) {
                const snippets = buildPlanSnippetsFromCoverage({
                  coverage,
                  macroLibrary: cfg.macroLibrary,
                  macroLibraryById,
                  context: buildRenderContext(patient, v.date_us),
                  decompVisitIndex: decompIndex(),
                  holdAdjustments: held,
                  pairWithCmt: true,
                });
                const built = appendPlanSnippetsToSoap(snippets);
                nextPlanHtml = built.planHtml;
                nextPlanRuns = built.planMacroRuns;
              }

              const nextSoap: Record<EncounterSection, string> = {
                subjective: copied.soap.subjective,
                objective: copied.soap.objective,
                assessment: copied.soap.assessment,
                plan: nextPlanHtml,
              };
              let nextMacroRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...nextPlanRuns];
              let charges: EncounterChargeEntry[] = reconcileLinkedChargesPure({
                existingCharges: enc.charges,
                macroRuns: nextMacroRuns,
                macroLibraryById,
                visitDateUs: v.date_us,
                priceSchedules: cfg.priceSchedules,
                billingLibrary: cfg.billingLibrary,
              }).charges;

              if (held) charges = stripAdjustmentCharges(charges);

              let xrayApplied: ReturnType<typeof applyXrayToDraft> | null = null;
              if (xrayForDate) {
                xrayApplied = applyXrayToDraft({
                  soap: nextSoap,
                  macroRuns: nextMacroRuns,
                  visitDateUs: v.date_us,
                  xray: xrayForDate,
                });
                nextMacroRuns = xrayApplied.macroRuns;
              }

              let mriLine = "";
              let mriChargeAdded = false;
              if (mriForDate) {
                const mriRes = applyMriToDraft({
                  soap: nextSoap,
                  macroRuns: nextMacroRuns,
                  charges,
                  appointmentType: enc.appointment_type,
                  visitDateUs: v.date_us,
                  mri: mriForDate,
                });
                nextMacroRuns = mriRes.macroRuns;
                charges = mriRes.charges;
                mriLine = mriRes.mriLine;
                mriChargeAdded = mriRes.chargeAdded;
              }

              return {
                patch: { soap: nextSoap, macro_runs: nextMacroRuns, charges },
                meta: metaFor(enc.id, nextSoap.objective ?? "", xrayApplied, mriLine, mriChargeAdded),
              };
            },
          });
        }
      }

      const [checkInRes, filled] = await Promise.all([
        checkIns,
        writeBlockVisits({
          caller,
          patientId: patient.id,
          jobs,
          known: knownForDecomp,
          chart: encounters,
          nowIso,
        }),
      ]);
      const checkedInCount = checkInRes.filter((r) => r.ok).length;
      for (const res of filled.results) {
        if (!res.ok) continue;
        const { xray, mri, ...visit } = res.meta;
        filledVisits.push({ encounter_id: res.encounterId, ...visit });
        if (xray) xrayReviewsApplied.push(xray);
        if (mri) mriReviewsApplied.push(mri);
      }

      // Step 2c: Close & Check Out block visits in parallel
      let closedBlockCount = 0;
      const blockedMissingCharges: Array<{ encounter_id: string; date_us: string; reason: string }> = [];
      if (tb.close_and_checkout) {
        const closeResults = await closeBlockVisits(caller, patient.id, filledVisits, nowIso);
        for (const r of closeResults) {
          if (r.status === "ok" && r.encounter_closed) closedBlockCount++;
          else if (r.status === "blocked_missing_charges") {
            blockedMissingCharges.push({ encounter_id: r.encounter_id, date_us: r.date_us, reason: r.reason });
          }
        }
      }

      const headingSet = new Set<string>();
      for (const fv of filledVisits) {
        for (const h of extractObjectiveHeadings(fv.objective_html)) headingSet.add(h);
      }

      result.treatment_block = {
        checked_in_count: checkedInCount,
        filled_count: filledVisits.length,
        closed_and_checked_out_count: closedBlockCount,
        blocked_missing_charges: blockedMissingCharges,
        skipped_count: blockPlan.skipped.length,
        daily_note_objective_headings: [...headingSet],
        mri_reviews_applied: mriReviewsApplied,
        ...(filled.warnings.length ? { warnings: filled.warnings } : {}),
        ...(xrayByDate.size
          ? {
              xray_reviews_applied: xrayReviewsApplied,
              xray_reviews_not_applied: [...xrayByDate.values()]
                .filter((x) => !xrayReviewsApplied.some((a) => a.visit_date === x.visit_date_us))
                .map((x) => ({
                  visit_date: x.visit_date_us,
                  reason: "No block visit was filled on this date (skipped, outside the block, or no plan coverage).",
                })),
            }
          : {}),
      };
    }

    // ---- Phase 3 Confirm: next_reexam ----
    if (p.next_reexam) {
      const nr = p.next_reexam;
      // Re-read if the block just saved anything.
      const encRes = (!p.treatment_block && earlyChart) || (await readChart());
      if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const encounters = sortEncountersChrono(encRes.data);
      const sourceEnc = encounters.find((e) => e.id === nr.source_encounter_id);
      if (!sourceEnc) {
        return { ok: false, reason: "other", refusal: "Source encounter for next_reexam no longer exists." };
      }
      const initialExam = encounters.find((e) => classifyVisitKind(e.appointment_type) === "initial_exam") ?? null;
      const initialOrtho = initialExam ? extractObjectiveOrthopedic(initialExam.soap.objective) : [];
      const prevOrtho = initialExam
        ? filterOrthopedicToInitial(extractObjectiveOrthopedic(sourceEnc.soap.objective), initialOrtho)
        : extractObjectiveOrthopedic(sourceEnc.soap.objective);

      const targetEnc = nr.target_encounter_id
        ? encounters.find((e) => e.id === nr.target_encounter_id) ?? null
        : encounters.find((e) => dateKey(e.encounter_date) === dateKey(nr.visit_date_us)) ?? null;

      let savedNextSoap: Record<EncounterSection, string> | null = null;
      let savedNextMacroRuns: EncounterMacroRunRecord[] = [];
      let autoSelected: { assessmentAutoSelected: string | null; planAutoSelected: string | null } = {
        assessmentAutoSelected: null,
        planAutoSelected: null,
      };
      let examChargeAdded: EncounterChargeEntry | null = null;
      let finalEncounterId = targetEnc?.id ?? nr.new_encounter_id;
      let createdNew = false;

      if (!targetEnc) {
        const copied = copyForwardSoap({
          sourceSoap: sourceEnc.soap,
          sourceMacroRuns: sourceEnc.macro_runs,
          sourceAppointmentType: sourceEnc.appointment_type,
          targetSoap: { subjective: "", objective: "", assessment: "", plan: "" },
          targetMacroRuns: [],
          targetAppointmentType: nr.appointment_type,
          npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
          protectPlan: nr.protect_plan,
          nowIso,
        });
        applyReexamObjectiveCleanup(copied.nextSoap, nr.appointment_type);
        autoSelected = applyReexamAssessmentAndPlanRules({
          soap: copied.nextSoap,
          macroRuns: copied.nextMacroRuns,
          targetAppointmentType: nr.appointment_type,
          sourceAppointmentType: sourceEnc.appointment_type,
          visitDateUs: nr.visit_date_us,
          patient,
          macroLibrary: cfg.macroLibrary,
          protectPlan: nr.protect_plan,
          nowIso,
          overrides: nr.section_overrides,
          priorEncounters: encounters,
        });
        examChargeAdded = nr.exam_charge ?? null;
        const row: EncounterInsertRow = {
          id: nr.new_encounter_id,
          workspace_id: caller.workspaceId,
          patient_id: patient.id,
          patient_name: patient.full_name,
          provider: nr.provider,
          appointment_type: nr.appointment_type,
          encounter_date: nr.visit_date_us,
          start_time: nr.start_time,
          soap: copied.nextSoap,
          macro_runs: copied.nextMacroRuns,
          diagnoses: [...sourceEnc.diagnoses],
          charges: examChargeAdded ? [examChargeAdded] : [],
          signed: false,
          signed_at: "",
          created_at_record: nowIso,
          updated_at_record: nowIso,
        };
        const ins = await caller.encounters.insertEncounter(row);
        if (!ins.ok && !ins.conflict) {
          return { ok: false, reason: "error", refusal: `Could not create next_reexam (${ins.error}).` };
        }
        savedNextSoap = copied.nextSoap;
        savedNextMacroRuns = copied.nextMacroRuns;
        createdNew = true;
      } else {
        const copied = copyForwardSoap({
          sourceSoap: sourceEnc.soap,
          sourceMacroRuns: sourceEnc.macro_runs,
          sourceAppointmentType: sourceEnc.appointment_type,
          targetSoap: targetEnc.soap,
          targetMacroRuns: targetEnc.macro_runs,
          targetAppointmentType: targetEnc.appointment_type,
          npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
          protectPlan: nr.protect_plan,
          nowIso,
        });
        applyReexamObjectiveCleanup(copied.nextSoap, targetEnc.appointment_type);
        autoSelected = applyReexamAssessmentAndPlanRules({
          soap: copied.nextSoap,
          macroRuns: copied.nextMacroRuns,
          targetAppointmentType: targetEnc.appointment_type,
          sourceAppointmentType: sourceEnc.appointment_type,
          visitDateUs: nr.visit_date_us,
          patient,
          macroLibrary: cfg.macroLibrary,
          protectPlan: nr.protect_plan,
          nowIso,
          overrides: nr.section_overrides,
          priorEncounters: encounters,
        });
        examChargeAdded =
          nr.exam_charge && !examChargeAlreadyOn(targetEnc.charges, nr.exam_charge) ? nr.exam_charge : null;
        const upd = await caller.encounters.updateEncounter(caller.workspaceId, targetEnc.id, targetEnc.updated_at, {
          soap: copied.nextSoap,
          macro_runs: copied.nextMacroRuns,
          ...(examChargeAdded ? { charges: [...targetEnc.charges, examChargeAdded] } : {}),
          updated_at_record: nowIso,
        });
        if (!upd.ok) {
          return { ok: false, reason: "error", refusal: `Could not update next_reexam (${upd.error}).` };
        }
        savedNextSoap = copied.nextSoap;
        savedNextMacroRuns = copied.nextMacroRuns;
        finalEncounterId = targetEnc.id;
      }

      result.next_reexam = {
        encounter_id: finalEncounterId,
        visit_date: nr.visit_date_us,
        created_new_encounter: createdNew,
        source_encounter_id: sourceEnc.id,
        source_date: toUsDateString(sourceEnc.encounter_date) || sourceEnc.encounter_date,
        assessment_auto_selected: autoSelected.assessmentAutoSelected,
        plan_auto_selected: autoSelected.planAutoSelected,
        exam_charge_added: examChargeAdded,
        previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
        previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
        previous_orthopedic_tests: prevOrtho,
        macro_choices: buildMacroChoicesForExam(
          [
            ...(savedNextSoap ? [{ soap: savedNextSoap, macroRuns: savedNextMacroRuns }] : []),
            { soap: sourceEnc.soap, macroRuns: sourceEnc.macro_runs },
          ],
          cfg.macroLibrary,
          cfg.macroLibrarySource,
          { includeSubjectiveFallback: true },
        ),
      };
    }

    return {
      ok: true,
      recordId: patient.id,
      data: {
        ...result,
        note: NOTHING_SENT,
      },
    };
  },
};

export const ADVANCE_REPORT_PHASE_WRITE_TOOLS: ToolDef[] = [
  advanceReportPhaseTool,
  confirmAdvanceReportPhaseTool,
];
