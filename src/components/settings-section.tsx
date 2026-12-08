"use client";

import type { ReactNode } from "react";

/**
 * THE one collapsible card used by every Settings section (Office Settings,
 * Schedule, Team Members, Templates, ...). The whole header row opens and
 * closes it; buttons in `actions` keep their own click. Controlled: the
 * Settings page owns the open/closed state so tabs, search and deep links
 * can open it.
 */
export type SettingsSectionProps = {
  title: string;
  description?: string;
  isOpen: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
  /** When true, the section is skipped entirely (returns null). Used
   *  by the Settings smart-search filter — a non-matching section is
   *  hidden rather than rendered in a collapsed state. */
  hidden?: boolean;
  /** DOM id so other panels can scroll to this section. */
  id?: string;
};

export function SettingsSection({
  title,
  description,
  isOpen,
  onToggle,
  actions,
  children,
  hidden,
  id,
}: SettingsSectionProps) {
  if (hidden) return null;
  return (
    <section className="panel-card w-full min-w-0 max-w-full overflow-x-clip p-4" id={id}>
      <div
        className={`-mx-4 -mt-4 flex min-w-0 cursor-pointer flex-wrap items-start justify-between gap-3 px-4 pt-4 ${
          isOpen ? "" : "-mb-4 pb-4"
        }`}
        onClick={onToggle}
      >
        <button
          aria-expanded={isOpen}
          className="group flex min-w-0 flex-1 items-start justify-between gap-3 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          onClick={(event) => {
            // The header row around this button also toggles; don't toggle twice.
            event.stopPropagation();
            onToggle();
          }}
          type="button"
        >
          <div>
            <h3 className="text-xl font-semibold">{title}</h3>
            {description && <p className="text-sm text-[var(--text-muted)]">{description}</p>}
          </div>
          <span
            aria-hidden
            className={`mt-1 inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--line-soft)] text-sm transition-transform ${
              isOpen ? "rotate-180" : ""
            }`}
          >
            ⌄
          </span>
        </button>
        {actions ? (
          <div
            className="min-w-0 max-w-full cursor-auto [&_.btn]:max-w-full [&_.btn]:whitespace-normal"
            onClick={(event) => event.stopPropagation()}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {isOpen ? <div className="mt-3 w-full min-w-0 max-w-full">{children}</div> : null}
    </section>
  );
}
