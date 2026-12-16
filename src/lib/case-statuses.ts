import { statusOptions } from "@/lib/mock-data";
import { isBlankOffice } from "@/lib/office-starter";

/** A new office's starting statuses (office-starter.ts, Mike's new-office spec). */
const BLANK_OFFICE_STATUSES = ["Active", "Discharged", "Submitted", "Dropped", "Paid"] as const;

export interface CaseStatusConfig {
  /** Stable key. This is the original status value stored on cases (`case_status`). Never rename this. */
  name: string;
  /** Display name shown in pickers, filters, and lists. Defaults to `name`. */
  label: string;
  showOnDashboard: boolean;
  color: string;
  isCaseClosed: boolean;
  /** When true, patient folders with this status are moved to a status-named folder in My Files. */
  autoFolder: boolean;
}

export type LienLabel = "Lien" | "LOP";

export interface CaseStatusSettings {
  statuses: CaseStatusConfig[];
  lienLabel: LienLabel;
  lienOptions: string[];
  /** User-managed list of "Review?" choices on the patient page.
   *  Same UX pattern as lienOptions — a small ordered list of labels
   *  that the patient page renders as a dropdown. Used so the office
   *  can later filter "patients I haven't asked for review yet". */
  reviewOptions: string[];
  /** Office-wide switch for the optional Compliance column/field (off by default). */
  complianceEnabled: boolean;
}

const STORAGE_KEY = "casemate.case-statuses.v1";
const fallbackColors = [
  "#1f9d60",
  "#5f75ff",
  "#f0a43f",
  "#f4e526",
  "#c9423a",
  "#80e74b",
  "#0d79bf",
];

const defaultStatusColorByName: Record<string, string> = {
  active: "#1f9d60",
  discharged: "#5f75ff",
  "ready to submit": "#f0a43f",
  submitted: "#f4e526",
  dropped: "#c9423a",
  paid: "#80e74b",
};
const defaultClosedStatusNames = new Set(["dropped", "paid"]);
const defaultLienLabel: LienLabel = "Lien";
// "Pending" leads: a brand-new case has a lien nobody has chased yet, and
// that's what a new patient starts on (see createNewPatient).
const defaultLienOptions = ["Pending", "Not Set", "Not Sent", "Requested", "Received"];
const defaultReviewOptions = ["Not Requested", "Requested", "Received"];

function normalizeStatusName(value: unknown) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function normalizeLienLabel(value: unknown): LienLabel {
  if (typeof value !== "string") {
    return defaultLienLabel;
  }
  return value.trim().toUpperCase() === "LOP" ? "LOP" : "Lien";
}

function normalizeLienOptions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return getDefaultLienOptions();
  }

  const seen = new Set<string>();
  const options = value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .filter((entry) => {
      const key = entry.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });

  return options.length ? options : getDefaultLienOptions();
}

function normalizeReviewOptions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [...defaultReviewOptions];
  }
  const seen = new Set<string>();
  const options = value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .filter((entry) => {
      const key = entry.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  return options.length ? options : [...defaultReviewOptions];
}

function normalizeColor(value: unknown, fallback: string) {
  if (typeof value !== "string") {
    return fallback;
  }
  const candidate = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(candidate)) {
    return candidate.toLowerCase();
  }
  return fallback;
}

function getDefaultColorForStatus(name: string, index: number) {
  const mapped = defaultStatusColorByName[name.toLowerCase()];
  if (mapped) {
    return mapped;
  }
  return fallbackColors[index % fallbackColors.length];
}

const defaultAutoFolderNames = new Set(["dropped", "paid"]);

export function getDefaultCaseStatuses(): CaseStatusConfig[] {
  const names: readonly string[] = isBlankOffice() ? BLANK_OFFICE_STATUSES : statusOptions;
  return names.map((name, index) => ({
    name,
    label: name,
    showOnDashboard: true,
    color: getDefaultColorForStatus(name, index),
    isCaseClosed: defaultClosedStatusNames.has(name.toLowerCase()),
    autoFolder: defaultAutoFolderNames.has(name.toLowerCase()),
  }));
}

export function getDefaultLienOptions() {
  // A new office starts with no Lien / LOP options (office-starter.ts).
  if (isBlankOffice()) return [];
  return [...defaultLienOptions];
}

export function getDefaultReviewOptions() {
  return [...defaultReviewOptions];
}

export function getDefaultCaseStatusSettings(): CaseStatusSettings {
  return {
    statuses: getDefaultCaseStatuses(),
    lienLabel: defaultLienLabel,
    lienOptions: getDefaultLienOptions(),
    reviewOptions: getDefaultReviewOptions(),
    complianceEnabled: false,
  };
}

export function reorderCaseStatuses<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}


export function statusDisplayLabel(status: { name: string; label?: string }): string {
  const label = typeof status.label === "string" ? status.label.trim() : "";
  return label || status.name;
}

export function caseStatusLabel(
  statuses: ReadonlyArray<{ name: string; label?: string }>,
  storedValue: string,
): string {
  const key = storedValue.trim().toLowerCase();
  if (!key) {
    return storedValue;
  }
  const match = statuses.find((status) => status.name.toLowerCase() === key);
  return match ? statusDisplayLabel(match) : storedValue;
}

export function caseStatusLabelMap(
  statuses: ReadonlyArray<{ name: string; label?: string }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const status of statuses) {
    map[status.name] = statusDisplayLabel(status);
  }
  return map;
}

/** Rename the display label only. The stable `name` key is never changed. Returns null when the label is empty or a duplicate. */
export function renameCaseStatusLabel(
  statuses: CaseStatusConfig[],
  name: string,
  nextLabel: string,
): CaseStatusConfig[] | null {
  const trimmed = nextLabel.trim();
  if (!trimmed) {
    return null;
  }
  const index = statuses.findIndex((status) => status.name.toLowerCase() === name.trim().toLowerCase());
  if (index < 0) {
    return null;
  }
  const taken = statuses.some((status, statusIndex) => {
    if (statusIndex === index) {
      return false;
    }
    return statusDisplayLabel(status).toLowerCase() === trimmed.toLowerCase();
  });
  if (taken) {
    return null;
  }
  if (statusDisplayLabel(statuses[index]) === trimmed) {
    return statuses;
  }
  return statuses.map((status, statusIndex) =>
    statusIndex === index ? { ...status, label: trimmed } : status,
  );
}

export function normalizeCaseStatuses(value: unknown): CaseStatusConfig[] {
  const defaults = getDefaultCaseStatuses();
  if (!Array.isArray(value)) {
    return defaults;
  }

  const seen = new Set<string>();
  const statuses: CaseStatusConfig[] = [];

  value.forEach((item) => {
    if (!item || typeof item !== "object") {
      return;
    }

    const row = item as Partial<CaseStatusConfig> & { id?: unknown };
    const name = normalizeStatusName(row.name) || normalizeStatusName(row.id);
    if (!name) {
      return;
    }

    const key = name.toLowerCase();
    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    const fallbackColor = getDefaultColorForStatus(name, statuses.length);
    const rawLabel = (row as { label?: unknown }).label;
    const label =
      typeof rawLabel === "string" && rawLabel.trim()
        ? rawLabel.trim()
        : name;
    statuses.push({
      name,
      label,
      showOnDashboard: Boolean(row.showOnDashboard),
      color: normalizeColor((row as { color?: string }).color, fallbackColor),
      isCaseClosed:
        typeof (row as { isCaseClosed?: unknown }).isCaseClosed === "boolean"
          ? Boolean((row as { isCaseClosed?: unknown }).isCaseClosed)
          : defaultClosedStatusNames.has(name.toLowerCase()),
      autoFolder:
        typeof (row as { autoFolder?: unknown }).autoFolder === "boolean"
          ? Boolean((row as { autoFolder?: unknown }).autoFolder)
          : defaultAutoFolderNames.has(name.toLowerCase()),
    });
  });

  return statuses.length ? statuses : defaults;
}

export function normalizeCaseStatusSettings(value: unknown): CaseStatusSettings {
  const defaults = getDefaultCaseStatusSettings();

  if (Array.isArray(value)) {
    return {
      ...defaults,
      statuses: normalizeCaseStatuses(value),
    };
  }

  if (!value || typeof value !== "object") {
    return defaults;
  }

  const payload = value as {
    statuses?: unknown;
    caseStatuses?: unknown;
    lienLabel?: unknown;
    lienOptions?: unknown;
    lien?: unknown;
    reviewOptions?: unknown;
    complianceEnabled?: unknown;
    labels?: unknown;
  };

  const nestedLien = payload.lien && typeof payload.lien === "object"
    ? (payload.lien as { label?: unknown; options?: unknown })
    : undefined;
  const statusesSource = payload.statuses ?? payload.caseStatuses;
  const normalizedStatuses =
    typeof statusesSource === "undefined"
      ? defaults.statuses
      : normalizeCaseStatuses(statusesSource);

  const labelsSource =
    payload.labels && typeof payload.labels === "object" && !Array.isArray(payload.labels)
      ? (payload.labels as Record<string, unknown>)
      : undefined;
  const statusesWithLabels = labelsSource
    ? normalizedStatuses.map((status) => {
        const mapped = labelsSource[status.name];
        if (typeof mapped !== "string" || !mapped.trim()) {
          return status;
        }
        // Per-status label wins when it already differs from the key.
        if (status.label && status.label !== status.name) {
          return status;
        }
        return { ...status, label: mapped.trim() };
      })
    : normalizedStatuses;

  return {
    statuses: statusesWithLabels,
    lienLabel: normalizeLienLabel(payload.lienLabel ?? nestedLien?.label),
    lienOptions: normalizeLienOptions(payload.lienOptions ?? nestedLien?.options),
    reviewOptions: normalizeReviewOptions(payload.reviewOptions),
    complianceEnabled: payload.complianceEnabled === true,
  };
}

export function loadCaseStatusSettings(): CaseStatusSettings {
  if (typeof window === "undefined") {
    return getDefaultCaseStatusSettings();
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return getDefaultCaseStatusSettings();
    }
    return normalizeCaseStatusSettings(JSON.parse(raw));
  } catch {
    return getDefaultCaseStatusSettings();
  }
}

export function saveCaseStatusSettings(settings: CaseStatusSettings) {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeCaseStatusSettings(settings)));
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(STORAGE_KEY, "tasks", settings));
}

export function loadCaseStatuses(): CaseStatusConfig[] {
  return loadCaseStatusSettings().statuses;
}

export function saveCaseStatuses(statuses: CaseStatusConfig[]) {
  const current = loadCaseStatusSettings();
  saveCaseStatusSettings({
    ...current,
    statuses: normalizeCaseStatuses(statuses),
  });
}
