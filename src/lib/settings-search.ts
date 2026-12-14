import { settingsSearchCatalog, type SettingsSectionKey } from "@/lib/settings-catalog";
import { matchesSearchQuery, normalizeSearchText, searchQueryWords } from "@/lib/search-match";

/**
 * Settings page search. Sections that aren't CollapsibleSection catalog entries (Team Members, Features,
 * Marketing, Treatment Plan Settings) are indexed here so they match by title, description and aliases
 * exactly like catalog sections, and each lives on ONE tab (plus Everything).
 */
export type ExtraSectionId = "team" | "modules" | "marketing" | "treatmentPlan";

export interface ExtraSection {
  id: ExtraSectionId;
  title: string;
  description: string;
  aliases: string[];
  /** The single tab this section belongs to (it also shows on "Everything"). */
  tab: Exclude<SettingsTabId, "all" | "goat">;
  /** The wrapper it sits inside, so a search match also shows the wrapper. */
  parent?: SettingsSectionKey;
}

export const EXTRA_SECTIONS: ExtraSection[] = [
  {
    id: "team",
    title: "Team Members",
    description: "Invite staff, set each member's role, access, main location and which sections they see.",
    aliases: ["team", "staff", "member", "members", "user", "users", "invite", "login", "logins", "role", "roles", "access", "permissions", "overrides", "reset to role defaults", "main location", "default location", "deactivate", "disable", "doctor", "front desk", "manager", "admin"],
    tab: "office",
  },
  {
    id: "modules",
    title: "Features",
    description: "Turn off features your office doesn't use — they disappear from the menu and everywhere they appear.",
    aliases: ["features", "feature", "module", "modules", "module visibility", "hide", "show", "menu", "turn off", "turn on"],
    tab: "account",
  },
  {
    id: "marketing",
    title: "Marketing",
    description: "Manage the \"Our Rep\" list (who does marketing visits) and the \"Type of Contact\" options used when logging marketing activity, and which case statuses count toward a firm's Active and Total cases.",
    aliases: ["marketing", "our rep", "our reps", "rep", "reps", "marketing rep", "representative", "type of contact", "types of contact", "visit type", "visit types", "contact type", "case count", "firm", "firms", "attorney marketing", "outreach"],
    tab: "office",
  },
  {
    id: "treatmentPlan",
    title: "Treatment Plan",
    description: "Treatment plan macros and folders used when building a patient's plan.",
    aliases: ["treatment plan", "treatment plan settings", "plan", "plan macros", "treatment"],
    tab: "macros",
    parent: "macros",
  },
];

export interface SettingsSearchResult {
  /** Catalog sections that match (parents included so children are reachable). */
  keys: Set<SettingsSectionKey>;
  /** Non-catalog sections that match. */
  extras: Set<ExtraSectionId>;
  /** True when anything at all will be visible — the "no match" banner must key off this. */
  hasVisible: boolean;
}

function settingsMatch(query: string, fields: string[]): boolean {
  if (matchesSearchQuery(query, fields)) return true;
  // Keep the old plural stem ("members" finds "member") on top of the shared rules.
  const terms = searchQueryWords(query);
  const haystack = normalizeSearchText(fields.join(" "));
  return terms.every((term) => haystack.includes(term) || (term.length > 3 && term.endsWith("s") && haystack.includes(term.slice(0, -1))));
}

/** Returns null when search is inactive (show everything normally). */
/** Sections that moved inside another section. A search hit on one shows the section that now holds it. */
export const MERGED_SETTINGS_SECTIONS: Partial<Record<SettingsSectionKey, SettingsSectionKey>> = {
  attorneyUpdate: "attorneyEmailTemplates",
};

export function computeSettingsSearch(
  query: string,
  memberText: string[] = [],
): SettingsSearchResult | null {
  if (!searchQueryWords(query).length) return null;
  const keys = new Set<SettingsSectionKey>();
  for (const entry of settingsSearchCatalog) {
    if (!settingsMatch(query, [entry.title, entry.description ?? "", ...(entry.aliases ?? [])])) continue;
    // The Send Update Template now lives inside Attorney Email Templates.
    keys.add(MERGED_SETTINGS_SECTIONS[entry.key] ?? entry.key);
    if (entry.parent) keys.add(entry.parent);
  }
  const extras = new Set<ExtraSectionId>();
  for (const section of EXTRA_SECTIONS) {
    const base = [section.title, section.description, ...section.aliases];
    // Member names / emails make the Team Members section findable ("hannah").
    const fields = section.id === "team" ? [...base, ...memberText] : base;
    if (settingsMatch(query, fields)) {
      extras.add(section.id);
      if (section.parent) keys.add(section.parent);
    }
  }
  return { keys, extras, hasVisible: keys.size > 0 || extras.size > 0 };
}

/** Whether an extra section shows given the active tab ("all" = Everything) and search. */
export function showExtraSection(
  id: ExtraSectionId,
  activeTab: string,
  search: SettingsSearchResult | null,
): boolean {
  if (search) return search.extras.has(id);
  if (activeTab === "all") return true;
  return EXTRA_SECTIONS.find((s) => s.id === id)?.tab === activeTab;
}

/**
 * Settings tabs match the groups: Office, Macros, Templates (then G.O.A.T. and Account for the rest).
 * Each section key lists the tab it shows on; a wrapper lives on one tab, with its children.
 */
export type SettingsTabId = "office" | "macros" | "templates" | "goat" | "account" | "all";
export const SETTINGS_TABS: { id: SettingsTabId; label: string; keys: SettingsSectionKey[] }[] = [
  {
    id: "office",
    label: "Office",
    keys: [
      "officeSettings", "office", "caseStatuses", "patientPage",
      "schedule", "scheduleHours", "scheduleTypes", "scheduleStatuses", "scheduleRooms",
      "dashboard", "textReminders",
      "adminAccess",
      // Not in Mike's outline: kept on Office so they don't disappear.
      "themes", "sidebar",
    ],
  },
  { id: "macros", label: "Macros", keys: ["macros", "soapMacros", "billingMacros", "packageBuilder"] },
  {
    id: "templates",
    label: "Templates",
    keys: ["templates", "contactCategories", "documents", "reports", "smsTemplates", "attorneyEmailTemplates", "patientEmailTemplates", "emailSettings", "attorneyUpdate", "attorneyEmails", "autoNotes", "forms"],
  },
  { id: "goat", label: "G.O.A.T.", keys: ["goat", "goatPage"] },
  { id: "account", label: "Account", keys: ["admin", "diagnostics", "backup", "recovery", "security", "subscription"] },
  { id: "all", label: "Everything", keys: [] },
];
export const SETTINGS_TAB_WRAPPERS = new Set<SettingsSectionKey>(["goat", "officeSettings", "macros", "templates", "admin"]);

/** Tabs that no longer exist, and where their old ?tab= links go now. */
export const LEGACY_SETTINGS_TABS: Record<string, SettingsTabId> = {
  schedule: "office",
  reminders: "office",
  notes: "macros",
  forms: "templates",
  billing: "macros",
};

/** Turns a ?tab= value (current or old) into a tab, or null when it is neither. */
export function settingsTabFromParam(value: string | null): SettingsTabId | null {
  if (!value) return null;
  if (SETTINGS_TABS.some((tab) => tab.id === value)) return value as SettingsTabId;
  return LEGACY_SETTINGS_TABS[value] ?? null;
}

/** Sections that live inside another section's card; opening one opens the ones around it. */
export function settingsParentOf(key: SettingsSectionKey): SettingsSectionKey | null {
  if (MERGED_SETTINGS_SECTIONS[key]) return MERGED_SETTINGS_SECTIONS[key]!;
  const hit = settingsSearchCatalog.find((entry) => entry.key === key);
  if (hit?.parent) return hit.parent;
  const extra = EXTRA_SECTIONS.find((section) => section.id === key);
  return extra?.parent ?? null;
}

/** The tab an old or new ?section= link belongs on, or null when the key is unknown. */
export function settingsTabForSection(key: string | null): SettingsTabId | null {
  if (!key) return null;
  const extra = EXTRA_SECTIONS.find((section) => section.id === key);
  if (extra) return extra.tab;
  const hit = SETTINGS_TABS.find((tab) => tab.id !== "all" && (tab.keys as string[]).includes(key));
  return hit?.id ?? null;
}
