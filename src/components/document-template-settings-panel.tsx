"use client";

import { useMemo, useRef, useState } from "react";
import {
  RichTextTemplateEditor,
  type RichTextTemplateEditorHandle,
} from "@/components/rich-text-template-editor";
import { useDocumentTemplates } from "@/hooks/use-document-templates";
import {
  documentFontOptions,
  documentTemplateFields,
  documentTemplateFieldGroups,
  getDocumentTemplatePromptIds,
  humanizeTemplatePromptId,
  renderDocumentTemplate,
  type DocumentTemplate,
  type DocumentTemplateScope,
} from "@/lib/document-templates";
import {
  applyLabelValueHangingIndent,
  stripHtmlIndentation,
} from "@/lib/document-html-layout";
import type { OfficeSettings } from "@/lib/office-settings";
import { appConfirm } from "@/components/app-dialog";
import { isBlankOffice } from "@/lib/office-starter";

const demoPatientContext: Record<string, string> = {
  TODAY_DATE: "03/16/2026",
  PATIENT_FULL_NAME: "John Doe",
  PATIENT_FIRST_NAME: "John",
  PATIENT_LAST_NAME: "Doe",
  PATIENT_DOB: "05/12/1990",
  PATIENT_SEX: "Male",
  MARITAL_STATUS: "Single",
  DATE_OF_INJURY: "03/01/2026",
  ADDITIONAL_DATES_OF_INJURY: "03/15/26",
  ALL_DATES_OF_INJURY: "03/01/26, 03/15/26",
  PATIENT_PHONE: "818-555-0144",
  PATIENT_EMAIL: "john.doe@example.com",
  CASE_NUMBER: "030126DOJO",
  ATTORNEY_NAME: "Doe & Associates",
  ATTORNEY_PHONE: "818-405-0048",
  ATTORNEY_FAX: "818-405-1122",
  ATTORNEY_EMAIL: "pi@doelaw.com",
  ATTORNEY_ADDRESS: "123 Main St, Glendale, CA 91205",
  SPECIALIST_NAME: "Dr. Raymond Tatevossian",
  SPECIALIST_PHONE: "818-325-2088",
  SPECIALIST_FAX: "818-325-2096",
  SPECIALIST_EMAIL: "new.patient@csppdoctors.com",
  SPECIALIST_ADDRESS: "456 Clinic Rd, Glendale, CA 91203",
  REFERRAL_SENT_DATE: "03/16/2026",
  REFERRAL_SCHEDULED_DATE: "03/23/2026",
  IMAGING_TYPE: "MRI",
  IMAGING_CENTER: "Diagnostic Imaging Network",
  IMAGING_PHONE: "818-555-0199",
  IMAGING_FAX: "818-555-0188",
  IMAGING_EMAIL: "referrals@diagnosticimaging.example",
  IMAGING_ADDRESS: "789 Scan Blvd, Glendale, CA 91204",
  IMAGING_REGIONS: "Cervical, Lumbar",
  IMAGING_SENT_DATE: "03/16/2026",
  IMAGING_DONE_DATE: "03/23/2026",
  IMAGING_REPORT_RECEIVED_DATE: "03/27/2026",
  IMAGING_REPORT_REVIEWED_DATE: "03/29/2026",
};

const templateTokenPattern = /\{\{\s*([A-Z0-9_]+)\s*\}\}/g;

function insertionTokenForField(fieldToken: string) {
  return `{{${fieldToken}}}`;
}

function getTemplateTypeLabel(scope: DocumentTemplateScope) {
  if (scope === "specialistReferral") {
    return "Specialist Template";
  }
  if (scope === "imagingRequest") {
    return "Imaging Template";
  }
  return "Letter Template";
}

function findTemplateByScope(
  templates: DocumentTemplate[],
  scope: "specialistReferral" | "imagingRequest",
) {
  const byScope = templates.filter((entry) => entry.scope === scope);
  return byScope.find((entry) => entry.active) ?? byScope[0] ?? null;
}

type DocumentTemplateSettingsPanelProps = {
  officeSettings: OfficeSettings;
  preferredScope?: DocumentTemplateScope | null;
};

export function DocumentTemplateSettingsPanel({
  officeSettings,
  preferredScope = null,
}: DocumentTemplateSettingsPanelProps) {
  const {
    documentTemplates,
    addLetterTemplate,
    ensureScopeTemplate,
    updateTemplate,
    updateHeader,
    removeTemplate,
    resetToDefaults,
  } = useDocumentTemplates();

  const headerEditorRef = useRef<RichTextTemplateEditorHandle | null>(null);
  const bodyEditorRef = useRef<RichTextTemplateEditorHandle | null>(null);

  const specialistTemplate = useMemo(
    () => findTemplateByScope(documentTemplates.templates, "specialistReferral"),
    [documentTemplates.templates],
  );
  const imagingTemplate = useMemo(
    () => findTemplateByScope(documentTemplates.templates, "imagingRequest"),
    [documentTemplates.templates],
  );
  const letterTemplates = useMemo(
    () => documentTemplates.templates.filter((entry) => entry.scope === "generalLetter"),
    [documentTemplates.templates],
  );

  const editorTemplateList = useMemo(() => {
    const list: DocumentTemplate[] = [];
    if (specialistTemplate) {
      list.push(specialistTemplate);
    }
    if (imagingTemplate) {
      list.push(imagingTemplate);
    }
    return [...list, ...letterTemplates];
  }, [imagingTemplate, letterTemplates, specialistTemplate]);

  // A new office: the Specialist and Imaging templates show once, under
  // Fixed Templates, not again in the list below (office-starter.ts).
  const [blankOffice] = useState(() => isBlankOffice());
  const listedTemplates = blankOffice ? letterTemplates : editorTemplateList;

  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(() => {
    if (preferredScope) {
      const preferred = documentTemplates.templates.find((entry) => entry.scope === preferredScope);
      if (preferred) {
        return preferred.id;
      }
    }
    return documentTemplates.templates[0]?.id ?? null;
  });
  const [templateNameDraft, setTemplateNameDraft] = useState("School Note");
  const [error, setError] = useState("");
  // Draft for the runtime-prompt insert helper. The user types a
  // human label (e.g. "Work Order Number"), clicks Insert Prompt,
  // and the panel slugs it to a [[token_id]] inserted at the cursor.
  // Same render-time behavior as the typed-by-hand syntax — the body
  // gets scanned at PDF time and pops the prompt modal.
  const [promptLabelDraft, setPromptLabelDraft] = useState("");
  // Conditional-wrap mode. When ON, clicking an auto-field button
  // wraps the editor's current selection in {{#if FIELD}}...{{/if}}
  // instead of inserting the {{FIELD}} token at the cursor. Use case:
  // a Discharge Summary paragraph that mentions a "second
  // re-evaluation" only when that date field actually has a value.
  // Patients without the date get the paragraph silently dropped.
  const [conditionalWrapMode, setConditionalWrapMode] = useState(false);

  const selectedTemplate = useMemo(() => {
    if (selectedTemplateId) {
      const matched = editorTemplateList.find((entry) => entry.id === selectedTemplateId);
      if (matched) {
        return matched;
      }
    }
    if (preferredScope) {
      const preferred = editorTemplateList.find((entry) => entry.scope === preferredScope);
      if (preferred) {
        return preferred;
      }
    }
    return editorTemplateList[0] ?? null;
  }, [editorTemplateList, preferredScope, selectedTemplateId]);

  const previewContext = useMemo(
    () => ({
      TODAY_DATE: demoPatientContext.TODAY_DATE,
      OFFICE_NAME: officeSettings.officeName,
      OFFICE_ADDRESS: officeSettings.address,
      OFFICE_PHONE: officeSettings.phone,
      OFFICE_FAX: officeSettings.fax,
      OFFICE_EMAIL: officeSettings.email,
      DOCTOR_NAME: officeSettings.doctorName,
      ...demoPatientContext,
    }),
    [
      officeSettings.address,
      officeSettings.doctorName,
      officeSettings.email,
      officeSettings.fax,
      officeSettings.officeName,
      officeSettings.phone,
    ],
  );

  // Input fields ([[Work_Order]] tokens) in the selected template, in the
  // order they first appear. Each becomes a labelled text box when the
  // letter is generated for a patient.
  const usedInputFieldIds = useMemo(
    () => (selectedTemplate ? getDocumentTemplatePromptIds(selectedTemplate.body) : []),
    [selectedTemplate],
  );

  // The preview shows each input field as "[Work Order]" so you can see where
  // the typed value will print. Templates without input fields: unchanged.
  const previewInputAnswers = useMemo(() => {
    const ids = [
      ...usedInputFieldIds,
      ...(documentTemplates.header.active ? getDocumentTemplatePromptIds(documentTemplates.header.body) : []),
    ];
    if (ids.length === 0) return undefined;
    return Object.fromEntries(ids.map((id) => [id, `[${humanizeTemplatePromptId(id)}]`]));
  }, [documentTemplates.header.active, documentTemplates.header.body, usedInputFieldIds]);

  const previewBody = useMemo(() => {
    if (!selectedTemplate) {
      return "";
    }
    const rendered = renderDocumentTemplate(selectedTemplate.body, previewContext, undefined, previewInputAnswers);
    return applyLabelValueHangingIndent(stripHtmlIndentation(rendered));
  }, [previewContext, previewInputAnswers, selectedTemplate]);

  const previewHeader = useMemo(() => {
    if (!documentTemplates.header.active) {
      return "";
    }
    return renderDocumentTemplate(documentTemplates.header.body, previewContext, undefined, previewInputAnswers);
  }, [documentTemplates.header.active, documentTemplates.header.body, previewContext, previewInputAnswers]);

  const usedFieldTokens = useMemo(() => {
    if (!selectedTemplate) {
      return [];
    }
    const allowed = new Set(documentTemplateFields.map((field) => field.token));
    const used = new Set<string>();
    const matches = selectedTemplate.body.matchAll(templateTokenPattern);
    for (const match of matches) {
      const token = (match[1] ?? "").toUpperCase();
      if (allowed.has(token)) {
        used.add(token);
      }
    }
    return Array.from(used);
  }, [selectedTemplate]);

  const selectTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    setError("");
  };

  const handleAddLetterTemplate = () => {
    const createdId = addLetterTemplate(templateNameDraft);
    if (!createdId) {
      setError("Could not add template. Name may be missing or already in use.");
      return;
    }
    setError("");
    setSelectedTemplateId(createdId);
    setTemplateNameDraft("");
  };

  const handleEnsureSpecialistTemplate = () => {
    const templateId = specialistTemplate?.id ?? ensureScopeTemplate("specialistReferral");
    if (!templateId) {
      setError("Could not create Specialist Template.");
      return;
    }
    selectTemplate(templateId);
  };

  const handleEnsureImagingTemplate = () => {
    const templateId = imagingTemplate?.id ?? ensureScopeTemplate("imagingRequest");
    if (!templateId) {
      setError("Could not create Imaging Template.");
      return;
    }
    selectTemplate(templateId);
  };

  const canRemoveSelectedTemplate = selectedTemplate?.scope === "generalLetter";

  const insertTemplateFieldToken = (fieldToken: string) => {
    // CONDITIONAL WRAP MODE.
    // Toggle is at the top of the Insert Auto Fields panel. When on,
    // the user is expected to have selected some text in the editor
    // first — we wrap that selection in {{#if FIELD}}...{{/if}} using
    // the chosen field as the gate. If no text is selected, we fall
    // back to inserting an empty conditional block at the cursor that
    // the user can type into. Both behaviors flow through the
    // editor's execCommand("insertText"), which replaces the active
    // selection (or inserts at caret when collapsed).
    if (conditionalWrapMode) {
      const upperToken = fieldToken.toUpperCase();
      let selectedText = "";
      if (typeof window !== "undefined") {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
          selectedText = sel.toString();
        }
      }
      const wrapped = `{{#if ${upperToken}}}${selectedText}{{/if}}`;
      if (bodyEditorRef.current) {
        bodyEditorRef.current.insertText(wrapped);
        return;
      }
      if (!selectedTemplate) return;
      updateTemplate(selectedTemplate.id, { body: `${selectedTemplate.body}${wrapped}` });
      return;
    }

    const token = insertionTokenForField(fieldToken);
    if (bodyEditorRef.current) {
      bodyEditorRef.current.insertText(token);
      return;
    }
    if (!selectedTemplate) {
      return;
    }
    updateTemplate(selectedTemplate.id, { body: `${selectedTemplate.body}${token}` });
  };

  /** Turn a free-text label like "Work Order" into a token id the
   *  renderer can pick up: underscores between words, no punctuation,
   *  capitals kept so the text box label reads the same ("PO Number"
   *  stays "PO Number"). Empty / pure-symbol input → empty string. */
  const slugifyPromptLabel = (label: string): string => {
    return label
      .trim()
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  };

  const insertPromptToken = (existingId?: string) => {
    const id = existingId ?? slugifyPromptLabel(promptLabelDraft);
    if (!id) {
      setError("Type a label for the input field (e.g. \"Work Order\").");
      return;
    }
    setError("");
    const token = `[[${id}]]`;
    if (bodyEditorRef.current) {
      bodyEditorRef.current.insertText(token);
    } else if (selectedTemplate) {
      updateTemplate(selectedTemplate.id, { body: `${selectedTemplate.body}${token}` });
    }
    setPromptLabelDraft("");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          className="btn btn-secondary"
          onClick={async () => { if ((await appConfirm("Are you sure you want to reset to defaults? This will overwrite your current settings."))) resetToDefaults(); }}
          type="button"
        >
          Reset Document Template Defaults
        </button>
      </div>

      {error && <p className="text-sm font-semibold text-[#b43b34]">{error}</p>}

      <div className="grid gap-4 xl:grid-cols-[300px_1fr]">
        <article className="rounded-xl border border-[var(--line-soft)] bg-white p-3">
          <h4 className="text-lg font-semibold">Templates</h4>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Imaging + Specialist each use one fixed template. Add as many Letter/Note templates as you want.
          </p>

          <div className="mt-3 space-y-3">
            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
              <p className="text-sm font-semibold">Fixed Templates</p>
              <div className="mt-2 grid gap-2">
                <button
                  className={`w-full rounded-xl border px-3 py-2 text-left text-sm font-semibold ${
                    selectedTemplate?.id === specialistTemplate?.id
                      ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)]"
                      : "border-[var(--line-soft)] bg-white"
                  }`}
                  onClick={handleEnsureSpecialistTemplate}
                  type="button"
                >
                  {specialistTemplate ? "Specialist Template" : "+ Create Specialist Template"}
                </button>
                <button
                  className={`w-full rounded-xl border px-3 py-2 text-left text-sm font-semibold ${
                    selectedTemplate?.id === imagingTemplate?.id
                      ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)]"
                      : "border-[var(--line-soft)] bg-white"
                  }`}
                  onClick={handleEnsureImagingTemplate}
                  type="button"
                >
                  {imagingTemplate ? "Imaging Template" : "+ Create Imaging Template"}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
              <p className="text-sm font-semibold">Letters / Notes</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                For school notes, work notes, gym notes, and any custom letters.
              </p>
              <div className="mt-2 grid gap-2">
                <input
                  className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                  onChange={(event) => setTemplateNameDraft(event.target.value)}
                  placeholder="Template name (ex: School Note)"
                  value={templateNameDraft}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleAddLetterTemplate}
                  type="button"
                >
                  Add Letter Template
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {listedTemplates.map((template) => (
                <button
                  key={template.id}
                  className={`w-full rounded-xl border px-3 py-2 text-left ${
                    selectedTemplate?.id === template.id
                      ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_10%,transparent)]"
                      : "border-[var(--line-soft)] bg-white"
                  }`}
                  onClick={() => selectTemplate(template.id)}
                  type="button"
                >
                  <p className="font-semibold">{template.name}</p>
                  <p className="text-xs text-[var(--text-muted)]">{getTemplateTypeLabel(template.scope)}</p>
                </button>
              ))}
              {listedTemplates.length === 0 ? (
                <p className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 text-sm text-[var(--text-muted)]">
                  {blankOffice ? "No letter templates yet." : "No templates available."}
                </p>
              ) : null}
            </div>
          </div>
        </article>

        <article className="min-w-0 rounded-xl border border-[var(--line-soft)] bg-white p-4">
          {!selectedTemplate ? (
            <p className="text-sm text-[var(--text-muted)]">No templates available.</p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h5 className="text-base font-semibold">Shared Document Header</h5>
                  <span className="text-xs text-[var(--text-muted)]">Applied to all generated PDFs</span>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Keep office name/contact/logo here so every template starts with the same header.
                </p>
                <div className="mt-3 grid gap-3 md:grid-cols-[220px_auto_auto]">
                  <label className="grid gap-1">
                    <span className="text-sm font-semibold text-[var(--text-muted)]">Header Font</span>
                    <select
                      className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                      onChange={(event) => updateHeader({ fontFamily: event.target.value })}
                      value={documentTemplates.header.fontFamily}
                    >
                      {documentFontOptions.map((option) => (
                        <option key={`header-font-${option.value}`} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-2 self-end rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 text-sm font-semibold">
                    <input
                      checked={documentTemplates.header.active}
                      onChange={(event) => updateHeader({ active: event.target.checked })}
                      type="checkbox"
                    />
                    Header Enabled
                  </label>
                  <label className="inline-flex items-center gap-2 self-end rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2 text-sm font-semibold">
                    <input
                      checked={documentTemplates.header.showOfficeLogo}
                      onChange={(event) => updateHeader({ showOfficeLogo: event.target.checked })}
                      type="checkbox"
                    />
                    Include Office Logo
                  </label>
                </div>
                <div className="mt-3 grid gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Header Body</span>
                  <RichTextTemplateEditor
                    ref={headerEditorRef}
                    fontFamily={documentTemplates.header.fontFamily}
                    minHeightClassName="min-h-28"
                    onChange={(nextValue) => updateHeader({ body: nextValue })}
                    placeholder="Office name, address, phone, fax, email..."
                    value={documentTemplates.header.body}
                  />
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-[1fr_220px_auto]">
                <label className="grid gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Template Name</span>
                  <input
                    className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => updateTemplate(selectedTemplate.id, { name: event.target.value })}
                    value={selectedTemplate.name}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-sm font-semibold text-[var(--text-muted)]">Font</span>
                  <select
                    className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) => updateTemplate(selectedTemplate.id, { fontFamily: event.target.value })}
                    value={selectedTemplate.fontFamily}
                  >
                    {documentFontOptions.map((option) => (
                      <option key={`document-font-${option.value}`} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex items-center gap-2 self-end rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-sm font-semibold">
                  <input
                    checked={selectedTemplate.active}
                    onChange={(event) => updateTemplate(selectedTemplate.id, { active: event.target.checked })}
                    type="checkbox"
                  />
                  Active
                </label>
              </div>

              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {getTemplateTypeLabel(selectedTemplate.scope)}
              </p>

              <div className="grid gap-1">
                <span className="text-sm font-semibold text-[var(--text-muted)]">Template Body</span>
                <RichTextTemplateEditor
                  ref={bodyEditorRef}
                  fontFamily={selectedTemplate.fontFamily}
                  minHeightClassName="min-h-[320px]"
                  onChange={(nextValue) => updateTemplate(selectedTemplate.id, { body: nextValue })}
                  placeholder="Build your reusable template..."
                  value={selectedTemplate.body}
                />
              </div>

              <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Insert Auto Fields</p>
                  <p className="text-xs text-[var(--text-muted)]">Used in this template: {usedFieldTokens.length}</p>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Click any field to insert it at the current cursor position.
                </p>
                {/* Input field: a fill-in text box. Type a label and
                    click Insert; the panel drops a [[Work_Order]] token
                    at the cursor. When the letter is generated for a
                    patient, each input field becomes a labelled text
                    box (same label twice = one box, fills both spots);
                    the typed value prints in its place, blank prints
                    nothing. Same [[token]] syntax as typing by hand. */}
                <div className="mt-3 rounded-lg border border-dashed border-[var(--line-soft)] bg-white p-2" data-input-field-helper>
                  <p className="text-xs font-semibold text-[var(--text-main)]">
                    Input field (fill-in text box)
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    Adds a text box you fill in each time you generate this letter — e.g. &quot;Work Order&quot; on a subpoena invoice or &quot;Days Off&quot; on a school note. What you type prints in its place; left blank, it prints nothing.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      aria-label="Input field label"
                      className="min-w-0 flex-1 basis-40 rounded-lg border border-[var(--line-soft)] bg-white px-2 py-1 text-sm"
                      onChange={(event) => setPromptLabelDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          insertPromptToken();
                        }
                      }}
                      placeholder="Label, e.g. Work Order"
                      value={promptLabelDraft}
                    />
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => insertPromptToken()}
                      type="button"
                    >
                      + Insert Input Field
                    </button>
                  </div>
                  {usedInputFieldIds.length > 0 ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[var(--text-muted)]">In this template:</span>
                      {usedInputFieldIds.map((id) => (
                        <button
                          className="rounded-lg border border-[var(--brand-primary)] bg-[var(--bg-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--brand-primary)]"
                          key={`template-input-field-${id}`}
                          onClick={() => insertPromptToken(id)}
                          title={`Insert [[${id}]] again — the same text box fills every spot`}
                          type="button"
                        >
                          ✓ {humanizeTemplatePromptId(id)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                {/* Conditional wrap toggle. When on, the auto-field
                    buttons stop inserting plain {{TOKEN}} text and
                    start wrapping the editor's current selection in
                    {{#if TOKEN}}...{{/if}} instead. The renderer
                    drops conditional blocks entirely when the field
                    has no value, so a paragraph like "A second
                    re-evaluation was performed on..." can be tied to
                    the second re-exam date — patients without that
                    date never see the paragraph in their PDF. */}
                <div className="mt-3 rounded-lg border border-dashed border-amber-300 bg-amber-50 p-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-amber-950">
                    <input
                      checked={conditionalWrapMode}
                      onChange={(event) => setConditionalWrapMode(event.target.checked)}
                      type="checkbox"
                    />
                    <span>Conditional wrap mode</span>
                  </label>
                  <p className="mt-1 text-[11px] text-amber-900">
                    When ON, clicking a field below wraps your selected text in <code className="font-mono">{`{{#if FIELD}}...{{/if}}`}</code> instead of inserting the token. The paragraph will only appear in the generated PDF when that field has a value. Useful for "second re-exam" sentences that should drop when the patient never had one.
                  </p>
                </div>
                <div className="mt-3 space-y-3">
                  {documentTemplateFieldGroups.map((group) => (
                    <div key={`template-auto-group-${group.label}`}>
                      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.15em] text-[var(--text-muted)]">
                        {group.label}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {group.fields.map((field) => {
                          const selected = usedFieldTokens.includes(field.token);
                          return (
                            <button
                              key={`template-auto-field-${field.token}`}
                              className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                                selected
                                  ? "border-[var(--brand-primary)] bg-[var(--bg-soft)] text-[var(--brand-primary)]"
                                  : "border-[var(--line-soft)] bg-white text-[var(--text-main)]"
                              }`}
                              onClick={() => insertTemplateFieldToken(field.token)}
                              title={field.label}
                              type="button"
                            >
                              {selected ? "✓ " : ""}
                              {field.token}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
                <h5 className="text-base font-semibold">Preview (John Doe)</h5>
                <div className="mt-2 rounded-xl border border-[var(--line-soft)] bg-white p-3">
                  <div className="mx-auto max-w-[820px]">
                    {documentTemplates.header.active &&
                    documentTemplates.header.showOfficeLogo &&
                    officeSettings.logoDataUrl ? (
                      <img
                        alt="Office logo"
                        className="mb-3 ml-auto max-h-20"
                        src={officeSettings.logoDataUrl}
                      />
                    ) : null}
                    {previewHeader ? (
                      <div
                        className="preview-doc-content mb-4 whitespace-pre-wrap break-words text-sm leading-6"
                        dangerouslySetInnerHTML={{ __html: previewHeader }}
                        style={{ fontFamily: documentTemplates.header.fontFamily }}
                      />
                    ) : null}
                    <div
                      className="preview-doc-content whitespace-pre-wrap break-words text-sm leading-6"
                      dangerouslySetInnerHTML={{ __html: previewBody }}
                      style={{ fontFamily: selectedTemplate.fontFamily }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-[var(--text-muted)]">
                  Specialist and Imaging templates are fixed; only Letter templates can be removed.
                </p>
                <button
                  className="btn btn-secondary disabled:cursor-not-allowed disabled:opacity-45"
                  disabled={!canRemoveSelectedTemplate}
                  onClick={async () => {
                    if (!selectedTemplate || !canRemoveSelectedTemplate) {
                      return;
                    }
                    if (!(await appConfirm(`Delete template "${selectedTemplate.name}"? This cannot be undone.`))) return;
                    removeTemplate(selectedTemplate.id);
                    setSelectedTemplateId(null);
                  }}
                  type="button"
                >
                  Remove Template
                </button>
              </div>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
