/**
 * Exam evaluation charges for G.O.A.T.+ copy-forward (Re-Exam ->
 * "Established Patient Re-Evaluation", Discharge -> "Patient Discharge
 * Evaluation") and the E&M exam-charge detection used to keep the MRI
 * Evaluation charge off a visit that already carries an exam evaluation.
 *
 * Pure, zero I/O.
 */
import type { BillingMacroLibraryConfig, TreatmentMacro } from "@/lib/billing-macros";
import { classifyVisitKind } from "@/lib/encounter-copy-forward";
import type { EncounterChargeEntry } from "@/lib/encounter-notes";
import { priceFor, priceListLabelFor, type PriceScheduleConfig } from "@/lib/price-schedules";

export type ExamChargeKind = "re_exam" | "discharge";

const EM_EXAM_CODE = /^992(?:0[2-9]|1[0-5])$/;

export function isEmExamCode(code: string | null | undefined): boolean {
  return EM_EXAM_CODE.test((code ?? "").trim().toUpperCase().split(/[-\s]/)[0] ?? "");
}

/** An E&M exam evaluation charge: 99202-99215, or named Re-Evaluation / Discharge / Initial / New Patient Evaluation. */
export function isExamEvaluationCharge(charge: { name: string; procedureCode: string }): boolean {
  if (isEmExamCode(charge.procedureCode)) return true;
  const name = charge.name ?? "";
  if (/\bmri\b/i.test(name)) return false;
  return /re-?\s?evaluation|discharge\s+evaluation|initial\s+(?:exam|evaluation)|new\s+patient\s+(?:exam|evaluation)|examination/i.test(name);
}

export function findExamEvaluationCharge(
  charges: readonly EncounterChargeEntry[],
): EncounterChargeEntry | null {
  return charges.find((c) => isExamEvaluationCharge(c)) ?? null;
}

export function findExamEvaluationTreatment(
  library: BillingMacroLibraryConfig,
  kind: ExamChargeKind,
): TreatmentMacro | null {
  const active = library.treatments.filter((t) => t.active);
  if (kind === "discharge") {
    return (
      active.find((t) => /discharge/i.test(t.name) && /eval/i.test(t.name)) ??
      active.find((t) => /discharge/i.test(t.name)) ??
      null
    );
  }
  return (
    active.find((t) => /re-?\s?evaluation/i.test(t.name) && !/discharge/i.test(t.name)) ??
    active.find((t) => /re-?\s?exam/i.test(t.name)) ??
    null
  );
}

export interface ResolvedExamCharge {
  kind: ExamChargeKind;
  found: boolean;
  treatmentId?: string;
  name: string;
  procedureCode: string;
  unitPrice: number;
  units: number;
  serviceDateUs: string;
  priceListLabel: string;
  alreadyPresent: boolean;
  existing?: { name: string; procedureCode: string };
}

export function resolveExamEvaluationCharge(input: {
  kind: ExamChargeKind;
  billingLibrary: BillingMacroLibraryConfig;
  priceSchedules: PriceScheduleConfig;
  serviceDateUs: string;
  existingCharges: readonly EncounterChargeEntry[];
  now?: Date;
}): ResolvedExamCharge {
  const treatment = findExamEvaluationTreatment(input.billingLibrary, input.kind);
  const priceListLabel = priceListLabelFor(input.serviceDateUs, input.priceSchedules);
  const existing = findExamEvaluationCharge(input.existingCharges);
  if (!treatment) {
    return {
      kind: input.kind,
      found: false,
      name: "",
      procedureCode: "",
      unitPrice: 0,
      units: 1,
      serviceDateUs: input.serviceDateUs,
      priceListLabel,
      alreadyPresent: Boolean(existing),
      ...(existing ? { existing: { name: existing.name, procedureCode: existing.procedureCode } } : {}),
    };
  }
  const sameTreatment = input.existingCharges.find(
    (c) =>
      (c.treatmentMacroId && c.treatmentMacroId === treatment.id) ||
      c.name.trim().toLowerCase() === treatment.name.trim().toLowerCase(),
  );
  const dup = existing ?? sameTreatment ?? null;
  const unitPrice =
    priceFor(treatment.id, input.serviceDateUs, input.billingLibrary, input.priceSchedules, input.now) ??
    treatment.unitPrice;
  return {
    kind: input.kind,
    found: true,
    treatmentId: treatment.id,
    name: treatment.name,
    procedureCode: treatment.procedureCode,
    unitPrice,
    units: treatment.defaultUnits > 0 ? treatment.defaultUnits : 1,
    serviceDateUs: input.serviceDateUs,
    priceListLabel,
    alreadyPresent: Boolean(dup),
    ...(dup ? { existing: { name: dup.name, procedureCode: dup.procedureCode } } : {}),
  };
}

export function buildExamChargeEntry(resolved: ResolvedExamCharge, id: string): EncounterChargeEntry {
  return {
    id,
    ...(resolved.treatmentId ? { treatmentMacroId: resolved.treatmentId } : {}),
    name: resolved.name,
    procedureCode: resolved.procedureCode,
    unitPrice: resolved.unitPrice,
    units: resolved.units,
  };
}

export function examChargeKindForVisit(appointmentType: string | null | undefined): ExamChargeKind | null {
  const kind = classifyVisitKind(appointmentType ?? "");
  if (kind === "re_exam") return "re_exam";
  if (kind === "discharge") return "discharge";
  return null;
}

/**
 * Why the MRI Evaluation charge must be skipped on this encounter (exam visit
 * or an exam evaluation charge already present), or null when it may be added.
 */
export function mriEvaluationSkipReason(
  appointmentType: string | null | undefined,
  charges: readonly EncounterChargeEntry[],
): string | null {
  const kind = classifyVisitKind(appointmentType ?? "");
  const exam = findExamEvaluationCharge(charges);
  const label =
    kind === "re_exam" ? "a Re-Exam" : kind === "discharge" ? "a Discharge / Final Exam" : kind === "initial_exam" ? "an Initial Exam" : null;
  if (label) {
    const keep = exam
      ? `keeping the ${exam.name} charge only`
      : kind === "re_exam"
        ? "keeping the Re-Evaluation charge only"
        : kind === "discharge"
          ? "keeping the Discharge Evaluation charge only"
          : "keeping the Initial Exam evaluation charge only";
    return `Skipped MRI Evaluation charge because this visit is ${label} (${keep})`;
  }
  if (exam) {
    return `Skipped MRI Evaluation charge because this visit already has an exam evaluation charge (${exam.name}${exam.procedureCode ? " " + exam.procedureCode : ""}), so two exams are never billed on one date`;
  }
  return null;
}
