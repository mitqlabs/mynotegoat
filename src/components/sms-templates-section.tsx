"use client";

/**
 * Text Reminders → SMS Templates.
 * Create a template, then Create Shortcut. The shortcut row is one Add button and the saved Device code.
 */

import { useEffect, useRef, useState } from "react";
import { DraftTextarea } from "@/components/draft-textarea";
import { CollapsibleSection } from "@/components/collapsible-section";
import { appConfirm } from "@/components/app-dialog";
import { useSmsTemplates } from "@/hooks/use-sms-templates";
import { MESSAGE_WORDS } from "@/lib/message-library";
import { legacyRules, newRuleId, shortcutName, withRules } from "@/lib/text-rules";
import type { SmsReminderSettings, TextRule, TextWhenKind } from "@/lib/sms-reminders";
import { createSmsTemplate } from "@/lib/sms-templates";
import { AutomationHint, ShortcutAddRow, useSavedDeviceCode } from "@/components/create-shortcut-section";

const field = "w-full rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-[var(--text-main)]";
const wordBtn = "rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-2 text-sm font-semibold text-[var(--text-main)]";
const primary = "rounded-xl bg-[var(--brand-primary)] px-4 py-4 text-lg font-bold text-[var(--on-brand)]";

const WHEN: { kind: TextWhenKind; label: string }[] = [
  { kind: "day-before", label: "Day before the visit" },
  { kind: "birthday", label: "Birthdays" },
  { kind: "open-day", label: "Days the office is open" },
  { kind: "hours-before", label: "24 hours before the visit" },
];

const HOURS = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

function hourChoice(hour: number): string {
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${shown} ${hour >= 12 ? "PM" : "AM"}`;
}

type DeviceRef = { id: string; kind: string | null; revoked_at: string | null };

export function SmsTemplatesSection({
  settings,
  update,
  open,
  onToggle,
  initialOpenId = null,
  devices = [],
  workspaceId = "",
  onChanged,
  savedCode,
  howOpen = false,
}: {
  settings: SmsReminderSettings;
  update: (patch: Partial<SmsReminderSettings>) => void;
  open: boolean;
  onToggle: (next: boolean) => void;
  /** Screenshot harness. Opens this template. */
  initialOpenId?: string | null;
  devices?: DeviceRef[];
  workspaceId?: string;
  onChanged?: () => void;
  /** Screenshot harness. A string is a saved code. null means none is saved. Omit to load it. */
  savedCode?: string | null;
  /** Screenshot harness. Opens the How? line. */
  howOpen?: boolean;
}) {
  const { smsTemplates, updateSmsTemplates } = useSmsTemplates();
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [kind, setKind] = useState<TextWhenKind>("day-before");
  const [hour, setHour] = useState(8);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    };
  }, []);
  const rules = settings.rules ?? legacyRules(settings);
  const code = useSavedDeviceCode({
    devices,
    workspaceId,
    savedCode,
    onChanged,
  });

  const edit = (id: string, patch: { name?: string; body?: string }) =>
    updateSmsTemplates((current) => current.map((row) => (row.id === id ? { ...row, ...patch, updatedAt: new Date().toISOString() } : row)));

  const add = () => {
    const created = createSmsTemplate("New template", "Hi {first name}, ");
    updateSmsTemplates((current) => [...current, created]);
    setOpenId(created.id);
    onToggle(true);
  };

  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    const onNew = () => addRef.current();
    window.addEventListener("notegoat:new-text-template", onNew);
    return () => window.removeEventListener("notegoat:new-text-template", onNew);
  }, []);

  const saveRules = (next: TextRule[]) => update(withRules(settings, next));

  const createShortcut = (templateId: string) => {
    const nextRule: TextRule = { id: newRuleId(), templateId, on: true, kind, hour };
    nextRule.shortcutName = shortcutName(nextRule);
    saveRules([...rules, nextRule]);
    setDraftId(null);
  };

  const removeRule = async (rule: TextRule) => {
    if (!(await appConfirm("Delete this shortcut?", { confirmLabel: "Delete", danger: true }))) return;
    saveRules(rules.filter((item) => item.id !== rule.id));
  };

  const removeTemplate = async (id: string, name: string) => {
    if (!(await appConfirm(`Delete ${name}?`, { danger: true, confirmLabel: "Delete" }))) return;
    updateSmsTemplates((current) => current.filter((row) => row.id !== id));
    if (openId === id) setOpenId(null);
  };

  const copyCode = () => {
    if (!code.code) return;
    void navigator.clipboard?.writeText(code.code).then(() => {
      setCopied(true);
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <CollapsibleSection onToggle={onToggle} open={open} testId="section-templates" title="SMS Templates">
      <div className="grid w-full min-w-0 max-w-full gap-3" data-testid="sms-templates">
        <button className={`w-full ${primary}`} data-testid="template-add" onClick={add} type="button">
          Create Template
        </button>
        <AutomationHint hasDevice={code.hasDevice} startOpen={howOpen} />
        {smsTemplates.length === 0 ? <p className="text-lg font-semibold text-[var(--text-main)]">No templates yet.</p> : null}
        {smsTemplates.map((template) => {
          const editing = openId === template.id;
          const mine = rules.filter((rule) => rule.templateId === template.id);
          const drafting = draftId === template.id;
          return (
            <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] text-[var(--text-main)]" data-testid="template-card" key={template.id}>
              <button className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-4 text-left" onClick={() => setOpenId(editing ? null : template.id)} type="button">
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-lg font-bold">{template.name}</span>
                  {!editing ? <span className="block truncate text-base text-[var(--text-muted)]">{template.body}</span> : null}
                </span>
                <span className="text-[var(--text-muted)]">{editing ? "▾" : "▸"}</span>
              </button>
              <div className="grid gap-3 border-t border-[var(--line-soft)] px-4 py-4">
                {mine.map((rule) => (
                  <ShortcutAddRow
                    busy={code.busy}
                    code={code.code}
                    copied={copied}
                    key={rule.id}
                    onCopy={copyCode}
                    onNewCode={() => void code.getNewCode()}
                    onOpen={code.openShortcut}
                    ready={code.ready}
                    rule={rule}
                  />
                ))}
                {mine.length === 0 && !drafting ? (
                  <button
                    className={primary}
                    data-testid="create-shortcut-start"
                    onClick={() => {
                      setKind(/birthday/i.test(template.name) ? "birthday" : "day-before");
                      setHour(8);
                      setDraftId(template.id);
                    }}
                    type="button"
                  >
                    Create Shortcut
                  </button>
                ) : null}
                {drafting ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Send when"
                      className="h-[42px] rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-base font-semibold text-[var(--text-main)]"
                      onChange={(event) => setKind(event.target.value as TextWhenKind)}
                      value={kind}
                    >
                      {WHEN.map((choice) => (
                        <option key={choice.kind} value={choice.kind}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Time"
                      className="h-[42px] rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-base font-semibold text-[var(--text-main)]"
                      onChange={(event) => setHour(Number(event.target.value))}
                      value={hour}
                    >
                      {HOURS.map((value) => (
                        <option key={value} value={value}>
                          {hourChoice(value)}
                        </option>
                      ))}
                    </select>
                    <button className="rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-base font-semibold text-[var(--on-brand)]" data-testid="create-shortcut" onClick={() => createShortcut(template.id)} type="button">
                      Create Shortcut
                    </button>
                  </div>
                ) : null}
              </div>
              {editing ? (
                <div className="grid gap-3 border-t border-[var(--line-soft)] px-4 py-4">
                  <input
                    aria-label="Template name"
                    className={`${field} h-[42px]`}
                    defaultValue={template.name}
                    key={`${template.id}:${template.name}`}
                    onBlur={(event) => {
                      const name = event.target.value.trim();
                      if (name && name !== template.name) edit(template.id, { name });
                      else event.target.value = template.name;
                    }}
                  />
                  <DraftTextarea className={`${field} min-h-[96px] py-2`} key={template.id} onSave={(body) => edit(template.id, { body })} value={template.body} />
                  <div className="flex flex-wrap gap-2" data-testid="template-words">
                    {MESSAGE_WORDS.map((word) => (
                      <button
                        className={wordBtn}
                        key={word.token}
                        onClick={() =>
                          updateSmsTemplates((current) =>
                            current.map((row) =>
                              row.id === template.id
                                ? { ...row, body: `${row.body}${row.body && !/\s$/.test(row.body) ? " " : ""}${word.token}`, updatedAt: new Date().toISOString() }
                                : row,
                            ),
                          )
                        }
                        type="button"
                      >
                        {word.label === "Office phone" ? "Office number" : word.label}
                      </button>
                    ))}
                  </div>
                  {mine.length === 0 ? (
                    <button className="text-left text-base font-semibold text-[var(--text-main)]" data-testid="template-delete" onClick={() => void removeTemplate(template.id, template.name)} type="button">
                      Delete
                    </button>
                  ) : (
                    mine.map((rule) => (
                      <button className="text-left text-base font-semibold text-[var(--text-main)]" key={rule.id} onClick={() => void removeRule(rule)} type="button">
                        Delete shortcut
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        {code.note ? <p className="font-semibold text-[var(--text-main)]">{code.note}</p> : null}
      </div>
    </CollapsibleSection>
  );
}
