"use client";

import type { GoatBlock } from "@/lib/goat";
import { FindingsBlock } from "@/components/goat-findings-block";
import { GoatAvatar } from "@/components/goat-avatar";

export type GoatSuggestionContent =
  | {
      status: "found";
      blocks: Array<{ heading: string; items: string[] }>;
      /** The Patient File it was read from. */
      file: { name: string; date: string; dateLabel: "dated" | "uploaded" };
      /** Chosen from its file name ("PM REPORT"); the doctor's name isn't in the file. */
      nameOnly?: boolean;
    }
  | { status: "no-report" | "no-recs"; message: string; /** Patient Files not read yet. */ unread?: number };

/**
 * One shared "G.O.A.T. Suggestion" box: shows what G.O.A.T. read from a report,
 * laid out like the G.O.A.T. answer card (shared FindingsBlock), with a Use
 * button. Nothing is saved here — Use only fills the field in the open dialog.
 */
export function GoatSuggestion({
  suggestion,
  currentText,
  suggestionText,
  onUse,
  useLabel = "Use",
  onReadFiles,
  reading = false,
}: {
  suggestion: GoatSuggestionContent;
  /** What's in the target field now (to show "Used" once the suggestion is in it). */
  currentText: string;
  /** The plain text Use puts in the field. */
  suggestionText: string;
  onUse: () => void;
  useLabel?: string;
  /** Reads this patient's files that aren't read yet (the G.O.A.T. panel's Read files). */
  onReadFiles?: () => void;
  /** The reader is working on files right now. */
  reading?: boolean;
}) {
  const used = suggestion.status === "found" && Boolean(suggestionText.trim()) && currentText.includes(suggestionText.trim());
  return (
    <div className="theme-surface min-w-0 rounded-xl border border-[var(--line-soft)] px-3 py-2" data-goat-suggestion>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <GoatAvatar size={22} />
          <span className="rounded-md bg-[color-mix(in_srgb,var(--brand-primary)_20%,transparent)] px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--brand-ink)]">
            G.O.A.T.
          </span>
          Suggestion
        </div>
        {suggestion.status === "found" && (
          <button
            className="btn btn-primary btn-sm shrink-0 disabled:opacity-50"
            disabled={used}
            onClick={onUse}
            type="button"
          >
            {used ? "Used" : useLabel}
          </button>
        )}
      </div>
      <div className="mt-1.5">
        {suggestion.status === "found" ? (
            <>
            {suggestion.blocks.map((b, i) => (
              <FindingsBlock block={{ ...b, plain: true } as GoatBlock} highlight={[]} key={i} />
            ))}
            <p className="mt-2 border-t border-[var(--line-soft)] pt-1.5 text-xs text-[var(--text-muted)]">
              From: Patient Files — {suggestion.file.name}
              {suggestion.file.date ? ` (${suggestion.file.dateLabel === "dated" ? "Dated" : "Uploaded"} ${suggestion.file.date})` : ""}
              {suggestion.nameOnly ? " — chosen because the file name says PM report; the doctor's name isn't in it" : ""}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-[var(--text-muted)]">{suggestion.message}</p>
            {Boolean(suggestion.unread) && (reading || onReadFiles) && (
              reading ? (
                <p className="mt-1 text-xs text-[var(--text-muted)]">Reading files now… this updates when they finish.</p>
              ) : (
                <button className="mt-1 text-xs font-semibold text-[var(--brand-primary)] hover:underline" onClick={onReadFiles} type="button">
                  Read files
                </button>
              )
            )}
          </>
        )}
      </div>

    </div>
  );
}
