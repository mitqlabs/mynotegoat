/**
 * EXAM-01: the visit dated on an MRI Sent date gets the office's MRI Necessary
 * macro, even when it is a regular visit inside a treatment block
 * (Mike: "it can be any date"). Exams are handled by the re-exam rules.
 */
import { classifyVisitKind } from "@/lib/encounter-copy-forward";
import type { EncounterMacroRunRecord } from "@/lib/encounter-notes";
import type { MacroLibraryConfig } from "@/lib/macro-templates";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { asMriReferrals, renderOfficeMacroForSection } from "@/lib/mcp/tools/report-fast-path-tools";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { toUsDateString } from "@/lib/price-schedules";

export function applyMriSentAssessment(
  copied: { soap: { assessment: string }; macroRuns: EncounterMacroRunRecord[] },
  input: { patient: PatientRowLite; visitDateUs: string; targetAppointmentType: string; macroLibrary: MacroLibraryConfig; nowIso?: string },
): boolean {
  if (classifyVisitKind(input.targetAppointmentType) !== "regular_visit") return false;
  const day = toUsDateString(input.visitDateUs);
  if (!day) return false;
  const sent = asMriReferrals(input.patient.mri_referrals).filter((r) => r.sentDate && toUsDateString(r.sentDate) === day);
  if (!sent.length) return false;
  const template = (input.macroLibrary.templates ?? []).find(
    (t) => t.active !== false && t.section === "assessment" && /^mri(?:'s)?\s+necessary$/i.test(t.buttonName.trim()),
  );
  if (!template) return false;
  const rendered = renderOfficeMacroForSection({
    template,
    section: "assessment",
    patient: input.patient,
    visitDateUs: day,
    regions: [...new Set(sent.flatMap((r) => r.regions ?? []).filter(Boolean))],
    nowIso: input.nowIso ?? new Date().toISOString(),
  });
  copied.soap.assessment = rendered.html;
  for (let i = copied.macroRuns.length - 1; i >= 0; i--) {
    if (copied.macroRuns[i].section === "assessment") copied.macroRuns.splice(i, 1);
  }
  copied.macroRuns.push(rendered.run);
  noteTitsRule("EXAM-01");
  return true;
}
