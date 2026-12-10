"use client";

import type { CashPaymentEntry } from "@/lib/mock-data";

type CashPaymentsByPatient = Record<string, CashPaymentEntry[]>;

const STORAGE_KEY = "casemate.cash-payments.v1";

const paymentTypes: CashPaymentEntry["paymentType"][] = [
  "Cash",
  "Venmo",
  "Zelle",
  "Cash App",
  "Credit Card",
  "Check",
  "Other",
];

export const cashPaymentTypeOptions = paymentTypes;

function createId() {
  return `CASH-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

function normalizeAmount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string") {
    const num = Number(value);
    if (Number.isFinite(num)) return Math.max(0, num);
  }
  return 0;
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizePaymentType(value: unknown): CashPaymentEntry["paymentType"] {
  if (typeof value !== "string") return "Cash";
  const match = paymentTypes.find((t) => t.toLowerCase() === value.toLowerCase());
  return match ?? "Cash";
}

function normalizeEntry(value: unknown): CashPaymentEntry | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<CashPaymentEntry>;
  const id = normalizeText(row.id).trim();
  const date = normalizeText(row.date).trim();
  if (!id || !date) return null;
  const discount = normalizeAmount(row.discount);
  const encounterId = normalizeText(row.encounterId).trim();
  return {
    id,
    date,
    amount: normalizeAmount(row.amount),
    discount: discount > 0 ? discount : undefined,
    encounterId: encounterId || undefined,
    paymentType: normalizePaymentType(row.paymentType),
    note: normalizeText(row.note) || undefined,
    createdAt: normalizeText(row.createdAt) || nowIso(),
    // Keep the edit stamp so the boot/realtime merge can tell a newer edit
    // from an older copy of the same payment.
    ...(normalizeText(row.updatedAt) ? { updatedAt: normalizeText(row.updatedAt) } : {}),
  };
}

function normalizePayments(value: unknown): CashPaymentsByPatient {
  if (!value || typeof value !== "object") return {};
  const result: CashPaymentsByPatient = {};
  for (const [patientId, entries] of Object.entries(value as Record<string, unknown>)) {
    if (!patientId || !Array.isArray(entries)) continue;
    const cleaned: CashPaymentEntry[] = [];
    for (const entry of entries) {
      const normalized = normalizeEntry(entry);
      if (normalized) cleaned.push(normalized);
    }
    if (cleaned.length > 0) result[patientId] = cleaned;
  }
  return result;
}

export function loadCashPayments(): CashPaymentsByPatient {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return normalizePayments(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveCashPayments(payments: CashPaymentsByPatient) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payments));
  void import("@/lib/kv-cloud").then((m) =>
    m.dualWriteKv(STORAGE_KEY, "billing", payments),
  );
}

export function createCashPayment(input: {
  date: string;
  amount: number;
  discount?: number;
  encounterId?: string;
  paymentType: CashPaymentEntry["paymentType"];
  note?: string;
}): CashPaymentEntry {
  const normalizedDiscount = normalizeAmount(input.discount);
  return {
    id: createId(),
    date: input.date,
    amount: normalizeAmount(input.amount),
    discount: normalizedDiscount > 0 ? normalizedDiscount : undefined,
    encounterId: input.encounterId?.trim() || undefined,
    paymentType: input.paymentType,
    note: input.note?.trim() || undefined,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

export function sumCashPayments(entries: CashPaymentEntry[] | undefined): number {
  if (!entries || entries.length === 0) return 0;
  return entries.reduce((sum, entry) => sum + entry.amount, 0);
}

export function sumCashDiscounts(entries: CashPaymentEntry[] | undefined): number {
  if (!entries || entries.length === 0) return 0;
  return entries.reduce((sum, entry) => sum + (entry.discount ?? 0), 0);
}

export function formatCashAmount(amount: number): string {
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

export const CASH_DISCOUNT_MODE_KEY = "casemate.cash-discount-mode.v1";

/** How the Disc column is typed. Stored discount is always a percent of owed. */
export type CashDiscountInputMode = "percent" | "amount";

export function normalizeCashDiscountInputMode(value: unknown): CashDiscountInputMode {
  return value === "amount" ? "amount" : "percent";
}

export function loadCashDiscountInputMode(): CashDiscountInputMode {
  if (typeof window === "undefined") return "percent";
  try {
    return normalizeCashDiscountInputMode(window.localStorage.getItem(CASH_DISCOUNT_MODE_KEY));
  } catch {
    return "percent";
  }
}

export function saveCashDiscountInputMode(mode: CashDiscountInputMode) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CASH_DISCOUNT_MODE_KEY, normalizeCashDiscountInputMode(mode));
}

export function roundCashCents(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100) / 100;
}

/** Dollar amount taken off a visit from the stored percent. */
export function discountDollarsFromPercent(owed: number, percent: number): number {
  if (!(owed > 0) || !(percent > 0)) return 0;
  return roundCashCents(owed * (percent / 100));
}

/** What the patient should pay after the stored percent, before any payment. */
export function payAmountFromPercent(owed: number, percent: number): number {
  if (!(owed > 0)) return 0;
  if (!(percent > 0)) return roundCashCents(owed);
  return roundCashCents(owed - discountDollarsFromPercent(owed, percent));
}

/** Convert "they should pay this much" into the percent field stored today. */
export function percentFromPayAmount(owed: number, payAmount: number): number {
  if (!(owed > 0)) return 0;
  const pay = Math.min(Math.max(Number.isFinite(payAmount) ? payAmount : 0, 0), owed);
  const off = owed - pay;
  if (off <= 0) return 0;
  return (off / owed) * 100;
}

export function formatDiscountPercentInput(percent: number): string {
  if (!(percent > 0)) return "";
  const rounded = Math.round(percent * 10000) / 10000;
  return String(rounded);
}

export function formatPayAmountInput(amount: number): string {
  if (!(amount > 0)) return "";
  const cents = roundCashCents(amount);
  return Number.isInteger(cents) ? String(cents) : cents.toFixed(2);
}
