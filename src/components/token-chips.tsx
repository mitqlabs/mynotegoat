"use client";

import { useState } from "react";

/**
 * THE one row of {{TOKEN}} chips. Tapping a chip adds the token where the
 * caret is (the chip never steals focus from the editor). Used by the
 * Attorney Update Template and Auto-Notes.
 */
export function TokenChips<F extends string>({
  fields,
  labels,
  onInsert,
  target = "the text",
  testId,
}: {
  fields: readonly F[];
  labels: Record<F, string>;
  /** Called with the field name; insert `{{FIELD}}` at the caret. */
  onInsert: (field: F) => void;
  /** Shown in the chip tooltip: "Add {{X}} to <target>". */
  target?: string;
  testId?: string;
}) {
  const [added, setAdded] = useState<string>("");
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testId}>
      {fields.map((field) => (
        <button
          className="rounded-lg border border-[var(--line-soft)] px-2 py-1 text-xs text-[var(--text-main)] hover:bg-[var(--bg-soft)]"
          key={field}
          // Keep the caret in the editor, so the chip lands where he was typing.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onInsert(field);
            setAdded(field);
            window.setTimeout(() => setAdded((cur) => (cur === field ? "" : cur)), 1200);
          }}
          title={`Add {{${field}}} to ${target}`}
          type="button"
        >
          {added === field ? "Added" : labels[field]}
        </button>
      ))}
    </div>
  );
}
