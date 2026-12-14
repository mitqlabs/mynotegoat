"use client";

import { useEffect, useMemo, useState } from "react";
import { NumberInput } from "@/components/number-input";
import { UsDateInput } from "@/components/us-date-input";
import { PriceListChip } from "@/components/price-list-chip";
import { appConfirm } from "@/components/app-dialog";
import { treatmentColLabel, treatmentField, treatmentTableGrid, treatmentTableRow } from "@/components/treatment-table-grid";
import { useBillingMacros } from "@/hooks/use-billing-macros";
import { usePriceSchedules } from "@/hooks/use-price-schedules";
import {
  copyPricesForNewList,
  dateKey,
  priceListIdFor,
  priceListLabels,
  toUsDateString,
  type PriceListLabel,
  type PriceScheduleConfig,
} from "@/lib/price-schedules";

const money = (n: number) => `$${n.toFixed(2)}`;

function todayKey() {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

type ListStatus = "In Use Now" | "Past" | "Upcoming";

function statusOf(label: PriceListLabel, config: PriceScheduleConfig): ListStatus {
  if (priceListIdFor("", config) === label.id) return "In Use Now";
  const from = label.isBase ? null : dateKey(label.effectiveFrom);
  return from !== null && from > todayKey() ? "Upcoming" : "Past";
}

/** Settings → Billing Macro Settings → Price Schedules: dated price lists. */
export function PriceSchedulesSection() {
  const { billingMacros } = useBillingMacros();
  const { priceSchedules, addSchedule, setSchedulePrice, removeSchedule } = usePriceSchedules();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draftDate, setDraftDate] = useState("");
  const [error, setError] = useState("");
  const [viewId, setViewId] = useState<string | null>(null);
  const [fetchedYear, setFetchedYear] = useState<number | null>(null);

  // Base list label needs the year of the earliest saved visit. Read once.
  useEffect(() => {
    if (!open || priceSchedules.baseFromYear || fetchedYear !== null) return;
    let alive = true;
    void import("@/lib/encounter-notes-cloud")
      .then((m) => m.fetchEarliestEncounterYear())
      .then((year) => {
        if (alive && year) setFetchedYear(year);
      })
      .catch((err) => console.warn("[price-schedules] earliest visit year lookup failed:", err));
    return () => {
      alive = false;
    };
  }, [open, priceSchedules.baseFromYear, fetchedYear]);

  const config = useMemo<PriceScheduleConfig>(
    () => ({ ...priceSchedules, baseFromYear: priceSchedules.baseFromYear ?? fetchedYear ?? undefined }),
    [priceSchedules, fetchedYear],
  );
  const labels = useMemo(() => priceListLabels(config), [config]);

  // The new list's label as it will read once added.
  const draftUs = toUsDateString(draftDate);
  const draftLabel = useMemo(() => {
    if (!draftUs) return "";
    const preview = priceListLabels({
      ...config,
      schedules: [...config.schedules, { id: "draft", effectiveFrom: draftUs, prices: {}, packagePrices: {}, createdAt: "", updatedAt: "" }]
        .sort((a, b) => (dateKey(a.effectiveFrom) ?? 0) - (dateKey(b.effectiveFrom) ?? 0)),
    });
    return preview.find((l) => l.id === "draft")?.label ?? "";
  }, [config, draftUs]);
  const draftInPast = draftUs ? (dateKey(draftUs) ?? 0) <= todayKey() : false;

  const handleCopyCurrentPrices = () => {
    setError("");
    if (!draftUs) {
      setError("Enter an Effective Date (MM/DD/YYYY).");
      return;
    }
    if (config.schedules.some((s) => s.effectiveFrom === draftUs)) {
      setError(`A price list already starts on ${draftUs}.`);
      return;
    }
    const copied = copyPricesForNewList(draftUs, billingMacros, config);
    const id = addSchedule({ effectiveFrom: draftUs, ...copied, baseFromYear: config.baseFromYear ?? null });
    if (!id) {
      setError("Could not add this price list.");
      return;
    }
    setAdding(false);
    setDraftDate("");
    setViewId(id);
  };

  const viewing = viewId ? labels.find((l) => l.id === viewId) ?? null : null;
  const viewingSchedule = viewing && !viewing.isBase ? config.schedules.find((s) => s.id === viewing.id) ?? null : null;
  const viewingStatus = viewing ? statusOf(viewing, config) : null;
  const editable = Boolean(viewingSchedule) && viewingStatus !== "Past";
  // "Before" column: the list just before the one being viewed.
  const previousIndex = viewing ? labels.findIndex((l) => l.id === viewing.id) - 1 : -1;
  const previousSchedule = previousIndex > 0 ? config.schedules[previousIndex - 1] : null;
  const priceIn = (schedule: (typeof config.schedules)[number] | null, treatmentId: string, base: number) =>
    schedule && typeof schedule.prices[treatmentId] === "number" ? schedule.prices[treatmentId] : base;
  const packagePriceIn = (schedule: (typeof config.schedules)[number] | null, packageId: string, base: number) =>
    schedule && typeof schedule.packagePrices[packageId] === "number" ? schedule.packagePrices[packageId] : base;

  return (
    <article className="rounded-xl border border-[var(--line-soft)] bg-white" data-testid="price-schedules">
      <button
        className="flex w-full items-center justify-between p-4 text-left"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-lg font-semibold">Price Schedules</h4>
          {config.schedules.length > 0 &&
            labels.map((l) => <PriceListChip key={l.id} label={l.label} />)}
        </div>
        <span className="ml-3 shrink-0 text-xl">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-[var(--line-soft)] p-4">
          <div className="space-y-2">
            {labels.map((l) => {
              const status = statusOf(l, config);
              const schedule = l.isBase ? null : config.schedules.find((s) => s.id === l.id) ?? null;
              return (
                <div
                  className={`flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 ${
                    viewId === l.id ? "border-[var(--brand-primary)]" : "border-[var(--line-soft)]"
                  }`}
                  data-testid={`price-list-${l.isBase ? "base" : l.effectiveFrom}`}
                  key={l.id}
                >
                  <PriceListChip label={l.label} />
                  <span className="text-sm text-[var(--text-muted)]">
                    {l.isBase
                      ? l.through
                        ? `Treatment Macros Prices · Through ${l.through}`
                        : "Treatment Macros Prices"
                      : `Effective ${l.effectiveFrom}${l.through ? ` · Through ${l.through}` : ""}`}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text-main)]">{status}</span>
                  <div className="ml-auto flex gap-2">
                    {(config.schedules.length > 0 || !l.isBase) && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setViewId(viewId === l.id ? null : l.id)}
                        type="button"
                      >
                        {viewId === l.id ? "Close" : !l.isBase && status !== "Past" ? "Edit Prices" : "View Prices"}
                      </button>
                    )}
                    {schedule && status === "Upcoming" && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          if (await appConfirm(`Remove the ${l.label} price list (effective ${l.effectiveFrom})?`)) {
                            if (viewId === l.id) setViewId(null);
                            removeSchedule(l.id);
                          }
                        }}
                        type="button"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {!adding ? (
            <button className="btn btn-primary" onClick={() => { setAdding(true); setError(""); }} type="button">
              Add Price Schedule
            </button>
          ) : (
            <div className="space-y-3 rounded-lg border border-[var(--line-soft)] p-3" data-testid="add-price-schedule">
              <div className="flex flex-wrap items-end gap-3">
                <label className="grid gap-1">
                  <span className={treatmentColLabel}>Effective Date</span>
                  <UsDateInput onChange={setDraftDate} value={draftDate} />
                </label>
                {draftLabel && <PriceListChip label={draftLabel} />}
                <div className="ml-auto flex gap-2">
                  <button className="btn btn-secondary" onClick={() => { setAdding(false); setDraftDate(""); setError(""); }} type="button">
                    Cancel
                  </button>
                  <button className="btn btn-primary" onClick={handleCopyCurrentPrices} type="button">
                    Copy Current Prices
                  </button>
                </div>
              </div>
              <p className="tone-warn rounded-lg border px-3 py-2 text-xs">
                Only visits on or after the Effective Date use the new prices. Visits before it keep the current prices, and charges already saved never change.
              </p>
              {draftInPast && (
                <p className="tone-warn rounded-lg border px-3 py-2 text-xs">
                  This date has already passed. New charges added to visits on or after it will use the new prices.
                </p>
              )}
              {error && <p className="text-sm font-semibold text-[#b43b34]">{error}</p>}
            </div>
          )}

          {viewing && (
            <div className="space-y-3" data-testid="price-list-table">
              <div className="flex flex-wrap items-center gap-2">
                <PriceListChip label={viewing.label} suffix="Prices" />
                {!editable && <span className="text-xs font-semibold text-[var(--text-muted)]">Read Only</span>}
              </div>
              {viewing.isBase && (
                <p className="tone-info rounded-lg border px-3 py-2 text-xs">
                  These are the Treatment Macros prices. Change them in Treatment Macros above.
                </p>
              )}
              {viewingSchedule && viewingStatus === "In Use Now" && (
                <p className="tone-warn rounded-lg border px-3 py-2 text-xs">
                  This list is in use now. Price changes only apply to charges added from now on. Charges already saved keep their prices.
                </p>
              )}
              <div className="overflow-x-auto">
                <div className={treatmentTableGrid}>
                  <div className={`${treatmentTableRow} border-b border-[var(--line-soft)] py-2`}>
                    <span className={treatmentColLabel}>Treatment Name</span>
                    <span className={treatmentColLabel}>CPT Code</span>
                    <span className={`${treatmentColLabel} text-center`}>Mod</span>
                    <span className={treatmentColLabel}>Price ($)</span>
                    <span className={`${treatmentColLabel} text-center`}>Units</span>
                    <span className={treatmentColLabel}>{viewing.isBase ? "" : "Before ($)"}</span>
                    <span className={treatmentColLabel}>{viewing.isBase ? "" : "Change"}</span>
                  </div>
                  {billingMacros.treatments.map((t) => {
                    const price = viewingSchedule ? priceIn(viewingSchedule, t.id, t.unitPrice) : t.unitPrice;
                    const before = priceIn(previousSchedule, t.id, t.unitPrice);
                    const change = price - before;
                    return (
                      <div className={`${treatmentTableRow} items-center border-b border-[var(--line-soft)] py-1.5 text-sm`} key={t.id}>
                        <span className="truncate font-semibold">{t.name}</span>
                        <span>{t.procedureCode}</span>
                        <span className="text-center">{t.modifier || "--"}</span>
                        {editable && viewingSchedule ? (
                          <NumberInput
                            aria-label={`${t.name} Price ($)`}
                            className={`${treatmentField} px-2 py-1`}
                            fallback={0}
                            min={0}
                            onChange={(n) => setSchedulePrice(viewingSchedule.id, "treatment", t.id, n)}
                            step="0.01"
                            value={price}
                          />
                        ) : (
                          <span className="tabular-nums">{money(price)}</span>
                        )}
                        <span className="text-center">{t.defaultUnits}</span>
                        <span className="tabular-nums text-[var(--text-muted)]">{viewing.isBase ? "" : money(before)}</span>
                        <span className={`tabular-nums text-xs font-semibold ${change === 0 ? "text-[var(--text-muted)]" : "text-[var(--text-main)]"}`}>
                          {viewing.isBase ? "" : change === 0 ? "Same" : `${change > 0 ? "+" : "−"}${money(Math.abs(change))}`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {billingMacros.packages.length > 0 && (
                <div className="overflow-x-auto">
                  <div className={treatmentTableGrid}>
                    <div className={`${treatmentTableRow} border-b border-[var(--line-soft)] py-2`}>
                      <span className={`${treatmentColLabel} col-span-3`}>Package Name</span>
                      <span className={treatmentColLabel}>Price ($)</span>
                      <span className={`${treatmentColLabel} text-center`}>Visits</span>
                      <span className={treatmentColLabel}>{viewing.isBase ? "" : "Before ($)"}</span>
                      <span className={treatmentColLabel}>{viewing.isBase ? "" : "Change"}</span>
                    </div>
                    {billingMacros.packages.map((p) => {
                      const price = viewingSchedule ? packagePriceIn(viewingSchedule, p.id, p.discountedPrice) : p.discountedPrice;
                      const before = packagePriceIn(previousSchedule, p.id, p.discountedPrice);
                      const change = price - before;
                      return (
                        <div className={`${treatmentTableRow} items-center border-b border-[var(--line-soft)] py-1.5 text-sm`} key={p.id}>
                          <span className="col-span-3 truncate font-semibold">{p.family ? `${p.family} — ${p.name}` : p.name}</span>
                          {editable && viewingSchedule ? (
                            <NumberInput
                              aria-label={`${p.name} Price ($)`}
                              className={`${treatmentField} px-2 py-1`}
                              fallback={0}
                              min={0}
                              onChange={(n) => setSchedulePrice(viewingSchedule.id, "package", p.id, n)}
                              step="0.01"
                              value={price}
                            />
                          ) : (
                            <span className="tabular-nums">{money(price)}</span>
                          )}
                          <span className="text-center">{p.totalVisits}</span>
                          <span className="tabular-nums text-[var(--text-muted)]">{viewing.isBase ? "" : money(before)}</span>
                          <span className="tabular-nums text-xs font-semibold text-[var(--text-muted)]">
                            {viewing.isBase ? "" : change === 0 ? "Same" : `${change > 0 ? "+" : "−"}${money(Math.abs(change))}`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          {config.schedules.length === 0 && !adding && (
            <p className="text-xs text-[var(--text-muted)]">
              No dated price lists yet. Every visit uses the Treatment Macros prices.
            </p>
          )}
        </div>
      )}
    </article>
  );
}
