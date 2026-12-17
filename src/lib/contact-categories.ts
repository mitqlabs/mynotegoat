import {
  CONTACT_CATEGORIES,
  type ContactCategory,
} from "@/lib/mock-data";

/** Legacy storage key — still referenced during the one-time migration of
 *  the flat category list into the new sub-category map. */
const LEGACY_FLAT_CATEGORIES_KEY = "casemate.contact-categories.v1";

/** New storage: a map of top-level category → list of sub-category names. */
const SUBCATEGORIES_STORAGE_KEY = "casemate.contact-subcategories.v1";

export type ContactSubCategoryMap = Record<string, string[]>;

const DEFAULT_SUBCATEGORIES: ContactSubCategoryMap = {
  Attorney: [],
  "Imaging Center": [],
  Specialist: ["Pain Management", "Orthopedic", "Neurologist", "Mental Health"],
  "Acute Care": ["Hospital", "Emergency Room", "Urgent Care"],
  // The carrier an agent works for. Seeded with the common ones; the
  // office adds their own in Settings → Templates → Contacts.
  "Insurance Agent": [
    "State Farm",
    "Allstate",
    "Farmers",
    "Geico",
    "Progressive",
    "Mercury",
    "AAA",
  ],
};

function normalizeText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ");
}

function normalizeLookup(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Legacy → new top-level category mapping. Covers every category string
 * that used to live in the flat list before the Attorney / Imaging Center
 * / Specialist refactor. Returns the normalized { category, subCategory }
 * pair. Anything unrecognized is treated as a Specialist sub-category so
 * no referrals are silently dropped.
 */
export function migrateLegacyCategory(
  raw: string,
): { category: ContactCategory; subCategory?: string } {
  const normalized = normalizeLookup(raw);

  if (!normalized) return { category: "Attorney" };

  // Office-defined top-level categories (and built-in keys) keep their
  // own key instead of being folded into Specialist.
  const office = matchOfficeTopCategory(raw);
  if (office) return { category: office };

  if (normalized === "attorney") return { category: "Attorney" };

  if (
    normalized === "imaging" ||
    normalized === "imaging center" ||
    normalized === "radiology" ||
    normalized === "mri" ||
    normalized === "ct" ||
    normalized === "x-ray" ||
    normalized === "xray"
  ) {
    return { category: "Imaging Center" };
  }

  if (normalized === "specialist") return { category: "Specialist" };

  if (normalized === "insurance agent" || normalized === "insurance agents") {
    return { category: "Insurance Agent" };
  }

  if (
    normalized === "acute care" ||
    normalized === "hospital" ||
    normalized === "hospitals" ||
    normalized === "er" ||
    normalized === "emergency" ||
    normalized === "emergency room" ||
    normalized === "emergency department" ||
    normalized === "ed" ||
    normalized === "urgent care" ||
    normalized === "uc" ||
    normalized === "hospital/er" ||
    normalized === "hospital / er"
  ) {
    if (normalized === "acute care") return { category: "Acute Care" };
    if (normalized === "hospital" || normalized === "hospitals") {
      return { category: "Acute Care", subCategory: "Hospital" };
    }
    if (normalized === "urgent care" || normalized === "uc") {
      return { category: "Acute Care", subCategory: "Urgent Care" };
    }
    return { category: "Acute Care", subCategory: "Emergency Room" };
  }

  // Everything else goes under Specialist with the original label as
  // sub-category. Covers "Pain Management", "Orthopedic", "Neurologist",
  // "Mental Health", etc.
  const pretty = normalizeText(raw);
  return { category: "Specialist", subCategory: pretty || undefined };
}

export function getDefaultContactSubCategories(): ContactSubCategoryMap {
  return {
    Attorney: [...DEFAULT_SUBCATEGORIES.Attorney],
    "Imaging Center": [...DEFAULT_SUBCATEGORIES["Imaging Center"]],
    Specialist: [...DEFAULT_SUBCATEGORIES.Specialist],
    "Acute Care": [...DEFAULT_SUBCATEGORIES["Acute Care"]],
    "Insurance Agent": [...DEFAULT_SUBCATEGORIES["Insurance Agent"]],
  };
}

function normalizeSubCategoryMap(value: unknown): ContactSubCategoryMap {
  const base = getDefaultContactSubCategories();
  if (!value || typeof value !== "object") return base;
  const record = value as Record<string, unknown>;

  const keys = new Set<string>([...CONTACT_CATEGORIES, ...Object.keys(record)]);
  for (const key of keys) {
    const list = record[key];
    if (!Array.isArray(list)) continue;
    if (!(CONTACT_CATEGORIES as string[]).includes(key) && !base[key]) base[key] = [];
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const entry of list) {
      const name = normalizeText(entry);
      if (!name) continue;
      const dedupe = name.toLowerCase();
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      cleaned.push(name);
    }
    base[key] = cleaned.length ? cleaned : base[key];
  }
  return base;
}

export function loadContactSubCategories(): ContactSubCategoryMap {
  if (typeof window === "undefined") return getDefaultContactSubCategories();

  try {
    // New-format read first
    const raw = window.localStorage.getItem(SUBCATEGORIES_STORAGE_KEY);
    if (raw) return normalizeSubCategoryMap(JSON.parse(raw));

    // Migration: if there's a legacy flat category list, promote every
    // non-top-level value into the Specialist sub-category bucket so the
    // user doesn't lose their custom labels on upgrade.
    const legacyRaw = window.localStorage.getItem(LEGACY_FLAT_CATEGORIES_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (Array.isArray(parsed)) {
        const migrated = getDefaultContactSubCategories();
        for (const entry of parsed) {
          const str = normalizeText(entry);
          if (!str) continue;
          const result = migrateLegacyCategory(str);
          if (
            result.subCategory &&
            !migrated[result.category].some(
              (existing) => existing.toLowerCase() === result.subCategory!.toLowerCase(),
            )
          ) {
            migrated[result.category].push(result.subCategory);
          }
        }
        saveContactSubCategories(migrated);
        return migrated;
      }
    }

    return getDefaultContactSubCategories();
  } catch {
    return getDefaultContactSubCategories();
  }
}

export function saveContactSubCategories(map: ContactSubCategoryMap): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeSubCategoryMap(map);
  window.localStorage.setItem(
    SUBCATEGORIES_STORAGE_KEY,
    JSON.stringify(normalized),
  );
  void import("@/lib/kv-cloud").then((m) =>
    m.dualWriteKv(SUBCATEGORIES_STORAGE_KEY, "contacts", normalized),
  );
}

/** Coerce any string into one of the 3 fixed top-level categories.
 *  Legacy strings like "Pain Management" collapse to "Specialist". */
export function sanitizeContactCategory(value: unknown): ContactCategory {
  const str = normalizeText(value);
  if (!str) return "Attorney";
  const { category } = migrateLegacyCategory(str);
  return category;
}

/** For the ContactGapPrompt / UI — given a free-form category hint, figure
 *  out the right top-level category and pre-fill sub-category if the hint
 *  was actually a legacy sub-category label. */
export function resolveCategoryHint(hint: string | undefined): {
  category: ContactCategory;
  subCategory?: string;
} {
  if (!hint) return { category: "Attorney" };
  return migrateLegacyCategory(hint);
}

// The old function names some files still reference — kept as thin
// wrappers so touching less code during the refactor still works. The
// exported `CONTACT_CATEGORIES` from mock-data is the authoritative list.
export { CONTACT_CATEGORIES } from "@/lib/mock-data";

/** Kept for backward compat with any lingering imports. Returns the
 *  FIXED three-tier top-level list — not user-editable. */
export function getDefaultContactCategories(): ContactCategory[] {
  return [...CONTACT_CATEGORIES];
}

/** Kept for backward compat. The flat categories list is no longer
 *  editable — this always returns the fixed top-level list. */
export function loadContactCategories(): ContactCategory[] {
  return [...CONTACT_CATEGORIES];
}

/* ── Office top-level categories ─────────────────────────────────────
 * Each office can add, rename, and remove top-level contact categories
 * (Settings → Templates → Contacts). Stored per office in the cloud.
 *
 * Built-in categories keep a fixed internal key that is exactly the name
 * contacts are saved under ("Attorney", "Imaging Center", "Specialist",
 * "Acute Care", "Insurance Agent"). Renaming a built-in only changes its
 * display label, so attorney picking, imaging lookups, specialist
 * referrals, marketing and the G.O.A.T. connector keep matching the same
 * stored value. A category an office adds uses its own name as its key;
 * renaming it moves its contacts and sub-categories to the new name.
 *
 * Offices that never touched this list have nothing saved here, so they
 * get exactly the five built-ins, as before. New offices start the same. */
export const TOP_CATEGORIES_STORAGE_KEY = "casemate.contact-top-categories.v1";
const TOP_CATEGORIES_CHANGED_EVENT = "notegoat:contact-top-categories-changed";

export interface ContactTopCategory {
  /** Stored value on contacts (built-ins: their original name). */
  key: string;
  /** What the office sees. */
  label: string;
  builtIn: boolean;
}

export function getDefaultContactTopCategories(): ContactTopCategory[] {
  return CONTACT_CATEGORIES.map((key) => ({ key, label: key, builtIn: true }));
}

function normalizeTopCategories(value: unknown): ContactTopCategory[] {
  if (!Array.isArray(value)) return getDefaultContactTopCategories();
  const out: ContactTopCategory[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const key = normalizeText(row.key);
    if (!key || seen.has(key.toLowerCase())) continue;
    const label = normalizeText(row.label) || key;
    seen.add(key.toLowerCase());
    out.push({ key, label, builtIn: (CONTACT_CATEGORIES as string[]).includes(key) });
  }
  // An empty saved list would leave the office with no categories at all.
  return out.length ? out : getDefaultContactTopCategories();
}

/** True when this office saved its own top-level list. */
export function hasCustomContactTopCategories(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.localStorage.getItem(TOP_CATEGORIES_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadContactTopCategories(): ContactTopCategory[] {
  if (typeof window === "undefined") return getDefaultContactTopCategories();
  try {
    const raw = window.localStorage.getItem(TOP_CATEGORIES_STORAGE_KEY);
    if (!raw) return getDefaultContactTopCategories();
    return normalizeTopCategories(JSON.parse(raw));
  } catch {
    return getDefaultContactTopCategories();
  }
}

export function saveContactTopCategories(list: ContactTopCategory[]): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeTopCategories(list);
  window.localStorage.setItem(TOP_CATEGORIES_STORAGE_KEY, JSON.stringify(normalized));
  window.dispatchEvent(new Event(TOP_CATEGORIES_CHANGED_EVENT));
  void import("@/lib/kv-cloud").then((m) =>
    m.dualWriteKv(TOP_CATEGORIES_STORAGE_KEY, "contacts", normalized),
  );
}

export function onContactTopCategoriesChange(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === TOP_CATEGORIES_STORAGE_KEY) callback();
  };
  window.addEventListener(TOP_CATEGORIES_CHANGED_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(TOP_CATEGORIES_CHANGED_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}

/** Display label for a stored category key. */
export function contactCategoryLabel(
  key: string,
  list: ContactTopCategory[] = loadContactTopCategories(),
): string {
  const k = normalizeLookup(key ?? "");
  const hit = list.find((c) => c.key.toLowerCase() === k);
  return hit ? hit.label : key;
}

/** If a saved contact category names one of the office's own top-level
 *  categories (by key or by label), return its key. */
function matchOfficeTopCategory(raw: string): string | null {
  if (typeof window === "undefined") return null;
  if (!hasCustomContactTopCategories()) return null;
  const k = normalizeLookup(raw);
  const list = loadContactTopCategories();
  const byKey = list.find((c) => c.key.toLowerCase() === k);
  if (byKey) return byKey.key;
  const byLabel = list.find((c) => c.label.toLowerCase() === k);
  return byLabel ? byLabel.key : null;
}
