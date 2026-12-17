"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { matchesSearchQuery } from "@/lib/search-match";
import { isAdminTier } from "@/lib/admin-access";
import {
  ACTIVITY_CATEGORIES,
  fetchActivity,
  type ActivityEntry,
} from "@/lib/activity-log";
import { buildPersonOptions, entryMatchesPerson } from "@/lib/activity-people";
import { useWorkspacePeople } from "@/hooks/use-workspace-people";
import { useOfficeSettings } from "@/hooks/use-office-settings";
import {
  ACCESS_FILTERS,
  accessEventLabel,
  matchesAccessFilter,
  type AccessFilter,
} from "@/lib/activity-access-events";
import { activityPatientDisplay, buildActivityPatientNames } from "@/lib/activity-patient-names";

/**
 * Dashboard Activity Log: who did what. Filter by category (e.g. Billing
 * only), time period, person and patient. Entries are kept: the log can't be
 * cleared or auto-deleted (HIPAA audit trail). Views, downloads, prints and
 * sign-ins are logged alongside changes. Access entries store only the
 * patient id; the name is looked up here for display.
 */

const PERIOD_CHOICES = [
  { days: 1, label: "Today" },
  { days: 7, label: "Last 7 Days" },
  { days: 30, label: "Last 30 Days" },
  { days: 120, label: "Last 120 Days" },
  { days: 0, label: "Everything" },
];
const DAY_MS = 86_400_000;

const categoryLabel = (key: string) =>
  ACTIVITY_CATEGORIES.find((c) => c.key === key)?.label ?? (key || "Other");

function whenLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function ActivityLogPanel() {
  // Managers get the log, minus anything an owner or admin did — the
  // database enforces that too (audit_select_manager); this mirrors it so
  // the screen agrees with the rule even on older rows.
  const { roleTier } = useWorkspaceAccess();
  const isAdmin = isAdminTier(roleTier);
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [categories, setCategories] = useState<Set<string>>(new Set());
  const [periodDays, setPeriodDays] = useState(7);
  const [person, setPerson] = useState("ALL");
  const [patientQuery, setPatientQuery] = useState("");
  const [accessFilter, setAccessFilter] = useState<AccessFilter>("all");

  const load = useCallback(async () => {
    const sinceIso = periodDays > 0 ? new Date(Date.now() - periodDays * DAY_MS).toISOString() : undefined;
    const rows = await fetchActivity({ sinceIso, categories: [...categories], limit: 1000 });
    if (!rows) {
      setLoadError(true);
      setEntries([]);
      return;
    }
    setLoadError(false);
    setEntries(rows);
  }, [periodDays, categories]);

  useEffect(() => {
    // Fetching is async; state is only set after the await resolves.
    void load();
  }, [load]);

  const { officeSettings } = useOfficeSettings();
  const roster = useWorkspacePeople((officeSettings.doctorName ?? "").trim());
  // Everyone on the team, not just people with entries in this period.
  const people = useMemo(() => buildPersonOptions(entries ?? [], roster), [entries, roster]);
  const selectedPerson = useMemo(() => people.find((p) => p.key === person) ?? null, [people, person]);

  const patientNames = useMemo(() => {
    void entries; // rebuild when the log reloads (patients may have changed)
    return typeof window === "undefined" ? new Map<string, string>() : buildActivityPatientNames();
  }, [entries]);
  const patientDisplay = useCallback(
    (e: ActivityEntry) => activityPatientDisplay(e, patientNames),
    [patientNames],
  );

  const visible = useMemo(() => {
    return (entries ?? []).filter(
      (e) =>
        (isAdmin || e.actorRole === "manager" || e.actorRole === "staff") &&
        (!selectedPerson || entryMatchesPerson(e, selectedPerson)) &&
        matchesSearchQuery(patientQuery, [
          e.patientName,
          patientDisplay(e),
          e.patientId,
          e.summary,
          accessEventLabel(e.action) ?? "",
        ]) &&
        matchesAccessFilter(e.action, accessFilter),
    );
  }, [entries, selectedPerson, patientQuery, isAdmin, accessFilter, patientDisplay]);

  const toggleCategory = (key: string) =>
    setCategories((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        <button
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${
            categories.size === 0
              ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
              : "border-[var(--line-soft)] bg-white text-[var(--text-muted)]"
          }`}
          onClick={() => setCategories(new Set())}
          type="button"
        >
          All
        </button>
        {ACTIVITY_CATEGORIES.map((c) => (
          <button
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              categories.has(c.key)
                ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
                : "border-[var(--line-soft)] bg-white text-[var(--text-muted)]"
            }`}
            key={c.key}
            onClick={() => toggleCategory(c.key)}
            type="button"
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-semibold text-[var(--text-muted)]">
          Period
          <select
            className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm font-normal text-[var(--text-primary)]"
            onChange={(e) => setPeriodDays(Number(e.target.value))}
            value={periodDays}
          >
            {PERIOD_CHOICES.map((p) => (
              <option key={p.days} value={p.days}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-[var(--text-muted)]">
          Person
          <select
            className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm font-normal text-[var(--text-primary)]"
            onChange={(e) => setPerson(e.target.value)}
            value={person}
          >
            <option value="ALL">Everyone</option>
            {people.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-[12rem] flex-1 gap-1 text-xs font-semibold text-[var(--text-muted)]">
          Patient Or Action
          <input
            className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm font-normal text-[var(--text-primary)]"
            onChange={(e) => setPatientQuery(e.target.value)}
            placeholder="Search…"
            value={patientQuery}
          />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-[var(--text-muted)]">
          Activity Type
          <select
            className="rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1.5 text-sm font-normal text-[var(--text-primary)]"
            onChange={(e) => setAccessFilter(e.target.value as AccessFilter)}
            value={accessFilter}
          >
            {ACCESS_FILTERS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loadError && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Couldn&apos;t load the activity log. If this is new, the database step for it may not have been run yet.
        </p>
      )}

      <div className="max-h-[60vh] overflow-auto rounded-xl border border-[var(--line-soft)]">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 bg-[var(--bg-soft)] text-left">
            <tr>
              <th className="whitespace-nowrap px-3 py-2">When</th>
              <th className="px-3 py-2">Who</th>
              <th className="px-3 py-2">Area</th>
              <th className="px-3 py-2">What</th>
              <th className="px-3 py-2">Patient</th>
            </tr>
          </thead>
          <tbody>
            {entries === null ? (
              <tr>
                <td className="px-3 py-4 text-[var(--text-muted)]" colSpan={5}>
                  Loading…
                </td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td className="px-3 py-4 text-[var(--text-muted)]" colSpan={5}>
                  {selectedPerson && (entries ?? []).length > 0
                    ? `Nothing logged for ${selectedPerson.label} in this period. Try a longer period.`
                    : "Nothing logged for these filters yet."}
                </td>
              </tr>
            ) : (
              visible.map((e) => (
                <tr className="border-t border-[var(--line-soft)] align-top" key={e.id}>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-[var(--text-muted)]">{whenLabel(e.createdAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-semibold">{e.actorLabel}</td>
                  <td className="whitespace-nowrap px-3 py-2">{categoryLabel(e.category)}</td>
                  <td className="px-3 py-2">
                    {accessEventLabel(e.action) ?? e.summary}
                    {typeof e.details.copy === "string" && e.details.copy && (
                      <div className="mt-1 rounded-md bg-[var(--bg-soft)] px-2 py-1 text-xs text-[var(--text-muted)]">
                        “{e.details.copy}”
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {patientDisplay(e) && patientDisplay(e) !== e.patientId ? (
                      patientDisplay(e)
                    ) : e.patientId && !e.patientName ? (
                      <span className="font-mono text-xs text-[var(--text-muted)]" title="Patient ID">{e.patientId}</span>
                    ) : (
                      e.patientName
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-[var(--text-muted)]">
        Showing {visible.length} entr{visible.length === 1 ? "y" : "ies"}.{" "}
        {isAdmin ? "" : "What an owner or admin did isn’t shown here."}
      </p>
    </div>
  );
}
