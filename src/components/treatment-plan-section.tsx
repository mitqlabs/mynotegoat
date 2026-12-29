"use client";

import { useEffect, useMemo, useState } from "react";
import { useTreatmentPlans } from "@/hooks/use-treatment-plans";
import { useTreatmentPlanSettings } from "@/hooks/use-treatment-plan-settings";
import { useScheduleSettings } from "@/hooks/use-schedule-settings";
import { useMacroTemplates } from "@/hooks/use-macro-templates";
import { UsDateInput, formatUsDateInput, isoToUsDate } from "@/components/us-date-input";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";
import type { MacroQuestion } from "@/lib/macro-templates";
import {
  carryoverDates,
  cloneTreatmentPlanContent,
  isDecompressionMacroName,
  newPlanFormDefaults,
  pickCarryoverSourcePlan,
  type WeekdayRegion,
  type DecompressionProgression,
  isDecompressionSinglePickLabel,
  countScheduledVisitsInRange,
} from "@/lib/treatment-plans";
import {
  isLateralityQuestionLabel,
  pluralizeRegionName,
} from "@/lib/plan-region-lines";
import { appConfirm } from "@/components/app-dialog";
import { groupDecompressionSegments } from "@/lib/decompression-segments";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function getTodayUsDate(): string {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${m}/${d}/${String(now.getFullYear())}`;
}

/** US MM/DD/YYYY → sortable YYYYMMDD number, or null if malformed. */
function usDateToStamp(us: string): number | null {
  const m = us.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return Number(m[3]) * 10000 + Number(m[1]) * 100 + Number(m[2]);
}

/** US MM/DD/YYYY → weekday (0=Sun … 6=Sat), computed at local midnight so it
 *  matches the encounter/plan weekday logic. Null if malformed. */
function usDateWeekday(us: string): number | null {
  const m = us.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])).getDay();
}

type PlanRegion = {
  macroId: string;
  name: string;
  /** Heading shown above the treatment chips (the treatments question's label;
   *  defaults to "Region" for the Spinal Decompression macro). */
  treatmentsLabel: string;
  treatments: string[];
  otherQuestions: MacroQuestion[];
};

type Props = {
  patientId: string;
  appointments: ScheduleAppointmentRecord[];
};

export function TreatmentPlanSection({ patientId, appointments }: Props) {
  const { getPlansForPatient, addPlan, updatePlan, removePlan, copyDayRegions, setDayRegions } =
    useTreatmentPlans();
  const { settings } = useTreatmentPlanSettings();
  const { scheduleSettings } = useScheduleSettings();
  const { macroLibrary } = useMacroTemplates();

  const [open, setOpen] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [startDraft, setStartDraft] = useState(getTodayUsDate());
  const [endDraft, setEndDraft] = useState("");
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
  // Which plans have the Spinal Decompression card expanded (default collapsed).
  const [expandedDecompIds, setExpandedDecompIds] = useState<Set<string>>(new Set());
  // Regions showing their Left / Right rows. A region that already has
  // side-specific treatments opens on its own; this tracks the ones the
  // user has opened by hand.
  const [openSideRegions, setOpenSideRegions] = useState<Set<string>>(new Set());
  const [activeDay, setActiveDay] = useState(1); // Monday

  // Only offer the office's open days (from Schedule Settings → office hours).
  // Falls back to all seven if none are enabled (misconfigured/blank).
  const openDays = useMemo(() => {
    const enabled = scheduleSettings.officeHours
      .filter((h) => h.enabled)
      .map((h) => h.dayOfWeek);
    return enabled.length ? [...enabled].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6];
  }, [scheduleSettings.officeHours]);

  // Keep the selected day within the open set (e.g. if Monday is closed).
  useEffect(() => {
    if (!openDays.includes(activeDay)) setActiveDay(openDays[0]);
  }, [openDays, activeDay]);

  const plans = useMemo(
    () => getPlansForPatient(patientId),
    [getPlansForPatient, patientId],
  );

  // Resolve each configured region → the charge-linked treatments plus the
  // macro's OTHER options-questions (e.g. Left/Right) so they're pickable too.
  const regions = useMemo(() => {
    return settings.regionMacroIds
      .map((macroId) => {
        const macro = macroLibrary.templates.find((m) => m.id === macroId);
        if (!macro) return null;
        const treatmentsQuestion =
          macro.questions.find((qq) => qq.linksCharges) ??
          macro.questions.find((qq) => (qq.options?.length ?? 0) > 0);
        // Everything else that has options (skip free-text / date questions).
        const otherQuestions = macro.questions.filter(
          (qq) => qq.id !== treatmentsQuestion?.id && (qq.options?.length ?? 0) > 0,
        );
        const isDecomp = isDecompressionMacroName(macro.buttonName);
        return {
          macroId,
          name: macro.buttonName,
          treatmentsLabel:
            (treatmentsQuestion?.label ?? "").trim() || (isDecomp ? "Region" : ""),
          treatments: treatmentsQuestion?.options ?? [],
          otherQuestions,
        };
      })
      .filter((r): r is PlanRegion => Boolean(r));
  }, [settings.regionMacroIds, macroLibrary.templates]);

  // Decompression is configured once per plan (applies to every visit in
  // range); every other region stays weekday-based.
  const weekdayRegions = useMemo(
    () => regions.filter((r) => !isDecompressionMacroName(r.name)),
    [regions],
  );
  const decompDef = useMemo(
    () => regions.find((r) => isDecompressionMacroName(r.name)) ?? null,
    [regions],
  );

  // Appointment dates (US) with their visit type, for the start/end
  // quick-pick — so you know which visit you're picking. Sorted by date.
  const apptOptions = useMemo(() => {
    const seen = new Set<string>();
    const rows: { value: string; label: string; iso: string }[] = [];
    for (const a of appointments) {
      const us = isoToUsDate(a.date);
      if (!us) continue;
      const type = (a.appointmentType || "").trim();
      const k = `${us}|${type}`;
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push({ value: us, label: type ? `${us} — ${type}` : us, iso: a.date });
    }
    return rows.sort((x, y) => x.iso.localeCompare(y.iso));
  }, [appointments]);

  // "+ Treatment Plan" starts a BLANK plan: start date = today, end date
  // empty, no weekday regions / treatments / decompression from the last
  // plan (owner request, Dec 9 2026 — clearing a copied plan was annoying).
  // Copying the last plan is opt-in only, via the "Copy last plan" link in
  // the add form. Nothing is written until Create Plan.
  const carryoverSource = useMemo(() => pickCarryoverSourcePlan(plans), [plans]);
  const [copyLastPlan, setCopyLastPlan] = useState(false);
  const copyingFrom = copyLastPlan ? carryoverSource : null;

  const resetAddDrafts = (source: typeof carryoverSource) => {
    const suggested = source ? carryoverDates(source, openDays) : null;
    setStartDraft(suggested?.startDate || getTodayUsDate());
    setEndDraft(suggested?.endDate ?? "");
  };

  const openAddForm = () => {
    const defaults = newPlanFormDefaults(getTodayUsDate());
    setCopyLastPlan(defaults.copyLastPlan);
    setStartDraft(defaults.startDate);
    setEndDraft(defaults.endDate);
    setShowAdd(true);
  };

  const handleAdd = () => {
    if (!startDraft.trim() || !endDraft.trim()) return;
    const plan = addPlan(patientId, {
      startDate: startDraft,
      endDate: endDraft,
      ...(copyingFrom
        ? { content: cloneTreatmentPlanContent(copyingFrom), copiedFrom: copyingFrom }
        : {}),
    });
    setShowAdd(false);
    setCopyLastPlan(false);
    setStartDraft(getTodayUsDate());
    setEndDraft("");
    if (plan) setExpandedPlanId(plan.id);
  };

  return (
    <section className="panel-card p-4">
      <button
        className="flex w-full items-center justify-between rounded-xl bg-[#5b8f7d] px-3 py-2 text-lg font-semibold text-white"
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <span className="flex items-center gap-2">
          Treatment Plan
          {plans.length > 0 && (
            <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-xs font-bold">
              {plans.length}
            </span>
          )}
        </span>
        <span className="text-xl">{open ? "−" : "+"}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {settings.regionMacroIds.length === 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              No treatment regions set up yet. Add them in Settings → Macros → Treatment Plan
              Settings first.
            </p>
          )}

          {plans.map((plan) => {
            const isExpanded = expandedPlanId === plan.id;
            const dayRegions: WeekdayRegion[] = plan.days[activeDay] ?? [];
            const setDay = (next: WeekdayRegion[]) =>
              setDayRegions(patientId, plan.id, activeDay, next);
            // Appointments = this patient's appointments dated within the
            // plan's range, not counting Canceled or No Show (Scheduled,
            // Checked In, Checked Out and Reschedule all count). Mike 12/20:
            // the row shows just this one count, e.g. "11 Appts".
            const scheduledVisits = countScheduledVisitsInRange(
              appointments,
              plan.startDate,
              plan.endDate,
            );
            const startStamp = usDateToStamp(plan.startDate);
            const endStamp = usDateToStamp(plan.endDate);
            // Which weekdays actually have appointments booked inside this
            // plan's date range — so we can warn when a weekday is configured
            // but has no visits (e.g. Wednesday treatments with no Wed appts).
            const weekdaysWithAppts = new Set<number>();
            if (startStamp !== null && endStamp !== null) {
              for (const a of appointments) {
                const us = isoToUsDate(a.date);
                if (!us) continue;
                const s = usDateToStamp(us);
                if (s === null || s < startStamp || s > endStamp) continue;
                const wd = usDateWeekday(us);
                if (wd !== null) weekdaysWithAppts.add(wd);
              }
            }
            // Only trust the "no appointments" signal when we actually see
            // appointments in the range (otherwise they may just not be loaded).
            const hasApptData = weekdaysWithAppts.size > 0;
            const configuredDaysWithoutAppts = hasApptData
              ? openDays.filter(
                  (day) => (plan.days[day]?.length ?? 0) > 0 && !weekdaysWithAppts.has(day),
                )
              : [];
            return (
              <div key={plan.id} className="rounded-xl border border-[var(--line-soft)] bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">{plan.startDate || "—"}</span>
                    <span className="text-[var(--text-muted)]">to</span>
                    <span className="font-semibold">{plan.endDate || "—"}</span>
                    {scheduledVisits !== null && (
                      <span
                        className="rounded-full border border-[var(--line-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--text-muted)]"
                        title="Appointments within this plan's date range (excluding canceled and no-shows)"
                        data-testid={"treatment-plan-appt-count-" + plan.id}
                      >
                        {scheduledVisits} {scheduledVisits === 1 ? "Appt" : "Appts"}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setExpandedPlanId(isExpanded ? null : plan.id)}
                      type="button"
                    >
                      {isExpanded ? "Done" : "Edit"}
                    </button>
                    <button
                      className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700"
                      onClick={async () => {
                        if ((await appConfirm("Delete this treatment plan?"))) removePlan(patientId, plan.id);
                      }}
                      type="button"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-3 space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="grid gap-1">
                        <span className="text-xs font-semibold text-[var(--text-muted)]">Start</span>
                        <UsDateInput
                          className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm"
                          onChange={(v) => updatePlan(patientId, plan.id, { startDate: v })}
                          value={plan.startDate}
                        />
                      </label>
                      <label className="grid gap-1">
                        <span className="text-xs font-semibold text-[var(--text-muted)]">End</span>
                        <UsDateInput
                          className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm"
                          onChange={(v) => updatePlan(patientId, plan.id, { endDate: v })}
                          value={plan.endDate}
                        />
                      </label>
                    </div>

                    {/* Weekday selector — open office days only; a dot marks
                        days that have regions. The Copy-to control sits inline
                        at the end of the same row to save vertical space. */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {openDays.map((day) => {
                        const label = WEEKDAYS[day];
                        const configured = (plan.days[day]?.length ?? 0) > 0;
                        const noAppts = hasApptData && !weekdaysWithAppts.has(day);
                        // Disable empty dead days so they can't be configured.
                        // A dead day that already HAS treatments stays clickable
                        // so the user can open it and clear the stale setup.
                        const disabled = noAppts && !configured;
                        return (
                          <button
                            key={day}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                              activeDay === day
                                ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                                : noAppts
                                  ? "border-[var(--line-soft)] bg-[var(--bg-soft)] text-[var(--text-muted)] opacity-60"
                                  : "border-[var(--line-soft)] bg-white text-[var(--text-main)]"
                            } ${disabled ? "cursor-not-allowed" : ""}`}
                            disabled={disabled}
                            onClick={() => setActiveDay(day)}
                            title={
                              noAppts
                                ? `No appointments booked on ${label} in this date range`
                                : undefined
                            }
                            type="button"
                          >
                            {label}
                            {configured && (
                              <span className={activeDay === day ? "text-white" : "text-emerald-600"}> •</span>
                            )}
                          </button>
                        );
                      })}
                      {dayRegions.length > 0 && (
                        <span className="ml-auto flex flex-wrap items-center gap-1.5">
                        {openDays.length > 1 && (
                        <select
                          className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-xs font-semibold text-[var(--text-muted)]"
                          onChange={async (e) => {
                            const day = Number(e.target.value);
                            e.target.value = "";
                            if (!Number.isInteger(day)) return;
                            const targetHasRegions = (plan.days[day]?.length ?? 0) > 0;
                            const prompt = targetHasRegions
                              ? `${WEEKDAYS[day]} already has treatments. Overwrite them with ${WEEKDAYS[activeDay]}'s?`
                              : `Copy ${WEEKDAYS[activeDay]}'s setup to ${WEEKDAYS[day]}?`;
                            if (!(await appConfirm(prompt))) return;
                            copyDayRegions(patientId, plan.id, activeDay, day);
                            setActiveDay(day);
                          }}
                          title={`Copy ${WEEKDAYS[activeDay]}'s setup to another day`}
                          value=""
                        >
                          <option value="">Copy {WEEKDAYS[activeDay]} to…</option>
                          {openDays
                            .filter(
                              (day) =>
                                day !== activeDay &&
                                // Don't offer dead days (no appointments in range)
                                // as copy targets — copying treatments there is
                                // exactly the trap we're trying to prevent.
                                !(hasApptData && !weekdaysWithAppts.has(day)),
                            )
                            .map((day) => (
                              <option key={day} value={day}>
                                {WEEKDAYS[day]}
                              </option>
                            ))}
                        </select>
                        )}
                        <button
                          className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700"
                          onClick={async () => {
                            if (
                              (await appConfirm(`Clear all ${WEEKDAYS[activeDay]} treatments from this plan?`))
                            ) {
                              setDay([]);
                            }
                          }}
                          type="button"
                        >
                          Clear {WEEKDAYS[activeDay]}
                        </button>
                        </span>
                      )}
                    </div>

                    {/* Warn when a weekday has treatments configured but no
                        appointments booked in the range — those treatments will
                        never apply (e.g. Wednesday setup with no Wed visits). */}
                    {configuredDaysWithoutAppts.length > 0 && (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                        ⚠ No appointments in this date range on{" "}
                        <strong>
                          {configuredDaysWithoutAppts.map((d) => WEEKDAYS[d]).join(", ")}
                        </strong>
                        , but {configuredDaysWithoutAppts.length === 1 ? "it has" : "they have"}{" "}
                        treatments configured — those won&apos;t apply to any visit. Move them to a
                        day that has appointments, or book the visit.
                      </p>
                    )}

                    {/* Regions for the selected weekday. Decompression is not
                        here — it's configured once for the whole plan below. */}
                    <div className="space-y-2">
                      {weekdayRegions.length === 0 && (
                        <p className="text-xs text-[var(--text-muted)]">No regions configured.</p>
                      )}
                      {weekdayRegions.map((region) => {
                        const onDay = dayRegions.find((r) => r.macroId === region.macroId);
                        const included = Boolean(onDay);
                        const toggleRegion = () => {
                          setDay(
                            included
                              ? dayRegions.filter((r) => r.macroId !== region.macroId)
                              : [...dayRegions, { macroId: region.macroId, treatments: [] }],
                          );
                        };
                        const toggleTreatment = (t: string) => {
                          setDay(
                            dayRegions.map((r) =>
                              r.macroId === region.macroId
                                ? {
                                    ...r,
                                    treatments: r.treatments.includes(t)
                                      ? r.treatments.filter((x) => x !== t)
                                      : [...r.treatments, t],
                                  }
                                : r,
                            ),
                          );
                        };
                        // Switch this region to per-side. Whatever was already
                        // ticked is copied to BOTH sides rather than dropped,
                        // and the shared list is emptied — in per-side mode
                        // every treatment belongs to a named side, so there is
                        // no "both" row to keep in step with.
                        const startSides = () => {
                          setDay(
                            dayRegions.map((r) => {
                              if (r.macroId !== region.macroId) return r;
                              const answers = { ...(r.answers ?? {}) };
                              for (const question of region.otherQuestions) {
                                if (isLateralityQuestionLabel(question.label)) {
                                  delete answers[question.id];
                                }
                              }
                              const next = {
                                ...r,
                                treatments: [],
                                sideTreatments: {
                                  left: [...r.treatments],
                                  right: [...r.treatments],
                                },
                              };
                              if (Object.keys(answers).length) next.answers = answers;
                              else delete next.answers;
                              return next;
                            }),
                          );
                        };
                        // Back to one list for the whole region. Anything
                        // ticked on either side survives as the shared list.
                        const stopSides = () => {
                          setDay(
                            dayRegions.map((r) => {
                              if (r.macroId !== region.macroId) return r;
                              const merged = [
                                ...r.treatments,
                                ...(r.sideTreatments?.left ?? []),
                                ...(r.sideTreatments?.right ?? []),
                              ];
                              const next = { ...r, treatments: [...new Set(merged)] };
                              delete next.sideTreatments;
                              return next;
                            }),
                          );
                        };
                        // Tick a treatment for ONE side only. The shared list
                        // above stays what's done to both; these are the
                        // extras — shockwave to the right knee and nothing to
                        // the left. Empty side lists are dropped so the region
                        // goes back to behaving like a plain one.
                        const toggleSideTreatment = (side: "left" | "right", t: string) => {
                          setDay(
                            dayRegions.map((r) => {
                              if (r.macroId !== region.macroId) return r;
                              const sides = {
                                left: [...(r.sideTreatments?.left ?? [])],
                                right: [...(r.sideTreatments?.right ?? [])],
                              };
                              sides[side] = sides[side].includes(t)
                                ? sides[side].filter((x) => x !== t)
                                : [...sides[side], t];
                              const next = { ...r };
                              if (sides.left.length || sides.right.length) next.sideTreatments = sides;
                              else delete next.sideTreatments;
                              return next;
                            }),
                          );
                        };
                        // Toggle an answer to a non-treatment question (e.g.
                        // Left/Right). Single-select questions replace; multi
                        // toggle. Empty selection drops the key.
                        const toggleAnswer = (qid: string, option: string, multi: boolean) => {
                          setDay(
                            dayRegions.map((r) => {
                              if (r.macroId !== region.macroId) return r;
                              const current = r.answers?.[qid] ?? [];
                              const next = multi
                                ? current.includes(option)
                                  ? current.filter((x) => x !== option)
                                  : [...current, option]
                                : current.includes(option)
                                  ? []
                                  : [option];
                              const answers = { ...(r.answers ?? {}) };
                              if (next.length) answers[qid] = next;
                              else delete answers[qid];
                              return { ...r, answers };
                            }),
                          );
                        };
                        return (
                          <div
                            key={region.macroId}
                            className={`rounded-lg border p-2 ${
                              included ? "border-[var(--brand-primary)]" : "border-[var(--line-soft)]"
                            }`}
                          >
                            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                              <input checked={included} onChange={toggleRegion} type="checkbox" />
                              {region.name}
                            </label>
                            {included && region.treatments.length > 0 && region.treatmentsLabel && (
                              <div className="mt-1.5 pl-6 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                {region.treatmentsLabel}
                              </div>
                            )}
                            {included && region.treatments.length > 0 && (() => {
                              const sideKey = `${plan.id}:${activeDay}:${region.macroId}`;
                              const usingSides =
                                Boolean(onDay?.sideTreatments) || openSideRegions.has(sideKey);
                              const chip = (on: boolean) =>
                                `rounded-full border px-2 py-0.5 text-xs ${
                                  on
                                    ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_16%,transparent)] font-semibold text-[var(--brand-primary)] shadow-[inset_0_0_0_1px_var(--brand-primary)]"
                                    : "border-[var(--line-soft)] bg-white font-semibold text-[var(--text-main)]"
                                }`;
                              if (!usingSides) {
                                return (
                                  <div className="mt-1.5 flex flex-wrap gap-1.5 pl-6">
                                    {region.treatments.map((t) => (
                                      <button
                                        key={t}
                                        className={chip(onDay?.treatments.includes(t) ?? false)}
                                        onClick={() => toggleTreatment(t)}
                                        type="button"
                                      >
                                        {t}
                                      </button>
                                    ))}
                                  </div>
                                );
                              }
                              return (
                                <div className="mt-1.5 pl-6">
                                  {(["left", "right"] as const).map((side) => (
                                    <div className="mt-2 first:mt-0" key={`${sideKey}-${side}`}>
                                      <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--text-muted)]">
                                        {side === "left" ? "Left" : "Right"}
                                      </div>
                                      <div className="mt-1 flex flex-wrap gap-1.5">
                                        {region.treatments.map((t) => (
                                          <button
                                            key={`${side}-${t}`}
                                            className={chip(
                                              (onDay?.sideTreatments?.[side] ?? []).includes(t),
                                            )}
                                            onClick={() => toggleSideTreatment(side, t)}
                                            type="button"
                                          >
                                            {t}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              );
                            })()}

                            {included &&
                              region.otherQuestions.map((question) => {
                                // While a region is in per-side mode the side
                                // is decided by which row a treatment sits in
                                // — asking again here would let the two
                                // disagree. Keyed on the mode, not on whether
                                // anything has been ticked yet.
                                if (
                                  isLateralityQuestionLabel(question.label) &&
                                  (Boolean(onDay?.sideTreatments) ||
                                    openSideRegions.has(`${plan.id}:${activeDay}:${region.macroId}`))
                                ) {
                                  return null;
                                }
                                const selected = onDay?.answers?.[question.id] ?? [];
                                return (
                                  <div key={question.id} className="mt-1.5 pl-6">
                                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                      {question.label}
                                      {question.multiSelect ? "" : " (pick one)"}
                                    </div>
                                    {isLateralityQuestionLabel(question.label) && (
                                      <p className="mt-0.5 text-[10px] font-normal normal-case text-[var(--text-muted)]">
                                        Leave unpicked for both sides — the note reads{" "}
                                        {pluralizeRegionName(region.name)}.
                                      </p>
                                    )}
                                    <div className="mt-1 flex flex-wrap gap-1.5">
                                      {question.options.map((opt) => {
                                        const on = selected.includes(opt);
                                        return (
                                          <button
                                            key={opt}
                                            className={`rounded-full border px-2 py-0.5 text-xs ${
                                              on
                                                ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_16%,transparent)] font-semibold text-[var(--brand-primary)] shadow-[inset_0_0_0_1px_var(--brand-primary)]"
                                                : "border-[var(--line-soft)] bg-white font-semibold text-[var(--text-main)]"
                                            }`}
                                            onClick={() =>
                                              toggleAnswer(
                                                question.id,
                                                opt,
                                                Boolean(question.multiSelect),
                                              )
                                            }
                                            type="button"
                                          >
                                                  {opt}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}
                            {included &&
                              region.otherQuestions.some((question) =>
                                isLateralityQuestionLabel(question.label),
                              ) &&
                              (() => {
                                const sideKey = `${plan.id}:${activeDay}:${region.macroId}`;
                                const usingSides =
                                  Boolean(onDay?.sideTreatments) || openSideRegions.has(sideKey);
                                const left = onDay?.sideTreatments?.left ?? [];
                                const right = onDay?.sideTreatments?.right ?? [];
                                // Identical ticks on both sides are written as
                                // one bilateral line, so say so here rather
                                // than letting it be a surprise in the note.
                                const readsBilateral =
                                  usingSides &&
                                  left.length > 0 &&
                                  left.length === right.length &&
                                  left.every((treatment) => right.includes(treatment));
                                return (
                                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                                    <button
                                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                                        usingSides
                                          ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)] text-[var(--brand-primary)]"
                                          : "border-[var(--line-soft)] bg-white text-[var(--text-muted)] hover:border-[var(--brand-primary)] hover:text-[var(--brand-primary)]"
                                      }`}
                                      onClick={() => {
                                        setOpenSideRegions((current) => {
                                          const next = new Set(current);
                                          if (usingSides) next.delete(sideKey);
                                          else next.add(sideKey);
                                          return next;
                                        });
                                        if (usingSides) stopSides();
                                        else startSides();
                                      }}
                                      type="button"
                                    >
                                      {usingSides ? "One list for the region" : "Left / right separately"}
                                    </button>
                                    {readsBilateral && (
                                      <span className="text-[11px] text-[var(--text-muted)]">
                                        Same both sides — writes Bilateral {pluralizeRegionName(region.name)}.
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}
                          </div>
                        );
                      })}
                    </div>

                    {/* Spinal Decompression — configured ONCE for the whole plan
                        and auto-applied to every encounter in the date range. */}
                    {decompDef &&
                      (() => {
                        const dc = plan.decompression;
                        const dcRegion: WeekdayRegion =
                          dc?.region ?? { macroId: decompDef.macroId, treatments: [] };
                        const writeDecomp = (patch: Partial<DecompressionProgression>) =>
                          updatePlan(patientId, plan.id, {
                            decompression: {
                              startWeight: dc?.startWeight ?? "",
                              increase: dc?.increase ?? "",
                              cycles: dc?.cycles ?? "",
                              ...(dc?.maxWeight ? { maxWeight: dc.maxWeight } : {}),
                              ...(dc?.region ? { region: dc.region } : {}),
                              ...patch,
                            },
                          }, { immediate: false });
                        const toggleSegment = (t: string) => {
                          const cur = dcRegion.treatments;
                          writeDecomp({
                            region: {
                              ...dcRegion,
                              macroId: decompDef.macroId,
                              // One targeted segment per section: a new pick
                              // replaces the old; tapping the picked one clears it.
                              treatments: cur.includes(t) && cur.length === 1 ? [] : [t],
                            },
                          });
                        };
                        const toggleAnswer = (qid: string, opt: string, multi: boolean) => {
                          const cur = dcRegion.answers?.[qid] ?? [];
                          const nextArr = multi
                            ? cur.includes(opt)
                              ? cur.filter((x) => x !== opt)
                              : [...cur, opt]
                            : cur.includes(opt) && cur.length === 1
                              ? []
                              : [opt];
                          const answers = { ...(dcRegion.answers ?? {}) };
                          if (nextArr.length) answers[qid] = nextArr;
                          else delete answers[qid];
                          writeDecomp({
                            region: { ...dcRegion, macroId: decompDef.macroId, answers },
                          });
                        };
                        const startN = Number(dc?.startWeight);
                        const showPreview =
                          Number.isFinite(startN) && (dc?.startWeight ?? "").trim() !== "";
                        const incN = Number(dc?.increase);
                        const inc = Number.isFinite(incN) ? incN : 0;
                        const maxN = Number(dc?.maxWeight);
                        const hasMax =
                          (dc?.maxWeight ?? "").trim() !== "" && Number.isFinite(maxN);
                        const cap = (w: number) => (hasMax ? Math.min(w, maxN) : w);
                        const preview = showPreview
                          ? [0, 1, 2, 3, 4].map((i) => cap(startN + inc * i)).join(" → ")
                          : "";
                        const chip = (on: boolean) =>
                          `rounded-full border px-2 py-0.5 text-xs ${
                            on
                              ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_16%,transparent)] font-semibold text-[var(--brand-primary)] shadow-[inset_0_0_0_1px_var(--brand-primary)]"
                              : "border-[var(--line-soft)] bg-white font-semibold text-[var(--text-main)]"
                          }`;
                        const decompOpen = expandedDecompIds.has(plan.id);
                        const toggleDecompOpen = () =>
                          setExpandedDecompIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(plan.id)) next.delete(plan.id);
                            else next.add(plan.id);
                            return next;
                          });
                        const programQId = decompDef.otherQuestions[0]?.id;
                        const summary =
                          [
                            dcRegion.treatments.join(", "),
                            programQId ? (dcRegion.answers?.[programQId] ?? []).join(", ") : "",
                            (dc?.startWeight ?? "").trim()
                              ? `${dc?.startWeight}${
                                  (dc?.maxWeight ?? "").trim() ? `→${dc?.maxWeight}` : ""
                                } lbs`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || "Not set up yet — tap to configure";
                        return (
                          <div className="rounded-xl border border-[var(--brand-primary)] bg-white p-3">
                            <button
                              className="flex w-full items-center justify-between gap-2 text-left"
                              onClick={toggleDecompOpen}
                              type="button"
                            >
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold">{decompDef.name}</span>
                                {!decompOpen && (
                                  <span className="block truncate text-[11px] text-[var(--text-muted)]">
                                    {summary}
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 text-[var(--text-muted)]">
                                {decompOpen ? "▾" : "▸"}
                              </span>
                            </button>
                            {decompOpen && (
                            <>
                            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                              Applies to every visit in the date range — no weekday setup. Weight
                              steps up each visit; editable per encounter.
                            </p>
                            {decompDef.treatments.length > 0 && (
                              <>
                                {decompDef.treatmentsLabel && (
                                  <div className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                    {decompDef.treatmentsLabel} (pick one)
                                  </div>
                                )}
                                {(() => {
                                  const rows = groupDecompressionSegments(decompDef.treatments);
                                  const renderSegment = (t: string) => (
                                    <button
                                      key={t}
                                      className={chip(dcRegion.treatments.includes(t))}
                                      onClick={() => toggleSegment(t)}
                                      type="button"
                                    >
                                        {t}
                                    </button>
                                  );
                                  if (rows.cervical.length === 0 && rows.lumbar.length === 0) {
                                    return (
                                      <div className="mt-1 flex flex-wrap gap-1.5">
                                        {decompDef.treatments.map(renderSegment)}
                                      </div>
                                    );
                                  }
                                  return (
                                    <div className="mt-1 flex flex-col gap-1.5">
                                      {[rows.cervical, rows.lumbar, rows.other]
                                        .filter((row) => row.length > 0)
                                        .map((row, index) => (
                                          <div key={index} className="flex flex-wrap gap-1.5">
                                            {row.map(renderSegment)}
                                          </div>
                                        ))}
                                    </div>
                                  );
                                })()}
                              </>
                            )}
                            {decompDef.otherQuestions.map((question) => {
                              const selected = dcRegion.answers?.[question.id] ?? [];
                              return (
                                <div key={question.id} className="mt-2">
                                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                    {question.label}
                                    {question.multiSelect && !isDecompressionSinglePickLabel(question.label)
                                      ? ""
                                      : " (pick one)"}
                                  </div>
                                  <div className="mt-1 flex flex-wrap gap-1.5">
                                    {question.options.map((opt) => {
                                      const on = selected.includes(opt);
                                      return (
                                        <button
                                          key={opt}
                                          className={chip(on)}
                                          onClick={() =>
                                            toggleAnswer(
                                              question.id,
                                              opt,
                                              Boolean(question.multiSelect) &&
                                                !isDecompressionSinglePickLabel(question.label),
                                            )
                                          }
                                          type="button"
                                        >
                                              {opt}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                            <div className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                              Weight Progression
                            </div>
                            <div className="mt-1 flex flex-wrap items-end gap-2.5">
                              {(
                                [
                                  { key: "startWeight", label: "Start (lbs)" },
                                  { key: "increase", label: "Increase" },
                                  { key: "maxWeight", label: "Max (lbs)" },
                                  { key: "cycles", label: "Cycles" },
                                ] as const
                              ).map((field) => (
                                <label key={field.key} className="grid gap-0.5">
                                  <span className="text-[10px] font-medium text-[var(--text-muted)]">
                                    {field.label}
                                  </span>
                                  <input
                                    className="w-16 rounded-full border border-[var(--line-soft)] bg-white px-2.5 py-0.5 text-xs"
                                    inputMode="decimal"
                                    onChange={(e) => writeDecomp({ [field.key]: e.target.value })}
                                    placeholder="—"
                                    value={dc?.[field.key] ?? ""}
                                  />
                                </label>
                              ))}
                              {showPreview && (
                                <span className="pb-1 text-[11px] text-[var(--text-muted)]">
                                  {preview} …
                                </span>
                              )}
                            </div>
                            </>
                            )}
                          </div>
                        );
                      })()}
                  </div>
                )}
              </div>
            );
          })}

          {showAdd ? (
            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
              {carryoverSource && (
                <p className="mb-2 flex flex-wrap items-center gap-x-2 text-xs text-[var(--text-muted)]">
                  {copyingFrom ? (
                    <>
                      <span>
                        Copied from plan dated {copyingFrom.startDate || "—"} – {copyingFrom.endDate || "—"}
                      </span>
                      <button
                        className="font-semibold text-[var(--brand-primary)] underline-offset-2 hover:underline"
                        onClick={() => {
                          setCopyLastPlan(false);
                          resetAddDrafts(null);
                        }}
                        type="button"
                      >
                        Start blank
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="font-semibold text-[var(--brand-primary)] underline-offset-2 hover:underline"
                        onClick={() => {
                          setCopyLastPlan(true);
                          resetAddDrafts(carryoverSource);
                        }}
                        type="button"
                      >
                        Copy last plan ({carryoverSource.startDate || "—"} – {carryoverSource.endDate || "—"})
                      </button>
                    </>
                  )}
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1">
                  <span className="text-xs font-semibold text-[var(--text-muted)]">Start date</span>
                  <UsDateInput
                    className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm"
                    onChange={(v) => setStartDraft(v)}
                    value={startDraft}
                  />
                  {apptOptions.length > 0 && (
                    <select
                      className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-xs"
                      onChange={(e) => e.target.value && setStartDraft(formatUsDateInput(e.target.value))}
                      value=""
                    >
                      <option value="">…or pick a visit date</option>
                      {apptOptions.map((o, i) => (
                        <option key={`${o.value}-${i}`} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
                <label className="grid gap-1">
                  <span className="text-xs font-semibold text-[var(--text-muted)]">End date</span>
                  <UsDateInput
                    className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm"
                    onChange={(v) => setEndDraft(v)}
                    value={endDraft}
                  />
                  {apptOptions.length > 0 && (
                    <select
                      className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-xs"
                      onChange={(e) => e.target.value && setEndDraft(formatUsDateInput(e.target.value))}
                      value=""
                    >
                      <option value="">…or pick a visit date</option>
                      {apptOptions.map((o, i) => (
                        <option key={`${o.value}-${i}`} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                </label>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  className="btn btn-primary disabled:opacity-40"
                  disabled={!startDraft.trim() || !endDraft.trim()}
                  onClick={handleAdd}
                  type="button"
                >
                  Create Plan
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => setShowAdd(false)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              className="btn btn-primary"
              onClick={openAddForm}
              type="button"
            >
              + Treatment Plan
            </button>
          )}
        </div>
      )}
    </section>
  );
}
