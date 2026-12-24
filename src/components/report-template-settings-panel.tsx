"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { appConfirm, appPrompt, appAlert } from "@/components/app-dialog";
import {
  RichTextTemplateEditor,
  type EditorSelection,
  type RichTextTemplateEditorHandle,
} from "@/components/rich-text-template-editor";
import { useDocumentTemplates } from "@/hooks/use-document-templates";
import { useReportTemplates } from "@/hooks/use-report-templates";
import { documentFontOptions } from "@/lib/document-templates";
import { loadOfficeSettings } from "@/lib/office-settings";
import { examOptions, normalizeExamPick, searchCatalog, tokenLabel, type ExamPick } from "@/lib/report-template-catalog";
import { readTemplateDrafts, writeTemplateDraft, type TemplateDraft } from "@/lib/report-template-drafts";
import { buildRuleHtml, isTemplateNameTaken, sameTemplate, scanTemplateBody } from "@/lib/report-template-edit";
import { buildSamplePreview } from "@/lib/report-template-sample";
import type { NarrativeReportTemplate } from "@/lib/report-templates";
import { loadAppointmentTypes } from "@/lib/schedule-appointment-types";
import { matchesSearchQuery } from "@/lib/search-match";
import { ExamSectionPicker } from "./report-template-creator/exam-section-picker";
import { FieldsTab } from "./report-template-creator/fields-tab";
import { QuestionsTab } from "./report-template-creator/questions-tab";
import { EXAM_CONDITION, RulesTab, ruleToken, type RuleDraft } from "./report-template-creator/rules-tab";
import { fieldClass, headingClass, Pill, SegmentedToggle } from "./report-template-creator/ui";

type Tab = "fields" | "exams" | "rules" | "questions";

const tabs: Array<{ value: Tab; label: string }> = [
  { value: "fields", label: "Fields" },
  { value: "exams", label: "Exam Sections" },
  { value: "rules", label: "Smart Rules" },
  { value: "questions", label: "Questions" },
];

const NEW_TEMPLATE_BODY = `Narrative Report\n\nPatient: {{PATIENT_FULL_NAME}}\nDate Of Injury: {{DATE_OF_INJURY}}\n\nHistory:\n{{FIRST_OBJECTIVE}}`;

/** Drafts are kept per office, so switching accounts never shows another office's work. */
function draftScope() {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem("casemate.active-workspace-id.v1") ?? "";
}

export function ReportTemplateSettingsPanel() {
  const { reportTemplates, addTemplate, saveTemplate, duplicateTemplate, removeTemplate, resetToDefaults } =
    useReportTemplates();
  const { documentTemplates } = useDocumentTemplates();
  const editorRef = useRef<RichTextTemplateEditorHandle | null>(null);

  const [appointmentTypes] = useState(() => loadAppointmentTypes());
  const typeNames = useMemo(() => appointmentTypes.map((type) => type.name), [appointmentTypes]);
  const firstExam: ExamPick = useMemo(
    () => normalizeExamPick({ exam: examOptions(typeNames).types[0]?.value ?? "ALL", number: "1", section: "SUBJECTIVE" }),
    [typeNames],
  );

  const [scope] = useState(draftScope);
  const [drafts, setDrafts] = useState<Record<string, TemplateDraft>>(() => readTemplateDrafts(scope));
  const [selectedId, setSelectedId] = useState("");
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [sample, setSample] = useState<"mri" | "noMri">("mri");
  const [tab, setTab] = useState<Tab>("fields");
  const [search, setSearch] = useState("");
  const [examPick, setExamPick] = useState<ExamPick>(firstExam);
  const [rule, setRule] = useState<RuleDraft>({ condition: "HAS_MRI", exam: firstExam, show: "", otherwise: "" });
  /** Highlighted text the rule builder was opened with. */
  const [ruleSelection, setRuleSelection] = useState<EditorSelection | null>(null);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [showUsed, setShowUsed] = useState(false);
  const [toast, setToast] = useState("");
  /** Bumped to reload the editor after Discard. */
  const [revision, setRevision] = useState(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saved = reportTemplates.templates.find((entry) => entry.id === selectedId) ?? reportTemplates.templates[0] ?? null;
  const draft = saved ? drafts[saved.id] : undefined;
  const template = draft?.template ?? saved;
  const dirty = Boolean(saved && draft && !sameTemplate(draft.template, saved));
  const changedElsewhere = Boolean(dirty && saved && draft && draft.base !== JSON.stringify(saved));

  const setDraft = (id: string, next: TemplateDraft | null) => {
    writeTemplateDraft(scope, id, next);
    setDrafts(readTemplateDrafts(scope));
  };

  /** Change the working copy of the open template. Nothing is saved until Save. */
  const edit = (next: NarrativeReportTemplate) => {
    if (!saved) return;
    if (sameTemplate(next, saved)) setDraft(saved.id, null);
    else setDraft(saved.id, { template: next, base: draft?.base ?? JSON.stringify(saved) });
  };

  const flash = (message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(""), 1600);
  };
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const save = () => {
    if (!saved || !template || !dirty) return;
    saveTemplate(template);
    setDraft(saved.id, null);
    flash("Template Saved");
  };

  const scan = scanTemplateBody(template?.body ?? "");
  const used = { ...scan, fieldSet: new Set(scan.fields) };

  const catalog = useMemo(() => searchCatalog(typeNames), [typeNames]);
  const findHits = () => {
    if (!search.trim() || !template) return [];
    const questions = template.prompts.map((prompt) => ({ token: prompt.token, label: prompt.label, group: "Questions" }));
    return [...questions, ...catalog].filter((hit) => matchesSearchQuery(search, [hit.label, hit.group, hit.token]));
  };
  const hits = findHits();

  const preview =
    view === "preview" && template
      ? buildSamplePreview({
          template,
          documentHeader: documentTemplates.header,
          logoDataUrl: loadOfficeSettings().logoDataUrl,
          typeNames,
          withMri: sample === "mri",
        })
      : null;

  if (!saved || !template) return null;

  const insertText = (text: string, label: string) => {
    if (editorRef.current) editorRef.current.insertText(text);
    else edit({ ...template, body: template.body + text });
    flash(`Inserted ${label}`);
  };
  const insertToken = (token: string) => insertText(`{{${token}}}`, tokenLabel(token, typeNames, template.prompts));

  /** Open the rule builder; highlighted text becomes "Show This". */
  const openRule = (patch: Partial<RuleDraft> = {}) => {
    const selection = editorRef.current?.getSelectedContent() ?? null;
    setRuleSelection(selection);
    setRule((current) => ({ ...current, ...patch, show: selection ? selection.text : current.show }));
    setSearch("");
    setTab("rules");
    setView("edit");
  };

  const insertRule = () => {
    const editor = editorRef.current;
    const keepFormatting = ruleSelection && ruleSelection.text === rule.show ? ruleSelection.html : undefined;
    const html = buildRuleHtml({ token: ruleToken(rule), show: rule.show, otherwise: rule.otherwise, showHtml: keepFormatting });
    if (!editor) edit({ ...template, body: template.body + html });
    else if (ruleSelection) editor.replaceRange(ruleSelection.range, html);
    else editor.insertHtml(html);
    setRuleSelection(null);
    setRule((current) => ({ ...current, show: "", otherwise: "" }));
    flash("Rule Inserted");
  };

  const selectTemplate = (id: string) => {
    setSelectedId(id);
    setRuleSelection(null);
    setRule((current) => ({ ...current, show: "", otherwise: "" }));
  };

  const askName = async (title: string, initial: string, exceptId?: string) => {
    const name = (await appPrompt("Template Name", { title, defaultValue: initial }))?.trim();
    if (!name) return null;
    if (isTemplateNameTaken(reportTemplates.templates, name, exceptId)) {
      await appAlert("A template with that name already exists.");
      return null;
    }
    return name;
  };

  const newTemplate = async () => {
    const name = await askName("New Template", "");
    const id = name ? addTemplate(name, NEW_TEMPLATE_BODY) : null;
    if (id) selectTemplate(id);
  };
  const duplicate = async () => {
    const name = await askName("Duplicate Template", `${template.name} Copy`);
    const id = name ? duplicateTemplate(template, name) : null;
    if (id) selectTemplate(id);
  };
  const rename = async () => {
    const name = await askName("Rename Template", template.name, template.id);
    if (!name) return;
    // The name saves right away; other unsaved edits stay unsaved.
    const renamed = { ...saved, name };
    saveTemplate(renamed);
    if (draft) setDraft(saved.id, { template: { ...draft.template, name }, base: JSON.stringify(renamed) });
  };
  const remove = async () => {
    if (!(await appConfirm(`Delete template "${template.name}"? This cannot be undone.`))) return;
    setDraft(saved.id, null);
    removeTemplate(saved.id);
    selectTemplate("");
  };

  return (
    <div
      className="relative space-y-3 text-[var(--text-main)]"
      data-testid="template-creator"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          save();
        }
      }}
    >
      {toast ? (
        <div className="pointer-events-none fixed left-1/2 top-16 z-50 -translate-x-1/2 rounded-xl bg-[var(--brand-primary)] px-5 py-2.5 text-sm font-bold text-[var(--on-brand)] shadow-lg">
          {toast}
        </div>
      ) : null}

      <div className="space-y-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-2" data-testid="creator-top-bar">
        <div className="flex flex-wrap items-center gap-1.5">
        <select aria-label="Template" className={`${fieldClass} !w-64 font-bold`} onChange={(event) => selectTemplate(event.target.value)} value={saved.id}>
          {reportTemplates.templates.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {(drafts[entry.id]?.template.name ?? entry.name) + (entry.active ? "" : " (Inactive)") + (drafts[entry.id] ? " •" : "")}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary btn-sm" onClick={newTemplate} type="button">
          + New Template
        </button>
        <button className="btn btn-secondary btn-sm" onClick={duplicate} type="button">
          Duplicate
        </button>
        <button className="btn btn-secondary btn-sm" onClick={rename} type="button">
          Rename
        </button>
        <button className="btn btn-secondary btn-sm" disabled={reportTemplates.templates.length <= 1} onClick={remove} type="button">
          Delete
        </button>
        <span className="flex-1" />
        <span aria-live="polite" className={`text-sm font-bold ${dirty ? "text-[var(--text-main)]" : "text-[var(--text-muted)]"}`} data-testid="save-state">
          {dirty ? (changedElsewhere ? "● Unsaved · Changed Elsewhere" : "● Unsaved Changes") : "✓ Saved"}
        </span>
        {dirty ? (
          <button
            className="btn btn-secondary btn-sm"
            onClick={async () => {
              if (!(await appConfirm("Discard unsaved changes to this template?"))) return;
              setDraft(saved.id, null);
              setRevision((current) => current + 1);
            }}
            type="button"
          >
            Discard
          </button>
        ) : null}
        <button className="btn btn-primary btn-sm" data-testid="save-template" disabled={!dirty} onClick={save} type="button">
          Save
        </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <SegmentedToggle
            label="View"
            onChange={setView}
            options={[
              { value: "edit", label: "Edit" },
              { value: "preview", label: "Live Preview" },
            ]}
            value={view}
          />
          <button className="btn btn-secondary btn-sm" onClick={() => setPageSetupOpen(true)} type="button">
            Page Setup
          </button>
          <span className="flex-1" />
          {view === "preview" ? (
            <SegmentedToggle
              label="Sample Case"
              onChange={setSample}
              options={[
                { value: "mri", label: "Sample: With MRI" },
                { value: "noMri", label: "Sample: No MRI" },
              ]}
              value={sample}
            />
          ) : null}
        </div>
      </div>

      {view === "preview" && preview ? (
        <div className="flex h-[calc(100vh-150px)] min-h-[560px] flex-col gap-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
          {/* The finished document exactly as Reports and G.O.A.T.+ build it. */}
          <iframe
            className="mx-auto min-h-0 w-full max-w-[860px] flex-1 rounded-lg border border-[var(--line-soft)] bg-white"
            data-testid="live-preview"
            sandbox=""
            srcDoc={preview.html.replace("</head>", "<style>@media screen{html{background:#fff}body{margin:0;padding:40px 48px;color:#111}}</style></head>")}
            title="Live Preview"
          />
        </div>
      ) : null}

      {/* Stays mounted behind the preview so the cursor and highlight are kept. */}
      <div className={`${view === "edit" ? "grid" : "hidden"} grid-cols-[minmax(0,1fr)] gap-3 lg:h-[calc(100vh-150px)] lg:min-h-[560px] lg:grid-cols-[minmax(0,1fr)_380px]`}>
        <div className="flex h-[640px] min-h-0 min-w-0 flex-col gap-2 lg:h-auto">
          <RichTextTemplateEditor
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            fontFamily={template.fontFamily}
            hideTitle
            key={`${saved.id}-${revision}`}
            minHeightClassName="min-h-0 flex-1 !px-8 !py-6 !text-[15px] !leading-7"
            onChange={(body) => edit({ ...template, body })}
            placeholder="Build Your Report…"
            ref={editorRef}
            toolbarExtra={
              <button
                className="btn btn-primary btn-sm mr-2"
                data-testid="add-rule"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => openRule()}
                type="button"
              >
                Add If / Else Rule
              </button>
            }
            value={template.body}
          />
          {used.fields.length + used.rules.length ? (
            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2">
              <button aria-expanded={showUsed} className="flex w-full items-center justify-between text-sm font-bold" onClick={() => setShowUsed((current) => !current)} type="button">
                <span>In This Template ({used.fields.length + used.rules.length})</span>
                <span aria-hidden>{showUsed ? "▾" : "▸"}</span>
              </button>
              {showUsed ? (
                <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-auto">
                  {used.rules.map((token) => (
                    <span className="rounded-full border border-[var(--brand-primary)] px-2.5 py-1 text-xs font-bold" key={`rule-${token}`}>
                      If {tokenLabel(token, typeNames, template.prompts)}
                    </span>
                  ))}
                  {used.fields.map((token) => (
                    <span className="rounded-full border border-[var(--line-soft)] bg-[var(--bg-panel)] px-2.5 py-1 text-xs font-semibold" key={token}>
                      {tokenLabel(token, typeNames, template.prompts)}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <aside className="flex h-[640px] min-h-0 flex-col gap-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-3 lg:h-auto" data-testid="add-to-report">
          <h4 className="text-base font-bold">Add To Report</h4>
          <input
            aria-label="Search Fields Or Sections"
            className={fieldClass}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search Fields or Sections..."
            value={search}
          />
          {search.trim() ? null : (
            <div className="flex flex-wrap justify-between border-b border-[var(--line-soft)] pb-2" role="tablist">
              {tabs.map((entry) => (
                <button
                  aria-selected={tab === entry.value}
                  className={`whitespace-nowrap rounded-lg px-1.5 py-1.5 text-[12.5px] font-bold transition ${
                    tab === entry.value ? "bg-[var(--brand-primary)] text-[var(--on-brand)]" : "text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  }`}
                  key={entry.value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => (entry.value === "rules" ? openRule() : setTab(entry.value))}
                  role="tab"
                  type="button"
                >
                  {entry.label}
                </button>
              ))}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {search.trim() ? (
              hits.length ? (
                <div className="space-y-3">
                  {Array.from(new Set(hits.map((hit) => hit.group))).map((group) => {
                    const rows = hits.filter((hit) => hit.group === group);
                    return (
                      <section key={group}>
                        <h5 className={`mb-1.5 ${headingClass}`}>{group}</h5>
                        <div className="flex flex-wrap gap-1.5">
                          {rows.slice(0, 40).map((hit) => (
                            <Pill
                              key={hit.token}
                              onClick={() =>
                                // Has MRI is a yes/no condition, so it opens the rule builder.
                                /^HAS_/.test(hit.token) ? openRule({ condition: hit.token }) : insertToken(hit.token)
                              }
                              used={used.fieldSet.has(hit.token)}
                            >
                              {hit.label}
                            </Pill>
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
              ) : (
                <p className="py-4 text-center text-sm text-[var(--text-muted)]">No Matches</p>
              )
            ) : tab === "fields" ? (
              <FieldsTab onInsert={insertToken} used={used.fieldSet} />
            ) : tab === "exams" ? (
              <div className="space-y-3">
                <ExamSectionPicker onChange={setExamPick} typeNames={typeNames} value={examPick} />
                <div>
                  <p className={`mb-1 ${headingClass}`}>3 · Insert</p>
                  <button
                    className="btn btn-primary w-full !py-3 !text-base"
                    data-testid="insert-section"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertToken(ruleToken({ ...rule, condition: EXAM_CONDITION, exam: examPick }))}
                    type="button"
                  >
                    Insert Section
                  </button>
                  <p className="mt-2 text-center text-sm font-semibold text-[var(--text-muted)]">
                    {tokenLabel(ruleToken({ ...rule, condition: EXAM_CONDITION, exam: examPick }), typeNames)}
                  </p>
                </div>
                <button
                  className="btn btn-secondary w-full"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => openRule({ condition: EXAM_CONDITION, exam: examPick })}
                  type="button"
                >
                  Show Text Only If This Exists
                </button>
              </div>
            ) : tab === "rules" ? (
              <RulesTab
                draft={rule}
                onChange={setRule}
                onInsert={insertRule}
                onInsertOtherwise={() => insertText("{{else}}", "Otherwise")}
                onPreset={(condition) => openRule({ condition })}
                onShowFocus={() => {
                  if (rule.show) return;
                  const selection = editorRef.current?.getSelectedContent() ?? null;
                  if (!selection) return;
                  setRuleSelection(selection);
                  setRule((current) => ({ ...current, show: selection.text }));
                }}
                prompts={template.prompts}
                typeNames={typeNames}
                usedRules={used.rules}
              />
            ) : (
              <QuestionsTab key={saved.id} onChange={edit} onInsert={insertToken} template={template} used={used.fieldSet} />
            )}
          </div>
        </aside>
      </div>

      {pageSetupOpen ? (
        <div className="fixed inset-0 z-[90] flex justify-end bg-[rgba(15,46,70,0.5)]" onClick={() => setPageSetupOpen(false)}>
          <div
            aria-label="Page Setup"
            className="flex h-full w-full max-w-sm flex-col gap-4 overflow-y-auto border-l border-[var(--line-soft)] bg-[var(--bg-panel)] p-5"
            data-testid="page-setup"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-lg font-bold">Page Setup</h4>
              <button className="btn btn-primary btn-sm" onClick={() => setPageSetupOpen(false)} type="button">
                Done
              </button>
            </div>
            <label className="block">
              <span className={`mb-1 block ${headingClass}`}>Font</span>
              <select className={fieldClass} onChange={(event) => edit({ ...template, fontFamily: event.target.value })} value={template.fontFamily}>
                {documentFontOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input checked={template.active} onChange={(event) => edit({ ...template, active: event.target.checked })} type="checkbox" />
              Active Template
            </label>
            <button
              className="btn btn-secondary"
              onClick={() => {
                setPageSetupOpen(false);
                window.dispatchEvent(new Event("notegoat:open-document-templates"));
              }}
              type="button"
            >
              Edit Letterhead
            </button>
            <span className="flex-1" />
            <button
              className="btn btn-secondary"
              onClick={async () => {
                if (!(await appConfirm("Reset all report templates to defaults? This will overwrite your current settings."))) return;
                reportTemplates.templates.forEach((entry) => writeTemplateDraft(scope, entry.id, null));
                setDrafts(readTemplateDrafts(scope));
                resetToDefaults();
                selectTemplate("");
                setRevision((current) => current + 1);
                setPageSetupOpen(false);
              }}
              type="button"
            >
              Reset Report Template Defaults
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
