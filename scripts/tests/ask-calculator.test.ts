/**
 * Ask Calculator math: Offer (Reduction, Discount, % Of Bill Paid) and
 * Ask in % or $ mode (Ask For, Discount Amount, Discount %, % Of Bill Paid).
 * Run: npx tsx scripts/tests/ask-calculator.test.ts
 */
import assert from "node:assert/strict";
import { calcAsk, calcOffer } from "../../src/lib/ask-calculator";

const bill = 10000;

// Offer $6,000 on a $10,000 bill.
const offer = calcOffer(bill, "6000")!;
assert.equal(offer.reduction, 4000);
assert.equal(offer.discountPct, 40);
assert.equal(offer.paidPct, 60);

// Offer above the bill gives a negative reduction (kept, same as before).
assert.equal(calcOffer(bill, "12000")!.reduction, -2000);

// Ask 70% of a $10,000 bill.
const askPct = calcAsk(bill, "pct", "70")!;
assert.equal(askPct.askFor, 7000);
assert.equal(askPct.discountAmt, 3000);
assert.equal(askPct.discountPct, 30);

// Ask $6,500 on a $10,000 bill.
const askAmt = calcAsk(bill, "amt", "6500")!;
assert.equal(askAmt.discountAmt, 3500);
assert.equal(askAmt.paidPct, 65);
assert.equal(askAmt.discountPct, 35);

// Blank, negative, or no bill shows nothing.
assert.equal(calcOffer(bill, ""), null);
assert.equal(calcOffer(bill, "-5"), null);
assert.equal(calcOffer(0, "100"), null);
assert.equal(calcAsk(bill, "pct", ""), null);
assert.equal(calcAsk(0, "amt", "100"), null);

console.log("ask-calculator: ok");
