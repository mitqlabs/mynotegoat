"use client";

import { useMemo } from "react";
import type { GoatBlock } from "@/lib/goat";
import { parseRecommendationGroups } from "@/lib/report-generator";
import { FindingsBlock } from "@/components/goat-findings-block";

/**
 * Read view for Edit Specialist Referral → Recommendations. Shows the stored text laid out
 * like the G.O.A.T. Suggestion card: bold headings in the normal text color, items under
 * each heading with no leading dash. Display only: the stored text is never changed.
 * Click (or Enter / Space) opens the normal textarea for editing.
 */
export function RecommendationsReadView({ text, onEdit }: { text: string; onEdit: () => void }) {
  const groups = useMemo(() => parseRecommendationGroups(text, { strictHeadings: true }), [text]);
  return (
    <div
      aria-label="Recommendations (click to edit)"
      className="min-h-[140px] min-w-full cursor-text rounded-[14px] border px-3 py-2 text-sm"
      data-recs-read-view
      onClick={onEdit}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onEdit();
        }
      }}
      role="button"
      style={{
        borderColor: "var(--field-border)",
        background: "var(--field-bg)",
        color: "var(--text-main)",
        boxShadow: "var(--field-shadow)",
        maxHeight: "60vh",
        overflow: "auto",
      }}
      tabIndex={0}
      title="Click to edit"
    >
      {groups.map((g, i) => (
        <FindingsBlock block={{ heading: g.heading, items: g.items, plain: true } as GoatBlock} highlight={[]} key={i} tone="plain" />
      ))}
    </div>
  );
}
