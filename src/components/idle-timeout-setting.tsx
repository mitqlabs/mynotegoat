"use client";

import { useOfficeSettings } from "@/hooks/use-office-settings";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { isAdminTier } from "@/lib/admin-access";
import {
  IDLE_TIMEOUT_OPTIONS,
  idleTimeoutActivitySummary,
  idleTimeoutLabel,
  normalizeIdleTimeoutMinutes,
} from "@/lib/idle-logout";
import { logActivity } from "@/lib/activity-log";

/**
 * Settings → Office Information: how long the office can sit idle before
 * everyone is signed out (or sign out when the browser closes / never).
 * Saved in the office's cloud settings, so it applies to every user and device
 * in the office. Office admins (and the owner) only.
 */
export function IdleTimeoutSetting() {
  const { roleTier } = useWorkspaceAccess();
  const { officeSettings, updateOfficeSettings } = useOfficeSettings();
  if (!isAdminTier(roleTier)) return null;
  const value = normalizeIdleTimeoutMinutes(officeSettings.idleTimeoutMinutes);

  return (
    <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3 space-y-2">
      <label className="grid gap-2">
        <span className="text-sm font-semibold text-[var(--text-main)]">Auto Sign-Out After Inactivity</span>
        <select
          className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
          onChange={(event) => {
            const next = normalizeIdleTimeoutMinutes(event.target.value);
            updateOfficeSettings({ idleTimeoutMinutes: next });
            logActivity({
              category: "team",
              action: "settings.idle_timeout",
              summary: idleTimeoutActivitySummary(next),
            });
          }}
          value={String(value)}
        >
          {IDLE_TIMEOUT_OPTIONS.map((option) => (
            <option key={String(option)} value={String(option)}>
              {idleTimeoutLabel(option)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
