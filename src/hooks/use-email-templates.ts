"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EMAIL_TEMPLATES_STORAGE_KEY,
  applyEmailLiveEdit,
  liveEmailTemplates,
  type EmailTemplate,
  type EmailTemplateKind,
} from "@/lib/email-template-core";
import { loadAllEmailTemplates, saveEmailTemplates } from "@/lib/email-templates";
import { markLocalWrite, notifyChange, onLocalChange } from "@/lib/local-sync";

/**
 * The Attorney and Patient email templates. `attorneyTemplates` / `patientTemplates`
 * are only what people can see; deleted ones stay saved as markers so the delete
 * reaches every computer, but are never handed out.
 */
export function useEmailTemplates() {
  const [all, setAll] = useState<EmailTemplate[]>(() => loadAllEmailTemplates());
  const allRef = useRef(all);
  const selfWriteCountRef = useRef(0);

  useEffect(() => {
    return onLocalChange(EMAIL_TEMPLATES_STORAGE_KEY, () => {
      if (selfWriteCountRef.current > 0) {
        selfWriteCountRef.current--;
        return;
      }
      const fresh = loadAllEmailTemplates();
      allRef.current = fresh;
      setAll(fresh);
    });
  }, []);

  /** Change one list. The other list is left exactly as it is. */
  const updateEmailTemplates = useCallback((kind: EmailTemplateKind, updater: (current: EmailTemplate[]) => EmailTemplate[]) => {
    const others = liveEmailTemplates(allRef.current).filter((t) => t.kind !== kind);
    const mine = updater(liveEmailTemplates(allRef.current, kind)).map((t) => ({ ...t, kind }));
    const next = applyEmailLiveEdit(allRef.current, [...others, ...mine], new Date().toISOString());
    allRef.current = next;
    setAll(next);
    // Keep cloud echoes of our own saves from overwriting newer typing.
    markLocalWrite(EMAIL_TEMPLATES_STORAGE_KEY);
    saveEmailTemplates(next);
    selfWriteCountRef.current++;
    notifyChange(EMAIL_TEMPLATES_STORAGE_KEY);
  }, []);

  const attorneyTemplates = useMemo(() => liveEmailTemplates(all, "attorney"), [all]);
  const patientTemplates = useMemo(() => liveEmailTemplates(all, "patient"), [all]);
  return { emailTemplates: all, attorneyTemplates, patientTemplates, updateEmailTemplates };
}
