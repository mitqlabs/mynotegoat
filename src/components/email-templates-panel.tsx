"use client";

/**
 * Settings → Templates → Attorney Email Templates / Patient Email Templates.
 * One panel, used twice (kind decides which list). Each template is a Name, a
 * Subject and a Body. The Email button picks from this list and opens the
 * person's own mail app. Nothing here sends anything.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { appConfirm } from "@/components/app-dialog";
import { TokenChips } from "@/components/token-chips";
import { useDraftField } from "@/hooks/use-draft-field";
import { useEmailTemplates } from "@/hooks/use-email-templates";
import {
  ATTORNEY_STATUS_CHOICE_NAME,
  EXAMPLE_ATTORNEY_VALUES,
  EXAMPLE_PATIENT_VALUES,
  createEmailTemplate,
  emailFieldsFor,
  fillEmailTemplate,
  type EmailTemplate,
  type EmailTemplateKind,
} from "@/lib/email-template-core";

const field = "w-full rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-[var(--text-main)]";
const primary = "rounded-xl bg-[var(--brand-primary)] px-4 py-3 text-base font-bold text-[var(--on-brand)]";
const card = "min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] text-[var(--text-main)]";

function EmailTemplateCard({
  template,
  kind,
  open,
  onToggle,
  onChange,
  onDelete,
}: {
  template: EmailTemplate;
  kind: EmailTemplateKind;
  open: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<Pick<EmailTemplate, "name" | "subject" | "body">>) => void;
  onDelete: () => void;
}) {
  const [active, setActive] = useState<"subject" | "body">("body");
  const changeRef = useRef(onChange);
  useEffect(() => {
    changeRef.current = onChange;
  });
  const saveSubject = useCallback((subject: string) => changeRef.current({ subject }), []);
  const saveBody = useCallback((body: string) => changeRef.current({ body }), []);
  const [subjectRef, subject] = useDraftField<HTMLInputElement>(template.subject, saveSubject);
  const [bodyRef, body] = useDraftField<HTMLTextAreaElement>(template.body, saveBody);
  const { fields, labels } = emailFieldsFor(kind);
  const example = fillEmailTemplate(
    { subject: subject.draft, body: body.draft },
    kind === "attorney" ? EXAMPLE_ATTORNEY_VALUES : EXAMPLE_PATIENT_VALUES,
  );

  return (
    <div className={card} data-testid="email-template-card">
      <button className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-4 text-left" onClick={onToggle} type="button">
        <span className="min-w-0 flex-1">
          <span className="block break-words text-lg font-bold">{template.name}</span>
          {!open ? <span className="block truncate text-base text-[var(--text-muted)]">{template.subject}</span> : null}
        </span>
        <span className="text-[var(--text-muted)]">{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className="grid gap-3 border-t border-[var(--line-soft)] px-4 py-4">
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Name</span>
            <input
              aria-label="Template name"
              className={`${field} h-[42px]`}
              data-testid="email-template-name"
              defaultValue={template.name}
              key={`${template.id}:${template.name}`}
              onBlur={(event) => {
                const name = event.target.value.trim();
                if (name && name !== template.name) onChange({ name });
                else event.target.value = template.name;
              }}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Subject</span>
            <input
              className={`${field} h-[42px]`}
              data-testid="email-template-subject"
              defaultValue={template.subject}
              onBlur={() => subject.onBlur()}
              onFocus={() => {
                subject.onFocus();
                setActive("subject");
              }}
              onInput={subject.onInput}
              ref={subjectRef}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Body</span>
            <textarea
              className={`${field} min-h-[180px] py-2 font-[inherit]`}
              data-testid="email-template-body"
              defaultValue={template.body}
              onBlur={() => body.onBlur()}
              onFocus={() => {
                body.onFocus();
                setActive("body");
              }}
              onInput={body.onInput}
              ref={bodyRef}
              rows={8}
            />
          </label>
          <TokenChips
            fields={fields}
            labels={labels}
            onInsert={(name) => {
              const token = `{{${name}}}`;
              (active === "subject" && subjectRef.current ? subject : body).insertAtCaret(token);
            }}
            target="the email"
            testId="email-template-words"
          />
          <div className="grid content-start gap-1" data-testid="email-template-example">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Example</span>
            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] p-3 text-sm text-[var(--text-main)]">
              <p>
                <span className="font-semibold">Subject:</span> {example.subject}
              </p>
              <p className="mt-2 whitespace-pre-wrap">{example.body}</p>
            </div>
          </div>
          <button className="text-left text-base font-semibold text-[var(--text-main)]" data-testid="email-template-delete" onClick={onDelete} type="button">
            Delete
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function EmailTemplatesPanel({
  kind,
  initialOpenId = null,
  onEditStatus,
}: {
  kind: EmailTemplateKind;
  /** Screenshot harness. Opens this template. */
  initialOpenId?: string | null;
  /** Attorney list only: takes you to Settings → Attorney Update Template. */
  onEditStatus?: () => void;
}) {
  const { attorneyTemplates, patientTemplates, updateEmailTemplates } = useEmailTemplates();
  const templates = kind === "attorney" ? attorneyTemplates : patientTemplates;
  const [openId, setOpenId] = useState<string | null>(initialOpenId);

  const edit = (id: string, patch: Partial<Pick<EmailTemplate, "name" | "subject" | "body">>) =>
    updateEmailTemplates(kind, (current) => current.map((row) => (row.id === id ? { ...row, ...patch, updatedAt: new Date().toISOString() } : row)));

  const add = () => {
    const created = createEmailTemplate(kind);
    updateEmailTemplates(kind, (current) => [...current, created]);
    setOpenId(created.id);
  };

  const remove = async (id: string, name: string) => {
    if (!(await appConfirm(`Delete ${name}?`, { danger: true, confirmLabel: "Delete" }))) return;
    updateEmailTemplates(kind, (current) => current.filter((row) => row.id !== id));
    if (openId === id) setOpenId(null);
  };

  return (
    <div className="grid w-full min-w-0 max-w-full gap-3" data-testid={`email-templates-${kind}`}>
      <button className={`w-full ${primary}`} data-testid={`email-template-add-${kind}`} onClick={add} type="button">
        Add Template
      </button>
      {kind === "attorney" ? (
        <div className={card} data-testid="email-template-status">
          <div className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-4">
            <span className="min-w-0 flex-1 break-words text-lg font-bold">{ATTORNEY_STATUS_CHOICE_NAME}</span>
            <button
              className="shrink-0 rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 text-sm font-semibold text-[var(--brand-primary)] hover:bg-[var(--bg-soft)]"
              onClick={() => onEditStatus?.()}
              type="button"
            >
              Edit In Attorney Update Template
            </button>
          </div>
        </div>
      ) : null}
      {templates.length === 0 ? <p className="text-lg font-semibold text-[var(--text-main)]">No templates yet.</p> : null}
      {templates.map((template) => (
        <EmailTemplateCard
          key={template.id}
          kind={kind}
          onChange={(patch) => edit(template.id, patch)}
          onDelete={() => void remove(template.id, template.name)}
          onToggle={() => setOpenId(openId === template.id ? null : template.id)}
          open={openId === template.id}
          template={template}
        />
      ))}
    </div>
  );
}
