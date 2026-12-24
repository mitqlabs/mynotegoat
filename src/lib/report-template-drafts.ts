/**
 * Unsaved Template Creator work. Held in memory only, so it survives moving
 * around NoteGoat; closing or reloading the tab warns first.
 */
import type { NarrativeReportTemplate } from "@/lib/report-templates";

export interface TemplateDraft {
  template: NarrativeReportTemplate;
  /** The saved copy the draft started from. */
  base: string;
}

const drafts = new Map<string, TemplateDraft>();
let warning = false;

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function syncWarning() {
  if (typeof window === "undefined") return;
  if (drafts.size > 0 && !warning) window.addEventListener("beforeunload", warnBeforeUnload);
  if (drafts.size === 0 && warning) window.removeEventListener("beforeunload", warnBeforeUnload);
  warning = drafts.size > 0;
}

export function readTemplateDrafts(scope: string): Record<string, TemplateDraft> {
  const out: Record<string, TemplateDraft> = {};
  for (const [key, draft] of drafts) {
    if (key.startsWith(`${scope}|`)) out[draft.template.id] = draft;
  }
  return out;
}

export function writeTemplateDraft(scope: string, id: string, draft: TemplateDraft | null) {
  if (draft) drafts.set(`${scope}|${id}`, draft);
  else drafts.delete(`${scope}|${id}`);
  syncWarning();
}
