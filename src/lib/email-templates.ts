"use client";

import {
  EMAIL_TEMPLATES_STORAGE_KEY,
  resolveEmailTemplates,
  type EmailTemplate,
} from "@/lib/email-template-core";

/**
 * Every saved row (deleted markers included). Nothing saved yet means the
 * starter templates. localStorage is only this computer's copy; the save below
 * also writes the workspace_kv cloud row that the whole office shares.
 */
export function loadAllEmailTemplates(): EmailTemplate[] {
  if (typeof window === "undefined") return resolveEmailTemplates(null);
  try {
    const raw = window.localStorage.getItem(EMAIL_TEMPLATES_STORAGE_KEY);
    return resolveEmailTemplates(raw ? JSON.parse(raw) : null);
  } catch {
    return resolveEmailTemplates(null);
  }
}

export function saveEmailTemplates(rows: EmailTemplate[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(EMAIL_TEMPLATES_STORAGE_KEY, JSON.stringify(rows));
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(EMAIL_TEMPLATES_STORAGE_KEY, "tasks", rows));
}
