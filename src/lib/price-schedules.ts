/**
 * Price Schedules: dated price lists for treatments and packages.
 *
 * Treatment Macros only define treatments (name, CPT code, modifier,
 * units). Every price lives here. The BASE list is the oldest list; its
 * treatment prices are `basePrices` / its package prices `basePackagePrices`.
 * Until a base price is saved here, the price the office already had on the
 * Treatment Macro (or in the Package Builder) is used, so nothing changes
 * until someone edits a base price. Each extra list has an Effective Date.
 * A visit uses the list whose Effective Date is the latest one on or before
 * its date of service; visits before the first list use the base prices.
 *
 * Kept in its own key (casemate.price-schedules.v1), NOT inside
 * billing-macros.v1: that key's loader drops unknown fields, so an older
 * open tab saving it would silently erase the lists.
 *
 * Saved charges are never re-priced. Prices are looked up only when a
 * charge (or package purchase) is created. No key / no lists = exactly the
 * old behavior.
 */

import type { BillingMacroLibraryConfig, TreatmentMacro, TreatmentPackage } from "@/lib/billing-macros";

export const PRICE_SCHEDULES_KEY = "casemate.price-schedules.v1";
export const BASE_PRICE_LIST_ID = "base";

export interface PriceSchedule {
  id: string;
  /** MM/DD/YYYY. First day this list applies (on or after). */
  effectiveFrom: string;
  /** treatmentId → unit price. Missing = use the base Treatment Macro price. */
  prices: Record<string, number>;
  /** packageId → package price. Missing = use the Package Builder price. */
  packagePrices: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}

export interface PriceScheduleConfig {
  schedules: PriceSchedule[];
  /** Year of the office's earliest saved visit, for the base list label. */
  baseFromYear?: number;
  /**
   * Base list treatment prices (treatmentId → unit price). A treatment
   * missing here uses its saved Treatment Macro price (the price from
   * before prices moved into Price Schedules).
   */
  basePrices?: Record<string, number>;
  /** Base list package prices (packageId → price). Missing = Package Builder price. */
  basePackagePrices?: Record<string, number>;
}

export interface PriceListLabel {
  id: string;
  label: string;
  /** MM/DD/YYYY or "" for the base list. */
  effectiveFrom: string;
  /** MM/DD/YYYY of the last day, or "" when it's the list in use now. */
  through: string;
  isBase: boolean;
}

// ── Dates ────────────────────────────────────────────────────────────

/** MM/DD/YYYY, M/D/YY or YYYY-MM-DD → yyyymmdd number, or null. */
export function dateKey(value: string | null | undefined): number | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  let y: number;
  let m: number;
  let d: number;
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else {
    match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
    if (!match) return null;
    m = Number(match[1]);
    d = Number(match[2]);
    y = Number(match[3]);
    if (match[3].length === 2) y += 2000;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  return y * 10000 + m * 100 + d;
}

export function toUsDateString(value: string): string {
  const key = dateKey(value);
  if (key === null) return "";
  const y = Math.floor(key / 10000);
  const m = Math.floor((key % 10000) / 100);
  const d = key % 100;
  return `${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}/${y}`;
}

function todayUs(now: Date = new Date()): string {
  return `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
}

/** The day before an MM/DD/YYYY date, as MM/DD/YYYY. */
export function dayBefore(us: string): string {
  const key = dateKey(us);
  if (key === null) return "";
  const date = new Date(Math.floor(key / 10000), Math.floor((key % 10000) / 100) - 1, key % 100);
  date.setDate(date.getDate() - 1);
  return todayUs(date);
}

// ── Normalize / storage ──────────────────────────────────────────────

function normalizePriceMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object") return out;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
    if (id && Number.isFinite(n)) out[id] = Math.max(0, n);
  }
  return out;
}

export function normalizePriceSchedules(value: unknown): PriceScheduleConfig {
  if (!value || typeof value !== "object") return { schedules: [] };
  const row = value as Partial<PriceScheduleConfig>;
  const seenDates = new Set<number>();
  const schedules = (Array.isArray(row.schedules) ? row.schedules : [])
    .map((entry): PriceSchedule | null => {
      if (!entry || typeof entry !== "object") return null;
      const s = entry as Partial<PriceSchedule>;
      const id = typeof s.id === "string" ? s.id.trim() : "";
      const effectiveFrom = toUsDateString(typeof s.effectiveFrom === "string" ? s.effectiveFrom : "");
      if (!id || !effectiveFrom) return null;
      return {
        id,
        effectiveFrom,
        prices: normalizePriceMap(s.prices),
        packagePrices: normalizePriceMap(s.packagePrices),
        createdAt: typeof s.createdAt === "string" ? s.createdAt : "",
        updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : "",
      };
    })
    .filter((s): s is PriceSchedule => Boolean(s))
    .sort((a, b) => (dateKey(a.effectiveFrom) ?? 0) - (dateKey(b.effectiveFrom) ?? 0))
    // Two lists can't start the same day; keep the first.
    .filter((s) => {
      const key = dateKey(s.effectiveFrom) ?? 0;
      if (seenDates.has(key)) return false;
      seenDates.add(key);
      return true;
    });
  const year = Number(row.baseFromYear);
  const isMap = (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  return {
    schedules,
    ...(Number.isInteger(year) && year >= 1900 && year <= 2200 ? { baseFromYear: year } : {}),
    ...(isMap(row.basePrices) ? { basePrices: normalizePriceMap(row.basePrices) } : {}),
    ...(isMap(row.basePackagePrices) ? { basePackagePrices: normalizePriceMap(row.basePackagePrices) } : {}),
  };
}

// ── Base list prices ─────────────────────────────────────────────────

/** Base list unit price for a treatment: the saved base price, else the Treatment Macro's old price. */
export function basePriceOf(
  treatment: Pick<TreatmentMacro, "id" | "unitPrice">,
  config: Pick<PriceScheduleConfig, "basePrices">,
): number {
  const saved = config.basePrices?.[treatment.id];
  return typeof saved === "number" ? saved : treatment.unitPrice;
}

/** Base list price for a package: the saved base price, else the Package Builder price. */
export function basePackagePriceOf(
  template: Pick<TreatmentPackage, "id" | "discountedPrice">,
  config: Pick<PriceScheduleConfig, "basePackagePrices">,
): number {
  const saved = config.basePackagePrices?.[template.id];
  return typeof saved === "number" ? saved : template.discountedPrice;
}

/**
 * Price of a treatment on the list in use TODAY (what Settings shows when
 * it lists a price next to a treatment). With no dated lists this is the
 * base price.
 */
export function currentPriceOf(
  treatment: Pick<TreatmentMacro, "id" | "unitPrice">,
  config: PriceScheduleConfig,
  now?: Date,
): number {
  const schedule = scheduleFor("", config, now);
  const override = schedule?.prices[treatment.id];
  return typeof override === "number" ? override : basePriceOf(treatment, config);
}

/** Snapshot of the base list's prices for every current treatment and package. */
export function basePriceSnapshot(
  library: Pick<BillingMacroLibraryConfig, "treatments" | "packages">,
  config: PriceScheduleConfig,
): { basePrices: Record<string, number>; basePackagePrices: Record<string, number> } {
  const basePrices: Record<string, number> = { ...(config.basePrices ?? {}) };
  for (const t of library.treatments) basePrices[t.id] = basePriceOf(t, config);
  const basePackagePrices: Record<string, number> = { ...(config.basePackagePrices ?? {}) };
  for (const p of library.packages) basePackagePrices[p.id] = basePackagePriceOf(p, config);
  return { basePrices, basePackagePrices };
}

export function loadPriceSchedules(): PriceScheduleConfig {
  if (typeof window === "undefined") return { schedules: [] };
  try {
    const raw = window.localStorage.getItem(PRICE_SCHEDULES_KEY);
    return raw ? normalizePriceSchedules(JSON.parse(raw)) : { schedules: [] };
  } catch {
    return { schedules: [] };
  }
}

export function savePriceSchedules(config: PriceScheduleConfig) {
  if (typeof window === "undefined") return;
  const next = normalizePriceSchedules(config);
  window.localStorage.setItem(PRICE_SCHEDULES_KEY, JSON.stringify(next));
  void import("@/lib/local-sync").then((m) => {
    m.markLocalWrite(PRICE_SCHEDULES_KEY);
    m.notifyChange(PRICE_SCHEDULES_KEY);
  });
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(PRICE_SCHEDULES_KEY, "macros", next));
}

// ── Picking a list ───────────────────────────────────────────────────

/**
 * The list in effect on a date of service: the latest list whose Effective
 * Date is on or before it (so a visit ON the Effective Date gets the new
 * list). null = base prices. A missing/blank date counts as today.
 */
export function scheduleFor(
  serviceDate: string | null | undefined,
  config: PriceScheduleConfig,
  now: Date = new Date(),
): PriceSchedule | null {
  const key = dateKey(serviceDate) ?? dateKey(todayUs(now));
  if (key === null) return null;
  let found: PriceSchedule | null = null;
  for (const s of config.schedules) {
    const from = dateKey(s.effectiveFrom);
    if (from !== null && from <= key) found = s;
  }
  return found;
}

export function priceListIdFor(serviceDate: string | null | undefined, config: PriceScheduleConfig, now?: Date): string {
  return scheduleFor(serviceDate, config, now)?.id ?? BASE_PRICE_LIST_ID;
}

/** Unit price for a treatment on a date of service. null = unknown treatment. */
export function priceFor(
  treatmentId: string,
  serviceDate: string | null | undefined,
  library: Pick<BillingMacroLibraryConfig, "treatments">,
  config: PriceScheduleConfig,
  now?: Date,
): number | null {
  const treatment = library.treatments.find((t) => t.id === treatmentId);
  if (!treatment) return null;
  const schedule = scheduleFor(serviceDate, config, now);
  const override = schedule?.prices[treatment.id];
  return typeof override === "number" ? override : basePriceOf(treatment, config);
}

/** The Treatment Macro a charge belongs to: by saved id, else by CPT code. */
export function treatmentForCharge(
  charge: { treatmentMacroId?: string; procedureCode: string },
  library: Pick<BillingMacroLibraryConfig, "treatments">,
): TreatmentMacro | null {
  if (charge.treatmentMacroId) {
    const byId = library.treatments.find((t) => t.id === charge.treatmentMacroId);
    if (byId) return byId;
  }
  const code = (charge.procedureCode ?? "").trim().toUpperCase();
  if (!code) return null;
  return library.treatments.find((t) => t.procedureCode.trim().toUpperCase() === code) ?? null;
}

/** Price for a charge on a date of service, or `fallback` when no treatment matches. */
export function priceForCharge(
  charge: { treatmentMacroId?: string; procedureCode: string },
  serviceDate: string | null | undefined,
  fallback: number,
  library: Pick<BillingMacroLibraryConfig, "treatments">,
  config: PriceScheduleConfig,
  now?: Date,
): number {
  const treatment = treatmentForCharge(charge, library);
  if (!treatment) return fallback;
  return priceFor(treatment.id, serviceDate, library, config, now) ?? fallback;
}

/**
 * Price for a NEW macro-option charge (a note option that drops a charge).
 * Before the first list (or with no lists) it's the price saved on the macro
 * option, as before. On a dated list it's that list's price for the
 * matching treatment (by CPT code), else the macro option's price.
 */
export function priceForMacroOptionCharge(
  procedureCode: string,
  serviceDate: string | null | undefined,
  linkPrice: number,
  library: Pick<BillingMacroLibraryConfig, "treatments">,
  config: PriceScheduleConfig,
  now?: Date,
): number {
  const schedule = scheduleFor(serviceDate, config, now);
  if (!schedule) return linkPrice;
  const treatment = treatmentForCharge({ procedureCode }, library);
  const override = treatment ? schedule.prices[treatment.id] : undefined;
  return typeof override === "number" ? override : linkPrice;
}

/**
 * Price for a charge being COPIED from one visit to another (SALT,
 * Auto-Salt, Copy Charges). With no lists, or when both visits are on the
 * same list, the copied price is kept (old behavior, keeps hand edits).
 * Across lists, it's re-priced for the NEW visit's date.
 */
export function priceForCopiedCharge(
  charge: { treatmentMacroId?: string; procedureCode: string; unitPrice: number },
  sourceDate: string | null | undefined,
  targetDate: string | null | undefined,
  library: Pick<BillingMacroLibraryConfig, "treatments">,
  config: PriceScheduleConfig,
  now?: Date,
): number {
  if (config.schedules.length === 0) return charge.unitPrice;
  if (priceListIdFor(sourceDate, config, now) === priceListIdFor(targetDate, config, now)) return charge.unitPrice;
  return priceForCharge(charge, targetDate, charge.unitPrice, library, config, now);
}

/** Package price on a purchase date (Package Builder price unless the list sets one). */
export function packagePriceFor(
  template: Pick<TreatmentPackage, "id" | "discountedPrice">,
  purchaseDate: string | null | undefined,
  config: PriceScheduleConfig,
  now?: Date,
): number {
  const schedule = scheduleFor(purchaseDate, config, now);
  const override = schedule?.packagePrices[template.id];
  return typeof override === "number" ? override : basePackagePriceOf(template, config);
}

/** True when moving a visit between these dates changes which list it uses. */
export function crossesPriceCutover(
  fromDate: string | null | undefined,
  toDate: string | null | undefined,
  config: PriceScheduleConfig,
  now?: Date,
): boolean {
  if (config.schedules.length === 0) return false;
  return priceListIdFor(fromDate, config, now) !== priceListIdFor(toDate, config, now);
}

// ── Labels ───────────────────────────────────────────────────────────

function yearOf(us: string): number | null {
  const key = dateKey(us);
  return key === null ? null : Math.floor(key / 10000);
}

function yearRange(from: number | null, to: number | null): string {
  if (from === null && to === null) return "";
  if (from === null) return `Through ${to}`;
  if (to === null) return `${from}–Present`;
  return from === to ? `${from}` : `${from}–${to}`;
}

/**
 * Year-range labels, oldest first. Base list: "<first year>–<year before
 * the first list>" ("Through 2026" when the first year is unknown). Each
 * list: "<its year>–<year its last day falls in>", the newest "–Present".
 * With no lists, the base list is simply "Current Prices".
 */
export function priceListLabels(config: PriceScheduleConfig): PriceListLabel[] {
  const schedules = config.schedules;
  if (schedules.length === 0) {
    return [{ id: BASE_PRICE_LIST_ID, label: "Current Prices", effectiveFrom: "", through: "", isBase: true }];
  }
  const out: PriceListLabel[] = [];
  const baseThrough = dayBefore(schedules[0].effectiveFrom);
  const baseEndYear = yearOf(baseThrough);
  const baseFrom = config.baseFromYear && baseEndYear !== null && config.baseFromYear <= baseEndYear ? config.baseFromYear : null;
  out.push({
    id: BASE_PRICE_LIST_ID,
    label: yearRange(baseFrom, baseEndYear),
    effectiveFrom: "",
    through: baseThrough,
    isBase: true,
  });
  schedules.forEach((s, index) => {
    const next = schedules[index + 1];
    const through = next ? dayBefore(next.effectiveFrom) : "";
    out.push({
      id: s.id,
      label: yearRange(yearOf(s.effectiveFrom), next ? yearOf(through) : null),
      effectiveFrom: s.effectiveFrom,
      through,
      isBase: false,
    });
  });
  return out;
}

export function priceListLabelFor(serviceDate: string | null | undefined, config: PriceScheduleConfig, now?: Date): string {
  const id = priceListIdFor(serviceDate, config, now);
  return priceListLabels(config).find((l) => l.id === id)?.label ?? "";
}

/**
 * A new list's prices, copied from the LATEST existing list (the one with
 * the newest Effective Date), whatever date the new list starts on. With no
 * dated lists, that is the base list.
 */
export function copyPricesForNewList(
  library: Pick<BillingMacroLibraryConfig, "treatments" | "packages">,
  config: PriceScheduleConfig,
): { prices: Record<string, number>; packagePrices: Record<string, number> } {
  const latest = config.schedules.length > 0 ? config.schedules[config.schedules.length - 1] : null;
  const prices: Record<string, number> = {};
  for (const t of library.treatments) {
    const own = latest?.prices[t.id];
    prices[t.id] = typeof own === "number" ? own : basePriceOf(t, config);
  }
  const packagePrices: Record<string, number> = {};
  for (const p of library.packages) {
    const own = latest?.packagePrices[p.id];
    packagePrices[p.id] = typeof own === "number" ? own : basePackagePriceOf(p, config);
  }
  return { prices, packagePrices };
}

/** Earliest 4-digit year in a list of visit dates, or null. */
export function earliestYear(dates: Iterable<string>): number | null {
  let min: number | null = null;
  for (const d of dates) {
    const y = yearOf(d);
    if (y !== null && (min === null || y < min)) min = y;
  }
  return min;
}
