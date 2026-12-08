"use client";

import { SettingsSection } from "@/components/settings-section";
import { useModuleVisibility } from "@/hooks/use-module-visibility";
import { HIDEABLE_FEATURES } from "@/lib/module-visibility";

/**
 * Settings → Features. The owner turns features on/off. A hidden feature
 * disappears from the sidebar and its entry points across the app; its
 * background behavior (e.g. Key Dates auto-populated by scheduling) keeps
 * running. Open/closed is controlled by the Settings page like every section.
 */
export function ModuleVisibilitySection({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) {
  const { isFeatureEnabled, setFeatureEnabled } = useModuleVisibility();

  const hiddenCount = HIDEABLE_FEATURES.filter((f) => !isFeatureEnabled(f.feature)).length;

  return (
    <SettingsSection
      description={hiddenCount > 0 ? `${hiddenCount} hidden` : undefined}
      isOpen={isOpen}
      onToggle={onToggle}
      title="Features"
    >
      <div>
        <p className="mb-2 text-xs text-[var(--text-muted)]">
          Patients and Settings are always available.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {HIDEABLE_FEATURES.map(({ feature, label }) => {
            const enabled = isFeatureEnabled(feature);
            return (
              <label
                key={feature}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              >
                <span className="text-sm font-medium">{label}</span>
                <button
                  aria-label={`${enabled ? "Disable" : "Enable"} ${label}`}
                  aria-pressed={enabled}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    enabled ? "bg-[var(--brand-primary)]" : "bg-[var(--line-strong)]"
                  }`}
                  onClick={(e) => {
                    e.preventDefault();
                    setFeatureEnabled(feature, !enabled);
                  }}
                  type="button"
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      enabled ? "translate-x-5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </label>
            );
          })}
        </div>
      </div>

    </SettingsSection>
  );
}
