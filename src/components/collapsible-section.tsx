"use client";

import type { ReactNode } from "react";

/**
 * A titled section with a chevron header that opens and closes. Controlled:
 * the caller owns `open` so it can be remembered in the cloud-backed settings.
 * `card` = the big bordered section; `inline` = a light sub-heading.
 */
export function CollapsibleSection({
  title,
  hint,
  open,
  onToggle,
  children,
  testId,
  variant = "card",
  actions,
  summary,
  className = "",
  bodyClassName,
}: {
  title?: string;
  hint?: string;
  open: boolean;
  onToggle: (next: boolean) => void;
  children: ReactNode;
  testId: string;
  variant?: "card" | "inline";
  /** Small controls on the right of the header (e.g. Refresh). Kept outside the toggle button. */
  actions?: ReactNode;
  /** Custom header content (several items in one compact row). Replaces title/hint when given. */
  summary?: ReactNode;
  className?: string;
  /** Extra classes for the opened body, e.g. "p-0" when the body draws its own edges. */
  bodyClassName?: string;
}) {
  const card = variant === "card";
  return (
    <section
      className={`${card ? "w-full min-w-0 max-w-full overflow-x-clip rounded-2xl border border-[var(--line-soft)] bg-[var(--bg-panel)]" : "w-full min-w-0 max-w-full"} ${className}`.trim()}
      data-open={open ? "true" : "false"}
      data-testid={testId}
    >
      <div className={`flex min-w-0 flex-wrap items-center justify-between gap-2 ${card ? "px-4 py-3" : "py-1"}`}>
        <button
          aria-controls={`${testId}-body`}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          data-testid={`${testId}-toggle`}
          onClick={() => onToggle(!open)}
          type="button"
        >
          <span aria-hidden className={`inline-block w-4 shrink-0 text-[var(--text-muted)] transition-transform ${open ? "rotate-90" : ""}`}>
            ▸
          </span>
          {summary ? (
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">{summary}</span>
          ) : (
          <span className="min-w-0">
            <span className={card ? "block text-base font-bold" : "block text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]"}>
              {title}
            </span>
            {hint && card && <span className="block text-sm font-normal text-[var(--text-muted)]">{hint}</span>}
          </span>
          )}
        </button>
        {actions ? <div className="min-w-0 max-w-full">{actions}</div> : null}
      </div>
      {open && (
        <div className={`${card ? "space-y-5 border-t border-[var(--line-soft)] px-4 py-4" : "pt-1"} ${bodyClassName ?? ""}`.trim()} id={`${testId}-body`}>
          {children}
        </div>
      )}
    </section>
  );
}
