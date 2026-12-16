"use client";

import { useCallback, useEffect, useState } from "react";
import { logActivity } from "@/lib/activity-log";
import { onLocalChange } from "@/lib/local-sync";
import { loadBillingMacroLibrary } from "@/lib/billing-macros";
import {
  BASE_PRICE_LIST_ID,
  basePriceSnapshot,
  PRICE_SCHEDULES_KEY,
  loadPriceSchedules,
  normalizePriceSchedules,
  savePriceSchedules,
  toUsDateString,
  type PriceSchedule,
  type PriceScheduleConfig,
} from "@/lib/price-schedules";

function createId() {
  return `ps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Dated price lists (Settings → Billing Macro Settings → Price Schedules). */
export function usePriceSchedules() {
  const [config, setConfig] = useState<PriceScheduleConfig>(() => loadPriceSchedules());

  useEffect(() => onLocalChange(PRICE_SCHEDULES_KEY, () => setConfig(loadPriceSchedules())), []);

  const update = useCallback((updater: (current: PriceScheduleConfig) => PriceScheduleConfig) => {
    const next = normalizePriceSchedules(updater(loadPriceSchedules()));
    savePriceSchedules(next);
    setConfig(next);
    return next;
  }, []);

  /** Adds a list. Returns its id, or "" when the date is invalid or already used. */
  const addSchedule = useCallback(
    (input: { effectiveFrom: string; prices: Record<string, number>; packagePrices: Record<string, number>; baseFromYear?: number | null }) => {
      const effectiveFrom = toUsDateString(input.effectiveFrom);
      if (!effectiveFrom) return "";
      const current = loadPriceSchedules();
      if (current.schedules.some((s) => s.effectiveFrom === effectiveFrom)) return "";
      const now = new Date().toISOString();
      const schedule: PriceSchedule = {
        id: createId(),
        effectiveFrom,
        prices: { ...input.prices },
        packagePrices: { ...input.packagePrices },
        createdAt: now,
        updatedAt: now,
      };
      update((c) => ({
        ...c,
        ...(c.baseFromYear === undefined && input.baseFromYear ? { baseFromYear: input.baseFromYear } : {}),
        schedules: [...c.schedules, schedule],
      }));
      logActivity({
        category: "billing",
        action: "price_schedule.added",
        summary: `Added a price list effective ${effectiveFrom}`,
      });
      return schedule.id;
    },
    [update],
  );

  /**
   * Sets one price on a list. scheduleId "base" edits the base list: the
   * first base edit saves a full copy of the base prices (each treatment's
   * current base price), so later changes to Treatment Macros can't move them.
   */
  const setSchedulePrice = useCallback(
    (scheduleId: string, kind: "treatment" | "package", itemId: string, price: number) => {
      const value = Math.max(0, Number(price) || 0);
      if (scheduleId === BASE_PRICE_LIST_ID) {
        const snapshot = basePriceSnapshot(loadBillingMacroLibrary(), loadPriceSchedules());
        update((c) => ({
          ...c,
          basePrices: { ...(c.basePrices ?? snapshot.basePrices), ...(kind === "treatment" ? { [itemId]: value } : {}) },
          basePackagePrices: {
            ...(c.basePackagePrices ?? snapshot.basePackagePrices),
            ...(kind === "package" ? { [itemId]: value } : {}),
          },
        }));
        return;
      }
      update((c) => ({
        ...c,
        schedules: c.schedules.map((s) => {
          if (s.id !== scheduleId) return s;
          const field = kind === "treatment" ? "prices" : "packagePrices";
          return { ...s, [field]: { ...s[field], [itemId]: value }, updatedAt: new Date().toISOString() };
        }),
      }));
    },
    [update],
  );

  const removeSchedule = useCallback(
    (scheduleId: string) => {
      const removed = loadPriceSchedules().schedules.find((s) => s.id === scheduleId);
      if (!removed) return;
      update((c) => ({ ...c, schedules: c.schedules.filter((s) => s.id !== scheduleId) }));
      logActivity({
        category: "billing",
        action: "price_schedule.removed",
        summary: `Removed the price list effective ${removed.effectiveFrom}`,
        details: { copy: JSON.stringify(removed) },
      });
    },
    [update],
  );

  return { priceSchedules: config, addSchedule, setSchedulePrice, removeSchedule };
}
