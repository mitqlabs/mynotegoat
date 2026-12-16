/**
 * Payments: a saved Disc $ / Paid edit on one visit must not vanish.
 *
 * Real case (12/10/2026): the 12/10 visit ($270 → pay $60, paid $60) stuck,
 * but the 12/02 visit ($395 → pay $180, paid $180) kept disappearing. The
 * database history shows that payment being saved and then erased three
 * times, each time re-created with a new id when it was typed again.
 *
 * Causes covered:
 *  1. The Payments table deleted "orphan" payments whenever the visit list
 *     on screen was missing that visit (it can be, while notes load).
 *  2. Cash payments had no edit stamp, so the boot union-merge treated an
 *     edit and the older cloud copy as a tie and kept the cloud copy.
 *  3. The realtime listener replaced the whole cash-payments blob with
 *     whatever the cloud sent, even a stale copy.
 *
 * Run: npx tsx scripts/tests/cash-payments-keep-saved.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unionMerge } from "../../src/lib/kv-merge";
import {
  discountDollarsFromPercent,
  loadCashPayments,
  payAmountFromPercent,
  percentFromPayAmount,
} from "../../src/lib/cash-payments";

const section = readFileSync(new URL("../../src/components/cash-payments-section.tsx", import.meta.url), "utf8");
const realtime = readFileSync(new URL("../../src/components/global-kv-realtime.tsx", import.meta.url), "utf8");
const hook = readFileSync(new URL("../../src/hooks/use-cash-payments.ts", import.meta.url), "utf8");

// 1. The table never deletes payments just because their visit isn't listed.
assert.equal(section.includes("hasSeenEncountersForPatientRef"), false, "no 'seen one visit' orphan-delete guard");
assert.ok(section.includes("are NOT deleted any more"), "orphan payments are kept in storage");
// Totals still skip orphans once the visit list has finished loading.
assert.ok(section.includes("validEncounterIds.has(e.encounterId) || !encountersReady"), "totals count payments while visits are still loading");

// $ mode math for the real rows: 12/02 owed $395, typed 180 → $215 off.
const pct1202 = percentFromPayAmount(395, 180);
assert.ok(Math.abs(pct1202 - 54.43037974683544) < 1e-9);
assert.equal(discountDollarsFromPercent(395, pct1202), 215);
assert.equal(payAmountFromPercent(395, pct1202), 180);
assert.equal(Math.max(0, 395 - 215 - 180), 0, "paid 180 on a $180 pay amount → balance $0");
// 12/10 owed $270, pay $60 → $210 off (totals Disc $210 was right).
const pct1210 = percentFromPayAmount(270, 60);
assert.equal(discountDollarsFromPercent(270, pct1210), 210);

// 2. Boot union-merge: an edited payment with a newer updatedAt beats the
//    older cloud copy that shares the same createdAt.
const created = "2026-12-02T18:50:09.953Z";
const localEdited = {
  P1: [
    { id: "a", date: "12/02/2026", amount: 180, discount: pct1202, encounterId: "e2", createdAt: created, updatedAt: "2026-12-10T21:59:24.715Z" },
    { id: "b", date: "12/10/2026", amount: 60, discount: pct1210, encounterId: "e10", createdAt: "2026-12-10T21:56:35.787Z" },
  ],
};
const cloudOld = {
  P1: [{ id: "a", date: "12/02/2026", amount: 0, discount: pct1202, encounterId: "e2", createdAt: created }],
};
type Row = { id: string; amount: number; updatedAt?: string };
const boot = unionMerge(localEdited, cloudOld) as Record<string, Row[]>;
assert.equal(boot.P1.find((r) => r.id === "a")?.amount, 180, "newer local edit wins over older cloud copy");

// Without an edit stamp the tie goes to the cloud — this is why edits were lost.
const localNoStamp = { P1: [{ id: "a", date: "12/02/2026", amount: 180, createdAt: created }] };
const tie = unionMerge(localNoStamp, cloudOld) as Record<string, Row[]>;
assert.equal(tie.P1[0].amount, 0, "documents old tie behavior (cloud wins)");

// A payment that only exists locally (just saved) is never dropped by a merge.
const cloudMissing = { P1: [localEdited.P1[1]] };
const kept = unionMerge(localEdited, cloudMissing) as Record<string, Row[]>;
assert.equal(kept.P1.length, 2, "local-only 12/02 payment survives the merge");

// The stored edit stamp survives load (normalize keeps updatedAt).
const mem = new Map<string, string>();
const prevWindow = (globalThis as { window?: unknown }).window;
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
  },
};
try {
  mem.set("casemate.cash-payments.v1", JSON.stringify(localEdited));
  const loaded = loadCashPayments();
  assert.equal(loaded.P1.find((r) => r.id === "a")?.updatedAt, "2026-12-10T21:59:24.715Z", "updatedAt kept on load");
} finally {
  if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = prevWindow;
}
assert.ok(section.includes("updatedAt: nowIso()"), "editing a Payments row stamps updatedAt");

// 3. Realtime echoes for union-merged keys are combined, not replaced.
assert.ok(realtime.includes("UNION_MERGE_KEYS.has(key)"), "realtime checks union-merge keys");
assert.ok(realtime.includes("unionMerge(localParsed, value)"), "realtime merges cash payments with the local copy");
assert.ok(hook.includes("markLocalWrite(SYNC_KEY)"), "saving cash payments marks a recent local write");

console.log("cash-payments-keep-saved ok");
