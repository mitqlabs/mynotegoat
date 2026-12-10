"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { GoatBlock } from "@/lib/goat";
import { makeMatcher } from "@/lib/goat-terms";

/** Mark the searched words (and their synonyms) inside a snippet — whole words only. */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const matcher = useMemo(() => makeMatcher(terms), [terms]);
  if (!terms.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of matcher.ranges(text)) {
    if (start > at) parts.push(<Fragment key={`t${at}`}>{text.slice(at, start)}</Fragment>);
    parts.push(
      <mark key={`m${start}`} className="tone-warn-badge rounded px-0.5 text-inherit">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

/** One region's findings: a subheading, then each item on its own line, in full. */
export function FindingsBlock({ block, highlight, tone }: {
  block: GoatBlock;
  highlight: string[];
  /** "plain": heading in the normal text color (bold), not the blue accent. Default: unchanged. */
  tone?: "plain";
}) {
  const [all, setAll] = useState(false);
  const focused = block.focus && block.focus.length < block.items.length && !all;
  const shown = focused ? block.items.filter((_, i) => block.focus!.includes(i)) : block.items;
  return (
    <div className="mt-1.5">
      {block.heading &&
        (block.plain ? (
          <div className={`text-sm font-semibold ${tone === "plain" ? "text-[var(--text-main)]" : "text-[#2f7f93]"}`}>{block.heading}</div>
        ) : (
          <div className={`text-xs font-semibold uppercase tracking-wide ${tone === "plain" ? "text-[var(--text-main)]" : "text-[#2f7f93]"}`}>{block.heading}</div>
        ))}
      <ul className="mt-0.5 space-y-1 text-sm leading-snug">
        {shown.map((item, i) => (
          <li key={i} className="whitespace-pre-line">
            <Highlight text={item} terms={highlight} />
          </li>
        ))}
      </ul>
      {block.focus && block.focus.length < block.items.length && (
        <button
          className="mt-0.5 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          onClick={() => setAll((v) => !v)}
          type="button"
        >
          {all ? "Show less" : block.more ? `Show all ${block.items.length} ${block.more}` : `Show all ${block.items.length}${block.heading ? ` ${block.heading}` : ""} findings`}
        </button>
      )}
    </div>
  );
}
