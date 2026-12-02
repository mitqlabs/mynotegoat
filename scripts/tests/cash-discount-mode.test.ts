/**
 * Payments Disc column can be typed as a percent or as the amount the
 * patient should pay. The stored field stays a percent, so older rows
 * and Print Bill totals keep the same numbers.
 * Run: npx tsx scripts/tests/cash-discount-mode.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cloudBackingFor, isMirroredUserKey } from "../../src/lib/cloud-key-registry";
import {
  CASH_DISCOUNT_MODE_KEY,
  discountDollarsFromPercent,
  formatDiscountPercentInput,
  formatPayAmountInput,
  loadCashDiscountInputMode,
  normalizeCashDiscountInputMode,
  payAmountFromPercent,
  percentFromPayAmount,
  roundCashCents,
  saveCashDiscountInputMode,
} from "../../src/lib/cash-payments";

assert.equal(normalizeCashDiscountInputMode(undefined), "percent");
assert.equal(normalizeCashDiscountInputMode(""), "percent");
assert.equal(normalizeCashDiscountInputMode("percent"), "percent");
assert.equal(normalizeCashDiscountInputMode("amount"), "amount");
assert.equal(normalizeCashDiscountInputMode("dollar"), "percent");

assert.equal(cloudBackingFor(CASH_DISCOUNT_MODE_KEY), "user");
assert.equal(isMirroredUserKey(CASH_DISCOUNT_MODE_KEY), true, "mode is mirrored to the user's cloud prefs, not localStorage only");

// Existing 10% on a $395 visit must still be $39.50 off and $355.50 to pay.
assert.equal(discountDollarsFromPercent(395, 10), 39.5);
assert.equal(payAmountFromPercent(395, 10), 355.5);
assert.equal(Math.max(0, 395 - discountDollarsFromPercent(395, 10) - 0), 355.5);
assert.equal(Math.max(0, 395 - discountDollarsFromPercent(395, 10) - 355.5), 0);

// $ mode: type 300 on a $395 visit → $95 off, balance $300, then $0 after paying $300.
const pct = percentFromPayAmount(395, 300);
assert.equal(discountDollarsFromPercent(395, pct), 95);
assert.equal(payAmountFromPercent(395, pct), 300);
assert.equal(Math.max(0, 395 - 95 - 0), 300);
assert.equal(Math.max(0, 395 - 95 - 300), 0);

// Switching $ → % → $ must land on the same pay amount.
assert.equal(payAmountFromPercent(395, percentFromPayAmount(395, 300)), 300);
assert.equal(formatPayAmountInput(payAmountFromPercent(395, 10)), "355.50");
assert.ok(Number(formatDiscountPercentInput(pct)) > 24 && Number(formatDiscountPercentInput(pct)) < 25);

// No discount: $ mode shows the full owed; empty / full pay stores 0%.
assert.equal(payAmountFromPercent(395, 0), 395);
assert.equal(percentFromPayAmount(395, 395), 0);
assert.equal(percentFromPayAmount(395, 400), 0, "typing more than owed is no discount");
assert.equal(percentFromPayAmount(395, 0), 100, "typing 0 is a full discount");
assert.equal(discountDollarsFromPercent(395, 0), 0);
assert.equal(discountDollarsFromPercent(0, 25), 0);
assert.equal(roundCashCents(10.005), 10.01);
assert.equal(formatPayAmountInput(0), "");
assert.equal(formatDiscountPercentInput(0), "");

// Older rows with no discount field keep a $0 discount and a full balance.
assert.equal(discountDollarsFromPercent(195, undefined as unknown as number), 0);
assert.equal(payAmountFromPercent(195, undefined as unknown as number), 195);

// Pref load/save uses the registered key (the interceptor mirrors it to cloud).
const mem = new Map<string, string>();
const previousWindow = (globalThis as { window?: unknown }).window;
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => {
      mem.set(key, value);
    },
  },
};
try {
  assert.equal(loadCashDiscountInputMode(), "percent", "missing pref defaults to percent");
  saveCashDiscountInputMode("amount");
  assert.equal(mem.get(CASH_DISCOUNT_MODE_KEY), "amount");
  assert.equal(loadCashDiscountInputMode(), "amount");
  saveCashDiscountInputMode("percent");
  assert.equal(loadCashDiscountInputMode(), "percent");
} finally {
  if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = previousWindow;
}

const section = readFileSync(new URL("../../src/components/cash-payments-section.tsx", import.meta.url), "utf8");
assert.ok(section.includes('handleDiscountMode("percent")'), "header has a % toggle");
assert.ok(section.includes('handleDiscountMode("amount")'), "header has a $ toggle");
assert.ok(section.includes("percentFromPayAmount"), "$ mode converts the typed pay amount to the stored percent");
assert.ok(section.includes("saveCashDiscountInputMode"), "chosen mode is saved");
assert.equal(section.includes("Disc %"), false, "static Disc % label is replaced by the toggle");
assert.equal(section.includes("localStorage only"), false);
// No explainer copy under the table.
assert.equal(section.includes("How it works"), false, "no explainer heading in the payments table");
assert.equal(section.includes("switch between"), false, "no explainer copy in the payments table");
assert.ok(section.includes("theme-field"), "disc input uses the theme field fill, not a light box");
assert.ok(section.includes("bg-[var(--bg-panel)]"), "toggle uses the theme panel, not a light box");
assert.ok(section.includes("discountDollarsFromPercent"), "totals and Print Bill use the same dollar math");

console.log("cash-discount-mode ok");
