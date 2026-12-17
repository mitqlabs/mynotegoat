/**
 * Ask Calculator math (PI case page, Additional Details). Nothing here is saved.
 * Bill = the case's $ Billed total.
 */

export type AskMode = "pct" | "amt";

export type OfferResult = {
  /** Bill minus the offer, in dollars. */
  reduction: number;
  /** Reduction as a percent of the bill. */
  discountPct: number;
  /** Offer as a percent of the bill. */
  paidPct: number;
};

export type AskResult = {
  /** Dollar amount being asked for. */
  askFor: number;
  /** Bill minus the ask, in dollars. */
  discountAmt: number;
  /** Discount as a percent of the bill. */
  discountPct: number;
  /** Ask as a percent of the bill. */
  paidPct: number;
};

function parseEntry(raw: string): number | null {
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function calcOffer(billed: number, offerRaw: string): OfferResult | null {
  const o = parseEntry(offerRaw);
  if (!(billed > 0) || o === null) return null;
  const reduction = billed - o;
  return {
    reduction,
    discountPct: (reduction / billed) * 100,
    paidPct: (o / billed) * 100,
  };
}

/**
 * In % mode the entered number is the percent of the bill being asked for
 * (same as before). In $ mode it is the dollar amount being asked for.
 */
export function calcAsk(billed: number, mode: AskMode, valueRaw: string): AskResult | null {
  const n = parseEntry(valueRaw);
  if (!(billed > 0) || n === null) return null;
  const askFor = mode === "pct" ? (billed * n) / 100 : n;
  const discountAmt = billed - askFor;
  return {
    askFor,
    discountAmt,
    discountPct: (discountAmt / billed) * 100,
    paidPct: (askFor / billed) * 100,
  };
}
