/**
 * Compact billing summary added to patient/case lookups, so a discharge or
 * case-status answer can include billing in one go.
 * Uses the SAME calculation as goat_billing_for_patient (patientMoney, the
 * patient page's rule) and the same visibility rule (canSeeMoney). Read-only.
 */
import type { McpCaller } from "@/lib/mcp/session";
import type { EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { loadKv } from "@/lib/mcp/data";
import { KEYS, dollars, encounterChargeTotal, normalizeBilling, patientMoney } from "@/lib/mcp/records";
import { MONEY_HIDDEN, canSeeMoney } from "@/lib/mcp/tools/case-context";
import { usDate } from "@/lib/mcp/tools/shared";

/** Already-loaded pieces a caller can hand in, so the same rows aren't read twice. */
export interface BillingPreloaded {
  /** The billing workspace_kv rows (must include KEYS.billing). */
  kv?: Map<string, unknown>;
  /** This patient's encounter rows (charges are read; note text is never needed). */
  encounters?: EncounterRowLite[];
}

export async function billingSummaryFor(caller: McpCaller, p: PatientRowLite, pre: BillingPreloaded = {}): Promise<Record<string, unknown>> {
  if (!canSeeMoney(caller)) return { available: false, why: MONEY_HIDDEN };
  const [kv, enc] = await Promise.all([
    pre.kv ? Promise.resolve(pre.kv) : loadKv(caller, [KEYS.billing]),
    pre.encounters ? Promise.resolve({ ok: true as const, data: pre.encounters }) : caller.reader.encounters(caller.workspaceId, { patientIds: [p.id] }),
  ]);
  if (!kv || !enc.ok) return { available: false, why: "Billing couldn't be read just now." };
  const mine = enc.data.filter((e) => e.patient_id === p.id);
  const money = patientMoney(p, normalizeBilling(kv.get(KEYS.billing)).get(p.id), mine);
  const paidDate = (money.paidDate || "").trim();
  return {
    available: true,
    total_billed: dollars(money.billed),
    total_paid: dollars(money.paid),
    balance_owed: dollars(money.owed),
    visits_with_charges: mine.filter((e) => encounterChargeTotal(e) > 0).length,
    last_payment_date: paidDate ? usDate(paidDate) || paidDate : "No payment on file",
    billed_from: money.billedFrom,
    ...(money.adjustments ? { adjustments_total: dollars(money.adjustments) } : {}),
  };
}
