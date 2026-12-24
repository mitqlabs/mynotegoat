"use client";

import { useCallback, useEffect, useState } from "react";
import { mergeNarrativeInputDefaults } from "@/lib/narrative-inputs";
import { copyTemplate, isTemplateNameTaken } from "@/lib/report-template-edit";
import {
  getDefaultNarrativeReportLibrary,
  loadNarrativeReportLibrary,
  saveNarrativeReportLibrary,
  type NarrativeReportLibrary,
  type NarrativeReportTemplate,
} from "@/lib/report-templates";

const STORAGE_KEY = "casemate.report-templates.v1";

function createTemplateId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readLibrary() {
  return mergeNarrativeInputDefaults(loadNarrativeReportLibrary());
}

export function useReportTemplates() {
  const [reportTemplates, setReportTemplates] = useState<NarrativeReportLibrary>(() => readLibrary());

  // Re-read when the cloud fallback writes the template data
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setReportTemplates(readLibrary());
      }
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, []);

  const updateLibrary = useCallback((updater: (current: NarrativeReportLibrary) => NarrativeReportLibrary) => {
    setReportTemplates((current) => {
      const next = updater(current);
      saveNarrativeReportLibrary(next);
      return next;
    });
  }, []);

  const addTemplate = useCallback(
    (nameDraft: string, bodyDraft: string) => {
      const name = nameDraft.trim();
      const body = bodyDraft.trim();
      if (!name || !body) {
        return null;
      }

      if (isTemplateNameTaken(reportTemplates.templates, name)) return null;
      const createdId = createTemplateId("report");
      updateLibrary((current) => ({
        ...current,
        templates: [
          ...current.templates,
          {
            id: createdId,
            name,
            body,
            fontFamily: current.templates[0]?.fontFamily ?? "Georgia, 'Times New Roman', serif",
            active: true,
            prompts: [],
          },
        ],
      }));

      return createdId;
    },
    [reportTemplates.templates, updateLibrary],
  );

  /** Write one edited template back (Template Creator's Save). */
  const saveTemplate = useCallback(
    (template: NarrativeReportTemplate) => {
      updateLibrary((current) => ({
        ...current,
        templates: current.templates.some((entry) => entry.id === template.id)
          ? current.templates.map((entry) =>
              entry.id === template.id ? { ...template, name: template.name.trim() || entry.name } : entry,
            )
          : [...current.templates, template],
      }));
    },
    [updateLibrary],
  );

  const duplicateTemplate = useCallback(
    (source: NarrativeReportTemplate, nameDraft: string) => {
      const name = nameDraft.trim();
      if (!name || isTemplateNameTaken(reportTemplates.templates, name)) return null;
      const createdId = createTemplateId("report");
      updateLibrary((current) => ({
        ...current,
        templates: [...current.templates, copyTemplate(source, createdId, name)],
      }));
      return createdId;
    },
    [reportTemplates.templates, updateLibrary],
  );

  const removeTemplate = useCallback(
    (id: string) => {
      updateLibrary((current) => {
        const nextTemplates = current.templates.filter((entry) => entry.id !== id);
        if (!nextTemplates.length) {
          return getDefaultNarrativeReportLibrary();
        }
        return {
          ...current,
          templates: nextTemplates,
        };
      });
    },
    [updateLibrary],
  );

  const resetToDefaults = useCallback(() => {
    const defaults = getDefaultNarrativeReportLibrary();
    setReportTemplates(defaults);
    saveNarrativeReportLibrary(defaults);
  }, []);

  return {
    reportTemplates,
    addTemplate,
    saveTemplate,
    duplicateTemplate,
    removeTemplate,
    resetToDefaults,
  };
}
