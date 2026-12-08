import type { SettingsSectionKey } from "./settings-catalog";
import { SETTINGS_TAB_WRAPPERS, SETTINGS_TABS, settingsParentOf, type SettingsTabId } from "./settings-search";

/**
 * Settings sections that fold open and closed from their header.
 *
 * Two situations open a group on their own, without the user tapping it:
 *  - a focused tab (anything but "Everything") shows its wrapper groups
 *    (Office Settings, Macros, Templates, Admin) open, so the tab's
 *    contents are visible right away;
 *  - an active Settings search opens every match.
 *
 * Those are only starting points. Once the user taps a header (or Expand
 * All / Collapse All), that section follows the user's own choice.
 */
export function settingsSectionIsOpen(args: {
  key: SettingsSectionKey;
  /** The user's own open/closed choice for each section. */
  expanded: Record<SettingsSectionKey, boolean>;
  /** Sections the user opened or closed by hand (or with Expand/Collapse All). */
  touched: ReadonlySet<SettingsSectionKey>;
  activeTab: SettingsTabId;
  searchActive: boolean;
}): boolean {
  const { key, expanded, touched, activeTab, searchActive } = args;
  if (!touched.has(key)) {
    if (searchActive) return true;
    if (activeTab !== "all" && SETTINGS_TAB_WRAPPERS.has(key)) return true;
  }
  return Boolean(expanded[key]);
}

/** Wrapper groups shown on a tab (none on "Everything"). */
export function settingsTabWrappers(tab: SettingsTabId): SettingsSectionKey[] {
  if (tab === "all") return [];
  const def = SETTINGS_TABS.find((t) => t.id === tab);
  if (!def) return [];
  return def.keys.filter((key) => SETTINGS_TAB_WRAPPERS.has(key));
}

/** A section plus every section it sits inside (Rooms -> Schedule), so a deep link opens the whole path. */
export function settingsOpenPath(key: SettingsSectionKey): SettingsSectionKey[] {
  const path: SettingsSectionKey[] = [key];
  let parent = settingsParentOf(key);
  while (parent && !path.includes(parent)) {
    path.push(parent);
    parent = settingsParentOf(parent);
  }
  return path;
}
