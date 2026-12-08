"use client";

import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isoToShortUs } from "@/lib/additional-dois";
import type { DischargeInfo } from "@/lib/discharge-date";
import { toUsDateCanonical } from "@/lib/follow-up-queue";

const QUICK_GLANCE_OPEN_KEY = "casemate.quick-glance.open.v1";

function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readQuickGlanceOpen(): boolean {
  try {
    return window.localStorage.getItem(QUICK_GLANCE_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

type ImagingSummaryEntry = Record<string, unknown>;

function readStringField(entry: ImagingSummaryEntry, ...keys: string[]): string {
  for (const key of keys) {
    const value = entry[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

// Region labels (set in patient-case-file). These mirror the
// `lateralityEnabledRegions` set used on the patient page so this
// function and the patient-page summary stay in sync without a
// shared module dependency.
const LATERALIZABLE_REGIONS = new Set([
  "shoulder", "elbow", "wrist", "hand",
  "hip", "knee", "ankle", "foot",
]);
const FLEX_EXT_REGIONS = new Set(["cervical", "thoracic", "lumbar"]);

function readRegionsList(entry: ImagingSummaryEntry): string {
  const regions = entry.regions;
  if (!Array.isArray(regions) || regions.length === 0) return "";
  // Pull the laterality + flex/ext maps off the entry so labels like
  // "Knee" become "Knee (L)" / "Knee (R)" / "Knee (BL)" — the user
  // needs to know WHICH knee was imaged when reading the encounter
  // sidebar, not just that some knee was.
  const lateralityByRegion = (entry.lateralityByRegion ?? {}) as Record<string, string>;
  const flexExtRaw = entry.flexExtRegions;
  const flexExtSet = new Set(
    Array.isArray(flexExtRaw) ? flexExtRaw.filter((r): r is string => typeof r === "string") : [],
  );
  return regions
    .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
    .map((region) => {
      const key = region.trim().toLowerCase();
      const lat = LATERALIZABLE_REGIONS.has(key) ? lateralityByRegion[region] : undefined;
      const flexExt = FLEX_EXT_REGIONS.has(key) && flexExtSet.has(region);
      let label = region;
      if (lat) label += ` (${lat})`;
      if (flexExt) label += " (Flex/Ext)";
      return label;
    })
    .join(", ");
}

type StatusTally = { total: number; scheduled: number; checkedIn: number; checkedOut: number; canceled: number; noShow: number };

/** Per visit type: scheduled / checked in / checked out / canceled / no show. */
function countAppointmentStatuses(
  appointments: Array<{ appointmentType: string; status: string }> | undefined,
): { types: Array<[string, StatusTally]>; totals: StatusTally } {
  const blank = (): StatusTally => ({ total: 0, scheduled: 0, checkedIn: 0, checkedOut: 0, canceled: 0, noShow: 0 });
  const byType = new Map<string, StatusTally>();
  const totals = blank();
  for (const appt of appointments ?? []) {
    if (!appt) continue;
    const type = (typeof appt.appointmentType === "string" ? appt.appointmentType : "Other").trim() || "Other";
    const c = byType.get(type) ?? blank();
    const bump = (key: "scheduled" | "checkedIn" | "checkedOut" | "canceled" | "noShow") => {
      c[key] += 1;
      totals[key] += 1;
    };
    c.total += 1;
    totals.total += 1;
    if (appt.status === "Scheduled") bump("scheduled");
    else if (appt.status === "Check In") bump("checkedIn");
    else if (appt.status === "Check Out") bump("checkedOut");
    else if (appt.status === "Canceled") bump("canceled");
    else if (appt.status === "No Show") bump("noShow");
    byType.set(type, c);
  }
  return {
    types: [...byType.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0])),
    totals,
  };
}

/** Keep only real objects: a null or malformed referral row never crashes the page. */
function asEntries(entries: unknown[] | undefined | null): ImagingSummaryEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is ImagingSummaryEntry => !!entry && typeof entry === "object" && !Array.isArray(entry));
}

/**
 * Quick Glance — the case at a glance, shared by the patient page and the
 * Encounters side-rail so the two never drift apart: DOI, IE and billed total, then
 * each X-Ray / MRI / Specialist referral with only its Sent and Completed
 * dates. A missing Completed date means it isn't done. Refused referrals are
 * marked. Everything else (received, reviewed, findings) lives in the
 * patient file.
 */
export function QuickGlance({
  doi,
  additionalDois,
  ie,
  discharge,
  billed,
  xrayReferrals,
  mriReferrals,
  specialistReferrals,
  appointments,
  legacyReviewed,
  compact = false,
  caseRefused,
  rbSent,
}: {
  doi: string;
  /** Extra dates of injury on this same record (ISO), shown under the main DOI. */
  additionalDois?: string[];
  ie: string;
  /** The Discharge box date (lib/discharge-date): saved, else the attended Discharge visit. */
  discharge?: DischargeInfo;
  billed: number;
  xrayReferrals?: unknown[];
  mriReferrals?: unknown[];
  specialistReferrals?: unknown[];
  /** This patient's appointments, for the per-type status counts. */
  appointments?: Array<{ appointmentType: string; status: string }>;
  /** Legacy reviewed dates from the patient matrix (older imported charts). */
  legacyReviewed?: { xray?: string; mri?: string };
  /**
   * One thin row for the encounter header: the same data, the same ✓ styling,
   * but no panel, no toggle and no appointment counts. Hover or tap an item
   * for its full details.
   */
  compact?: boolean;
  /** Case-level "Patient Refused" boxes (follow-up overrides), per category. */
  caseRefused?: RefusedCategories;
  /** The case's R&B (Report & Bill) sent date, shown right after DC. */
  rbSent?: string;
}) {
  // Per visit type: scheduled / checked in / checked out / canceled — the same
  // black / blue / green / red the patient page's appointment chips use.
  const apptCounts = countAppointmentStatuses(appointments);
  const savedOpen = useSyncExternalStore(subscribeToStorage, readQuickGlanceOpen, () => true);
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const open = openOverride ?? savedOpen;
  const toggleOpen = () => {
    const next = !open;
    setOpenOverride(next);
    try {
      window.localStorage.setItem(QUICK_GLANCE_OPEN_KEY, next ? "1" : "0");
    } catch {
      // Per-browser convenience only.
    }
  };
  const doiLabel = toUsDateCanonical(doi ?? "");
  const ieLabel = toUsDateCanonical(ie ?? "");
  type Row = {
    key: string;
    what: string;
    /** Facility or provider only (no regions): the short label in compact mode. */
    name: string;
    regions: string;
    sent: string;
    completed: string;
    reviewed: string;
    refused: boolean;
    /** Only a case-level Patient Refused mark, with no referral behind it. */
    statusOnly?: string;
  };
  const reviewedOf = (entry: ImagingSummaryEntry) =>
    toUsDateCanonical(readStringField(entry, "reportReviewedDate", "reviewedDate", "reviewed"));
  const imagingRows = (entries: unknown[] | undefined, markCt: boolean): Row[] =>
    asEntries(entries).map((entry, index) => ({
      key: readStringField(entry, "id") || String(index),
      what: [
        markCt && readStringField(entry, "modalityLabel") === "CT" ? "CT" : "",
        readStringField(entry, "center"),
        readRegionsList(entry),
      ]
        .filter(Boolean)
        .join(" · "),
      name: [markCt && readStringField(entry, "modalityLabel") === "CT" ? "CT" : "", readStringField(entry, "center")]
        .filter(Boolean)
        .join(" · "),
      regions: readRegionsList(entry),
      sent: toUsDateCanonical(readStringField(entry, "sentDate", "sent")),
      completed: toUsDateCanonical(readStringField(entry, "doneDate", "completedDate")),
      reviewed: reviewedOf(entry),
      refused: entry.patientRefused === true,
    }));
  // Older charts kept the imaging reviewed date only on the patient matrix
  // (xrayReviewed / mriReviewed). Use it for the most recent referral when
  // that referral has none of its own — same fallback the old box used.
  const withLegacyReviewed = (rows: Row[], legacy?: string): Row[] => {
    const fallback = toUsDateCanonical(legacy ?? "");
    if (!fallback || rows.length === 0 || rows[rows.length - 1].reviewed) return rows;
    return rows.map((row, i) => (i === rows.length - 1 ? { ...row, reviewed: fallback } : row));
  };
  const groups: Array<[string, Row[]]> = [
    ["XR", withLegacyReviewed(imagingRows(xrayReferrals, false), legacyReviewed?.xray)],
    ["MR", withLegacyReviewed(imagingRows(mriReferrals, true), legacyReviewed?.mri)],
    [
      "PM",
      asEntries(specialistReferrals).map((entry, index) => ({
        key: readStringField(entry, "id") || String(index),
        what: readStringField(entry, "specialist", "name"),
        name: readStringField(entry, "specialist", "name"),
        regions: "",
        sent: toUsDateCanonical(readStringField(entry, "sentDate", "sent")),
        completed: toUsDateCanonical(readStringField(entry, "completedDate")),
        reviewed: reviewedOf(entry),
        refused: entry.patientRefused === true,
      })),
    ],
  ];

  const dash = <span className="text-[var(--text-muted)]">—</span>;
  const rbLabel = toUsDateCanonical(rbSent ?? "");
  for (const [label, rows] of groups) {
    const status = categoryStatusLabel(label, caseRefused);
    if (!status) continue;
    if (rows.length === 0) {
      rows.push({ key: "case-status", what: "", name: "", regions: "", sent: "", completed: "", reviewed: "", refused: false, statusOnly: status });
    } else if (status === "Patient Refused") {
      for (const row of rows) row.refused = true;
    }
  }

  if (compact) {
    return (
      <QuickGlanceCompactRow
        billed={billed}
        rbLabel={rbLabel}
        discharge={discharge}
        doiLabel={doiLabel}
        groups={groups}
        ieLabel={ieLabel}
      />
    );
  }

  return (
    <article className="panel-card p-3">
      <button
        className="flex w-full items-center justify-between rounded-xl section-bar px-3 py-2 text-lg font-semibold text-white"
        onClick={toggleOpen}
        type="button"
      >
        <span>Quick Glance</span>
        <span className="text-xl">{open ? "−" : "+"}</span>
      </button>
      {open && (
      // Container query: appointments sit to the RIGHT when the card is wide
      // enough (patient page) and stack underneath in a narrow column
      // (Encounters side-rail), where side by side would be cramped.
      <div className="@container mt-3">
      <div className="grid gap-5 @xl:grid-cols-[minmax(0,1fr)_minmax(17rem,24rem)] @xl:gap-6">
      <div className="min-w-0">
      <div className={`grid ${discharge ? "grid-cols-5" : "grid-cols-4"} gap-2 rounded-lg bg-[var(--bg-soft)] px-2 py-1.5 text-xs`}>
        <div>
          <div className="font-semibold text-[var(--text-muted)]">DOI</div>
          <div className="font-semibold tabular-nums">{doiLabel || dash}</div>
          {(additionalDois ?? []).map((iso) => (
            <div className="font-semibold tabular-nums" data-quick-glance="additional-doi" key={iso} title="Additional date of injury">
              + {isoToShortUs(iso)}
            </div>
          ))}
        </div>
        <div>
          <div className="font-semibold text-[var(--text-muted)]">IE</div>
          <div className="font-semibold tabular-nums">{ieLabel || dash}</div>
        </div>
        {discharge && (
          <div data-quick-glance="discharge">
            <div className="font-semibold text-[var(--text-muted)]">DC</div>
            {discharge.date ? (
              <div
                className="font-semibold tabular-nums"
                title={
                  discharge.source === "visit" && discharge.visit
                    ? `Date of the Discharge visit (${discharge.visit.status})`
                    : "From the Discharge box (Additional Details)"
                }
              >
                {discharge.date}
              </div>
            ) : discharge.scheduled ? (
              <div
                className="tabular-nums text-[var(--text-muted)]"
                title={
                  discharge.scheduled.past
                    ? "Discharge visit still marked Scheduled (not checked in or out)"
                    : "Discharge visit scheduled"
                }
              >
                Sched. {discharge.scheduled.date}
              </div>
            ) : (
              <div className="font-semibold">{dash}</div>
            )}
          </div>
        )}
        <div data-quick-glance="rb">
          <div className="font-semibold text-[var(--text-muted)]">R&amp;B</div>
          <div className="font-semibold tabular-nums">{rbLabel || dash}</div>
        </div>
        <div>
          <div className="font-semibold text-[var(--text-muted)]">Billed</div>
          <div className="font-semibold tabular-nums">
            {billed > 0 ? billed.toLocaleString("en-US", { style: "currency", currency: "USD" }) : dash}
          </div>
        </div>
      </div>
      <div className="mt-2 grid gap-2 text-xs">
        {groups.map(([label, rows]) => (
          <div key={label} className="grid grid-cols-[1.75rem_1fr] gap-2">
            <span className="pt-0.5 font-semibold text-[var(--text-muted)]">{label}</span>
            <div className="grid gap-1.5">
              {rows.length === 0 ? (
                dash
              ) : (
                rows.map((row) => row.statusOnly ? (
                  <div key={row.key}><StatusLabel text={row.statusOnly ?? ""} /></div>
                ) : (
                  <div key={row.key}>
                    <div className="font-semibold">{row.what || <span className="text-[var(--text-muted)]">Referral</span>}</div>
                    <div className="flex flex-wrap gap-x-3 tabular-nums">
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--text-muted)]">Sent </span>
                        {row.sent || dash}
                      </span>
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--text-muted)]">Completed </span>
                        {row.refused ? (
                          <span className="font-semibold text-[#b43b34]">Patient Refused</span>
                        ) : row.completed ? (
                          <span className="font-semibold text-[#047857] qg-done">✓ {row.completed}</span>
                        ) : (
                          dash
                        )}
                      </span>
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--text-muted)]">Reviewed </span>
                        {row.reviewed ? (
                          <span className="font-semibold text-[var(--brand-ink)]">✓ {row.reviewed}</span>
                        ) : (
                          dash
                        )}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ))}
      </div>
      </div>
      {appointments && (
        <div className="border-t border-[var(--line-soft)] pt-3 text-sm @xl:border-t-0 @xl:border-l @xl:pt-0 @xl:pl-6">
          <div className="mb-2 font-semibold text-[var(--text-muted)]">Appointments</div>
          {apptCounts.types.length === 0 ? (
            dash
          ) : (
            <div className="grid gap-2">
              {apptCounts.types.map(([type, c]) => (
                <div className="flex items-baseline justify-between gap-4" key={type}>
                  <span className="min-w-0 truncate">{type}</span>
                  <StatusCounts counts={c} />
                </div>
              ))}
              <div className="mt-1 flex items-baseline justify-between gap-4 border-t border-[var(--line-soft)] pt-2 font-semibold">
                <span>Total</span>
                <StatusCounts counts={apptCounts.totals} />
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Scheduled / Checked In / Checked Out / Canceled{apptCounts.totals.noShow > 0 ? " / No Show" : ""}
              </div>
            </div>
          )}
        </div>
      )}
      </div>
      </div>
      )}
    </article>
  );
}

export type CaseLevelFlags = { patientRefused?: boolean; completedPriorCare?: boolean; notNeeded?: boolean };
export type RefusedCategories = { xray?: CaseLevelFlags; mri?: CaseLevelFlags; specialist?: CaseLevelFlags };

/**
 * The case-level status ticked for this XR / MR / PM label (the Patient Refused /
 * Completed Prior Care / No X-Ray / No MRI / No Spcl boxes on the case page), or ""
 * when none. Same order the case page uses for an empty imaging list.
 */
function categoryStatusLabel(label: string, flags?: RefusedCategories): string {
  const f = !flags ? undefined : label === "XR" ? flags.xray : label === "MR" ? flags.mri : flags.specialist;
  if (!f) return "";
  if (f.completedPriorCare) return "Completed Prior Care";
  if (f.patientRefused) return "Patient Refused";
  if (f.notNeeded) return label === "XR" ? "No X-Ray" : label === "MR" ? "No MRI" : "No Spcl";
  return "";
}

/** Red status text, shared by every Quick Glance view. */
function StatusLabel({ text }: { text: string }) {
  return <span className="whitespace-nowrap font-semibold text-[#e0796f]">{text}</span>;
}


type CompactRow = {
  key: string;
  what: string;
  name: string;
  regions: string;
  sent: string;
  completed: string;
  reviewed: string;
  refused: boolean;
  statusOnly?: string;
};

/** MM/DD/YYYY -> MM/DD/YY so the one-line header stays thin. */
function shortDate(label: string): string {
  const m = label.match(/^(\d{2})\/(\d{2})\/\d{2}(\d{2})$/);
  return m ? `${m[1]}/${m[2]}/${m[3]}` : label;
}

/**
 * The compact form of Quick Glance (the encounter header). Fed by the exact
 * same rows QuickGlance builds for the full panel, so a date can never differ
 * between the two. Hover (or tap) an XR / MR / PM item for its full details.
 */
function QuickGlanceCompactRow({
  doiLabel,
  ieLabel,
  discharge,
  billed,
  groups,
  rbLabel,
}: {
  doiLabel: string;
  ieLabel: string;
  discharge?: DischargeInfo;
  billed: number;
  groups: Array<[string, CompactRow[]]>;
  rbLabel: string;
}) {
  type DetailsTarget = { key: string; item: HTMLElement; row: HTMLElement | null };
  const [hover, setHover] = useState<DetailsTarget | null>(null);
  const [pinned, setPinned] = useState<DetailsTarget | null>(null);
  // Only while an item's details are pinned open: a tap anywhere outside an
  // item closes them.
  const open = pinned !== null;
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as HTMLElement | null)?.closest?.("[data-qg-item]")) setPinned(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const dash = <span className="text-[var(--text-muted)]">—</span>;
  const dcText = discharge?.date
    ? discharge.date
    : discharge?.scheduled
      ? `Sched. ${discharge.scheduled.date}`
      : "";
  const plain = (label: string, value: ReactNode) => (
    <span className="whitespace-nowrap">
      <span className="text-[var(--text-muted)]">{label} </span>
      <span className="font-semibold tabular-nums">{value}</span>
    </span>
  );
  const dates = (row: CompactRow, full: boolean) => {
    const fmt = full ? (v: string) => v : shortDate;
    return (
      <>
        <span className="whitespace-nowrap">
          <span className="text-[var(--text-muted)]">Sent </span>
          <span className="tabular-nums">{row.sent ? fmt(row.sent) : dash}</span>
        </span>
        <span className="whitespace-nowrap">
          <span className="text-[var(--text-muted)]">Completed </span>
          {row.refused ? (
            <span className="font-semibold text-[#b43b34]">Patient Refused</span>
          ) : row.completed ? (
            <span className="font-semibold tabular-nums text-[#047857] qg-done">✓ {fmt(row.completed)}</span>
          ) : (
            dash
          )}
        </span>
        <span className="whitespace-nowrap">
          <span className="text-[var(--text-muted)]">Reviewed </span>
          {row.reviewed ? (
            <span className="font-semibold tabular-nums text-[var(--brand-ink)]">✓ {fmt(row.reviewed)}</span>
          ) : (
            dash
          )}
        </span>
      </>
    );
  };

  return (
    <div
      className="flex flex-col items-start gap-y-1 rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2.5 py-1.5 text-xs"
      data-quick-glance="compact"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        {plain("DOI", doiLabel ? shortDate(doiLabel) : dash)}
        {plain("IE", ieLabel ? shortDate(ieLabel) : dash)}
        {discharge && plain("DC", dcText ? shortDate(dcText) : dash)}
        <span data-quick-glance="rb">{plain("R&B", rbLabel ? shortDate(rbLabel) : dash)}</span>
        {plain("Billed", billed > 0 ? billed.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }) : dash)}
      </div>
      <div className="grid max-w-full grid-cols-[1.75rem_minmax(0,auto)_minmax(0,auto)_auto_auto_auto] items-baseline gap-x-3 gap-y-0.5">
        {groups.flatMap(([label, rows]) =>
          rows.length === 0
            ? [
                <span className="col-span-6 grid grid-cols-subgrid items-baseline" key={label}>
                  <span className="font-semibold text-[var(--text-muted)]">{label}</span>
                  <span>{dash}</span>
                  <span />
                  <span />
                  <span />
                  <span />
                </span>,
              ]
            : rows.map((row, index) => {
                const itemKey = `${label}:${row.key}`;
                const showing = hover?.key === itemKey || pinned?.key === itemKey;
                const details = pinned?.key === itemKey ? pinned : hover;
                const cell = "whitespace-nowrap";
                return (
                  <span
                    className="col-span-6 grid grid-cols-subgrid items-baseline"
                    data-qg-item
                    key={itemKey}
                    onMouseEnter={(event) => {
                      const item = event.currentTarget;
                      setHover({ key: itemKey, item, row: item.closest<HTMLElement>("[data-quick-glance=\"compact\"]") });
                    }}
                    onMouseLeave={() => setHover(null)}
                    onClick={(event) => {
                      const item = event.currentTarget;
                      setPinned((cur) =>
                        cur?.key === itemKey
                          ? null
                          : { key: itemKey, item, row: item.closest<HTMLElement>("[data-quick-glance=\"compact\"]") },
                      );
                    }}
                  >
                    <span className="font-semibold text-[var(--text-muted)]">{index === 0 ? label : ""}</span>
                    {row.statusOnly ? (
                      <span className="col-span-5"><StatusLabel text={row.statusOnly ?? ""} /></span>
                    ) : (
                    <>
                    <button
                      aria-expanded={showing}
                      className="min-w-0 cursor-default text-left font-semibold"
                      type="button"
                    >
                      {row.name || <span className="font-normal text-[var(--text-muted)]">Referral</span>}
                    </button>
                    <span className="min-w-0 text-[var(--text-muted)]" data-qg-regions>{row.regions}</span>
                    <span className={cell}>
                      <span className="text-[var(--text-muted)]">Sent </span>
                      <span className="tabular-nums">{row.sent ? shortDate(row.sent) : dash}</span>
                    </span>
                    <span className={cell}>
                      <span className="text-[var(--text-muted)]">Completed </span>
                      {row.refused ? (
                        <span className="font-semibold text-[#b43b34]">Patient Refused</span>
                      ) : row.completed ? (
                        <span className="font-semibold tabular-nums text-[#047857] qg-done">✓ {shortDate(row.completed)}</span>
                      ) : (
                        dash
                      )}
                    </span>
                    <span className={cell}>
                      <span className="text-[var(--text-muted)]">Reviewed </span>
                      {row.reviewed ? (
                        <span className="font-semibold tabular-nums text-[var(--brand-ink)]">✓ {shortDate(row.reviewed)}</span>
                      ) : (
                        dash
                      )}
                    </span>
                    </>
                    )}
                    {showing && details && !row.statusOnly && (
                      <QuickGlanceDetails anchor={details.item} row={details.row}>
                        <div className="font-semibold">
                          {label}
                          {row.name ? ` · ${row.name}` : ""}
                        </div>
                        {row.regions && <div className="mt-0.5">{row.regions}</div>}
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">{dates(row, true)}</div>
                      </QuickGlanceDetails>
                    )}
                  </span>
                );
              }),
        )}
      </div>
    </div>
  );
}


const DETAILS_GAP = 6;
const VIEWPORT_PAD = 8;

/**
 * Hover / tap details for one compact Quick Glance item. Drawn in a portal on
 * <body> with fixed positioning, so no card can clip it. It opens UPWARD, over
 * the top of the compact row, so it never covers the View Prior / Copy buttons
 * underneath. It flips below the row only when there is not enough room above
 * (and there is more room below), and it is kept inside the screen sideways.
 */
function QuickGlanceDetails({
  anchor,
  row,
  children,
}: {
  anchor: HTMLElement;
  row: HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const tip = ref.current;
      if (!tip) return;
      const a = anchor.getBoundingClientRect();
      const r = (row ?? anchor).getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const roomAbove = r.top - VIEWPORT_PAD;
      const roomBelow = vh - r.bottom - VIEWPORT_PAD;
      const above = roomAbove >= t.height + DETAILS_GAP || roomAbove >= roomBelow;
      const top = above ? r.top - DETAILS_GAP - t.height : r.bottom + DETAILS_GAP;
      const left = Math.min(Math.max(a.left, VIEWPORT_PAD), Math.max(VIEWPORT_PAD, vw - VIEWPORT_PAD - t.width));
      setPos({ top: Math.max(VIEWPORT_PAD, Math.min(top, vh - VIEWPORT_PAD - t.height)), left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, row]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="pointer-events-none fixed z-[90] w-max max-w-[min(22rem,calc(100vw-16px))] rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-xs shadow-lg"
      data-qg-details
      ref={ref}
      role="tooltip"
      style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

function StatusCounts({
  counts,
  scheduledClassName = "text-[#111]",
}: {
  scheduledClassName?: string;
  counts: {
    scheduled: number;
    checkedIn: number;
    checkedOut: number;
    canceled: number;
    noShow: number;
  };
}) {
  return (
    <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">
      <span className={scheduledClassName}>{counts.scheduled}</span>
      <span className="text-[var(--text-muted)]"> / </span>
      <span className="text-[var(--brand-ink)]">{counts.checkedIn}</span>
      <span className="text-[var(--text-muted)]"> / </span>
      <span className="text-[#047857]">{counts.checkedOut}</span>
      <span className="text-[var(--text-muted)]"> / </span>
      <span className="text-[#b43b34]">{counts.canceled}</span>
      {counts.noShow > 0 && (
        <>
          <span className="text-[var(--text-muted)]"> / </span>
          <span className="text-[#7b3a91]">{counts.noShow}</span>
        </>
      )}
    </span>
  );
}

type CaseStep = { label: string; value: string; tone?: "done" | "refused" };
type CaseReferralBlock = { key: string; what: string; steps: CaseStep[]; statusOnly?: string };

/**
 * Quick Glance for the top row of the patient page. Always open (no toggle).
 * DOI, IE, DC and Billed on one line, then one outlined box per XR / MR / PM
 * stacked in a single column (at every width) with every recorded step of each referral
 * (the same step labels the X-Ray / MRI / Specialist lists use), then the
 * appointment status counts. Display only: it reads props, never writes.
 */
export function CaseQuickGlance({
  doi,
  additionalDois,
  ie,
  discharge,
  billed,
  xrayReferrals,
  mriReferrals,
  specialistReferrals,
  appointments,
  legacyReviewed,
  caseRefused,
  rbSent,
}: {
  doi: string;
  additionalDois?: string[];
  ie: string;
  /** Case-level "Patient Refused" boxes (follow-up overrides), per category. */
  caseRefused?: RefusedCategories;
  /** The case's R&B (Report & Bill) sent date, shown right after DC. */
  rbSent?: string;
  discharge?: DischargeInfo;
  billed: number;
  xrayReferrals?: unknown[];
  mriReferrals?: unknown[];
  specialistReferrals?: unknown[];
  appointments?: Array<{ appointmentType: string; status: string }>;
  legacyReviewed?: { xray?: string; mri?: string };
}) {
  const apptCounts = countAppointmentStatuses(appointments);
  const dash = <span className="text-[var(--text-muted)]">—</span>;
  const date = (entry: ImagingSummaryEntry, ...keys: string[]) => toUsDateCanonical(readStringField(entry, ...keys));
  const doiLabel = toUsDateCanonical(typeof doi === "string" ? doi : "");
  const ieLabel = toUsDateCanonical(typeof ie === "string" ? ie : "");
  const billedAmount = typeof billed === "number" && Number.isFinite(billed) ? billed : 0;

  const imagingBlocks = (
    entries: unknown[] | undefined,
    markCt: boolean,
    withScheduled: boolean,
    legacy: string | undefined,
  ): CaseReferralBlock[] => {
    const list = asEntries(entries);
    const legacyReviewedLabel = toUsDateCanonical(typeof legacy === "string" ? legacy : "");
    // Older charts kept the reviewed date only on the patient matrix: show it
    // on the most recent referral (not a prior / outside study) that has none.
    let lastReferralIndex = -1;
    list.forEach((entry, index) => {
      if (entry.isPrior !== true) lastReferralIndex = index;
    });
    return list.map((entry, index) => {
      const refused = entry.patientRefused === true;
      const what = [
        entry.isPrior === true ? "Prior" : "",
        markCt && readStringField(entry, "modalityLabel") === "CT" ? "CT" : "",
        readStringField(entry, "center"),
        readRegionsList(entry),
      ]
        .filter(Boolean)
        .join(" · ");
      const key = readStringField(entry, "id") || String(index);
      if (entry.isPrior === true) {
        return { key, what, steps: [{ label: "Date done", value: date(entry, "doneDate", "completedDate") }] };
      }
      let reviewed = date(entry, "reportReviewedDate", "reviewedDate", "reviewed");
      if (!reviewed && legacyReviewedLabel && index === lastReferralIndex) reviewed = legacyReviewedLabel;
      const completed = date(entry, "doneDate", "completedDate");
      const steps: CaseStep[] = [{ label: "Sent", value: date(entry, "sentDate", "sent") }];
      if (withScheduled) steps.push({ label: "Scheduled", value: date(entry, "scheduledDate") });
      steps.push(
        refused
          ? { label: "Completed", value: "Refused", tone: "refused" }
          : { label: "Completed", value: completed, tone: completed ? "done" : undefined },
        { label: "Received", value: date(entry, "reportReceivedDate", "receivedDate") },
        { label: "Reviewed", value: reviewed },
      );
      return { key, what, steps };
    });
  };

  const specialistBlocks: CaseReferralBlock[] = asEntries(specialistReferrals).map((entry, index) => {
    const completed = date(entry, "completedDate");
    return {
      key: readStringField(entry, "id") || String(index),
      what: readStringField(entry, "specialist", "name"),
      steps: [
        { label: "Sent", value: date(entry, "sentDate", "sent") },
        { label: "Scheduled", value: date(entry, "scheduledDate") },
        entry.patientRefused === true
          ? { label: "Completed", value: "Refused", tone: "refused" }
          : { label: "Completed", value: completed, tone: completed ? "done" : undefined },
      ],
    };
  });

  const groups: Array<[string, CaseReferralBlock[]]> = [
    ["XR", imagingBlocks(xrayReferrals, false, false, legacyReviewed?.xray)],
    ["MR", imagingBlocks(mriReferrals, true, true, legacyReviewed?.mri)],
    ["PM", specialistBlocks],
  ];
  const rbLabel = toUsDateCanonical(rbSent ?? "");
  for (const [label, blocks] of groups) {
    const status = categoryStatusLabel(label, caseRefused);
    if (!status) continue;
    if (blocks.length === 0) {
      blocks.push({ key: "case-status", what: "", steps: [], statusOnly: status });
    } else if (status === "Patient Refused") {
      for (const block of blocks) {
        block.steps = block.steps.map((step) =>
          step.label === "Completed" ? { label: "Completed", value: "Patient Refused", tone: "refused" } : step,
        );
      }
    }
  }

  const stepValue = (step: CaseStep) => {
    if (!step.value) return dash;
    if (step.tone === "refused") return <span className="font-semibold text-[#e0796f]">Patient Refused</span>;
    return <span className="font-semibold">{step.value}</span>;
  };

  const dischargeCell = !discharge ? null : discharge.date ? (
    <span
      className="font-semibold tabular-nums"
      title={
        discharge.source === "visit" && discharge.visit
          ? `Date of the Discharge visit (${discharge.visit.status})`
          : "From the Discharge box (Additional Details)"
      }
    >
      {discharge.date}
    </span>
  ) : discharge.scheduled ? (
    <span
      className="tabular-nums text-[var(--text-muted)]"
      title={
        discharge.scheduled.past
          ? "Discharge visit still marked Scheduled (not checked in or out)"
          : "Discharge visit scheduled"
      }
    >
      Sched. {discharge.scheduled.date}
    </span>
  ) : (
    dash
  );

  return (
    <article className="panel-card min-w-0 p-3" data-testid="case-quick-glance">
      <h2 className="border-b border-[var(--line-soft)] pb-2 text-lg font-semibold text-[var(--text-main)]">Quick Glance</h2>
      <div className="mt-2 flex min-w-0 flex-nowrap items-start justify-between gap-x-2 text-xs" data-quick-glance="key-dates">
        <div className="flex min-w-0 shrink-0 items-baseline gap-x-1">
          <span className="font-semibold text-[var(--text-muted)]">DOI</span>
          <span className="font-semibold tabular-nums">
            <span className="whitespace-nowrap">{doiLabel || dash}</span>
            {(Array.isArray(additionalDois) ? additionalDois : [])
              .filter((iso): iso is string => typeof iso === "string" && iso.trim().length > 0)
              .map((iso) => (
                <span className="block whitespace-nowrap" data-quick-glance="additional-doi" key={iso} title="Additional date of injury">
                  + {isoToShortUs(iso)}
                </span>
              ))}
          </span>
        </div>
        <div className="flex shrink-0 items-baseline gap-x-1">
          <span className="font-semibold text-[var(--text-muted)]">IE</span>
          <span className="whitespace-nowrap font-semibold tabular-nums">{ieLabel || dash}</span>
        </div>
        <div className="flex shrink-0 items-baseline gap-x-1" data-quick-glance="discharge">
          <span className="font-semibold text-[var(--text-muted)]">DC</span>
          <span className="whitespace-nowrap">{dischargeCell ?? dash}</span>
        </div>
        <div className="flex shrink-0 items-baseline gap-x-1" data-quick-glance="rb">
          <span className="font-semibold text-[var(--text-muted)]">R&amp;B</span>
          <span className="whitespace-nowrap font-semibold tabular-nums">{rbLabel || dash}</span>
        </div>
        <div className="flex shrink-0 items-baseline gap-x-1">
          <span className="font-semibold text-[var(--text-muted)]">Billed</span>
          <span className="whitespace-nowrap font-semibold tabular-nums">
            {billedAmount > 0 ? billedAmount.toLocaleString("en-US", { style: "currency", currency: "USD" }) : dash}
          </span>
        </div>
      </div>

      {/* Always one column: XR, then MR, then PM — never side by side. */}
      <div className="mt-3 grid grid-cols-1 items-start gap-2 text-xs">
        {groups.map(([label, blocks]) => (
          <div className="min-w-0 rounded-lg border border-[var(--line-soft)] px-2.5 py-2" data-quick-glance-group={label} key={label}>
            <div className="mb-1 font-semibold text-[var(--text-muted)]">{label}</div>
            {blocks.length === 0 ? (
              dash
            ) : blocks.length === 1 && blocks[0].statusOnly ? (
              <StatusLabel text={blocks[0].statusOnly ?? ""} />
            ) : (
              <div className="grid min-w-0 gap-2">
                {blocks.map((block, index) => (
                  <div className={`min-w-0 ${index > 0 ? "border-t border-[var(--line-soft)] pt-2" : ""}`} key={block.key}>
                    {(block.what || blocks.length > 1) && (
                      <div className="mb-0.5 truncate font-semibold" title={block.what}>
                        {block.what || <span className="text-[var(--text-muted)]">Referral</span>}
                      </div>
                    )}
                    {block.steps.map((step) => (
                      <div className="grid grid-cols-[5.25rem_1fr] gap-2 tabular-nums" key={step.label}>
                        <span className="text-[var(--text-muted)]">{step.label}</span>
                        {stepValue(step)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {appointments && (
        <div className="mt-3 border-t border-[var(--line-soft)] pt-2 text-xs">
          <div className="mb-1.5 font-semibold text-[var(--text-muted)]">Appointments</div>
          {apptCounts.types.length === 0 ? (
            dash
          ) : (
            <div className="grid gap-1">
              {apptCounts.types.map(([type, c]) => (
                <div className="flex items-baseline justify-between gap-3" key={type}>
                  <span className="min-w-0 truncate">{type}</span>
                  <StatusCounts counts={c} scheduledClassName="text-[var(--text-main)]" />
                </div>
              ))}
              <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-[var(--line-soft)] pt-1.5 font-semibold">
                <span>Total</span>
                <StatusCounts counts={apptCounts.totals} scheduledClassName="text-[var(--text-main)]" />
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Scheduled / Checked In / Checked Out / Canceled{apptCounts.totals.noShow > 0 ? " / No Show" : ""}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
