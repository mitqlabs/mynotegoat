"use client";

import { useState } from "react";
import { appConfirm } from "@/components/app-dialog";
import { correctNarrativeAmountTypos, promptInputKind } from "@/lib/narrative-inputs";
import {
  addPromptToTemplate,
  movePromptInTemplate,
  removePromptFromTemplate,
  updatePromptInTemplate,
  type PromptPatch,
} from "@/lib/report-template-edit";
import type { NarrativePromptInput, NarrativeReportTemplate } from "@/lib/report-templates";
import { fieldClass, headingClass, Pill } from "./ui";

const answerTypes = [
  { value: "choices", label: "Choices" },
  { value: "yesno", label: "Yes / No" },
  { value: "text", label: "Text" },
];

function AnswerTypeSelect({ value, onChange }: { value: string; onChange: (next: NarrativePromptInput) => void }) {
  return (
    <select aria-label="Answer Type" className={fieldClass} onChange={(event) => onChange(event.target.value as NarrativePromptInput)} value={value}>
      {answerTypes.map((type) => (
        <option key={type.value} value={type.value}>
          {type.label}
        </option>
      ))}
    </select>
  );
}

function ChoiceAdder({ onAdd }: { onAdd: (choice: string) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = draft.trim();
    if (!next) return;
    onAdd(next);
    setDraft("");
  };
  return (
    <div className="flex items-center gap-1">
      <input
        aria-label="New Choice"
        className={fieldClass}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
        placeholder="New Choice"
        value={draft}
      />
      <button className="btn btn-secondary btn-sm shrink-0" onClick={add} type="button">
        Add Choice
      </button>
    </div>
  );
}

export function QuestionsTab({
  template,
  used,
  onChange,
  onInsert,
}: {
  template: NarrativeReportTemplate;
  used: Set<string>;
  onChange: (next: NarrativeReportTemplate) => void;
  onInsert: (token: string) => void;
}) {
  const [label, setLabel] = useState("");
  const [input, setInput] = useState<NarrativePromptInput>("choices");
  const [options, setOptions] = useState<string[]>([]);
  const [required, setRequired] = useState(false);

  const addQuestion = () => {
    if (!label.trim()) return;
    onChange(addPromptToTemplate(template, label, input === "text" ? [] : options, required, input));
    setLabel("");
    setInput("choices");
    setOptions([]);
    setRequired(false);
  };
  const patch = (id: string, next: PromptPatch) => onChange(updatePromptInTemplate(template, id, next));

  return (
    <div className="space-y-3" data-testid="narrative-question-prompts" id="narrative-question-prompts">
      <section className="space-y-2 rounded-xl border border-[var(--brand-primary)] p-3">
        <h5 className={headingClass}>New Question</h5>
        <input aria-label="New Question" className={fieldClass} onChange={(event) => setLabel(event.target.value)} placeholder="Question" value={label} />
        <AnswerTypeSelect onChange={setInput} value={input} />
        {input !== "text" ? (
          <>
            {options.length ? (
              <div className="flex flex-wrap gap-1">
                {options.map((option, index) => (
                  <Pill key={`${option}-${index}`} onClick={() => setOptions((current) => current.filter((_, i) => i !== index))} title="Remove Choice">
                    {option} ×
                  </Pill>
                ))}
              </div>
            ) : null}
            <ChoiceAdder onAdd={(choice) => setOptions((current) => [...current, choice])} />
          </>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-sm font-semibold">
            <input checked={required} onChange={(event) => setRequired(event.target.checked)} type="checkbox" />
            Required
          </label>
          <button className="btn btn-primary btn-sm" disabled={!label.trim()} onClick={addQuestion} type="button">
            Add Question
          </button>
        </div>
      </section>

      {template.prompts.map((prompt, index) => {
        const kind = promptInputKind(prompt);
        const others = template.prompts.filter((entry) => entry.id !== prompt.id);
        const parent = others.find((entry) => entry.id === prompt.showWhen?.promptId) ?? null;
        const shown = new Set((prompt.showWhen?.answers ?? []).map((answer) => correctNarrativeAmountTypos(answer)));
        return (
          <section className="space-y-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3" key={prompt.id}>
            <input aria-label="Question" className={`${fieldClass} font-semibold`} onChange={(event) => patch(prompt.id, { label: event.target.value })} value={prompt.label} />
            <div className="flex items-center gap-2">
              <AnswerTypeSelect
                onChange={(next) =>
                  patch(prompt.id, { input: next, ...(next === "yesno" && prompt.options.length === 0 ? { options: ["Yes", "No"] } : {}) })
                }
                value={kind}
              />
              <label className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold">
                <input checked={prompt.required} onChange={(event) => patch(prompt.id, { required: event.target.checked })} type="checkbox" />
                Required
              </label>
            </div>
            {kind !== "text" ? (
              <div className="space-y-1">
                {prompt.options.map((option, optionIndex) => (
                  <div className="flex items-center gap-1" key={`${prompt.id}-${optionIndex}`}>
                    <input
                      aria-label={`Choice ${optionIndex + 1}`}
                      className={fieldClass}
                      onChange={(event) =>
                        patch(prompt.id, { options: prompt.options.map((entry, i) => (i === optionIndex ? event.target.value : entry)) })
                      }
                      value={correctNarrativeAmountTypos(option)}
                    />
                    <button
                      aria-label={`Remove Choice ${optionIndex + 1}`}
                      className="btn btn-secondary btn-sm shrink-0"
                      onClick={() => patch(prompt.id, { options: prompt.options.filter((_, i) => i !== optionIndex) })}
                      title="Remove Choice"
                      type="button"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <ChoiceAdder onAdd={(choice) => patch(prompt.id, { options: [...prompt.options, choice] })} />
              </div>
            ) : null}
            {others.length ? (
              <div className="space-y-1">
                <label className="block">
                  <span className={`mb-1 block ${headingClass}`}>Show Only If</span>
                  <select
                    className={fieldClass}
                    onChange={(event) => {
                      const next = others.find((entry) => entry.id === event.target.value);
                      patch(prompt.id, {
                        showWhen: next ? { promptId: next.id, answers: next.options.length ? [next.options[0]] : ["Yes"] } : null,
                      });
                    }}
                    value={parent?.id ?? ""}
                  >
                    <option value="">Always Show</option>
                    {others.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                </label>
                {parent ? (
                  <div className="flex flex-wrap gap-1">
                    {parent.options.map((option) => {
                      const answer = correctNarrativeAmountTypos(option);
                      return (
                        <Pill
                          key={option}
                          onClick={() => {
                            const next = new Set(shown);
                            if (next.has(answer)) next.delete(answer);
                            else next.add(answer);
                            const answers = parent.options.map(correctNarrativeAmountTypos).filter((entry) => next.has(entry));
                            patch(prompt.id, { showWhen: answers.length ? { promptId: parent.id, answers } : null });
                          }}
                          used={shown.has(answer)}
                        >
                          {shown.has(answer) ? "✓ " : ""}
                          {answer}
                        </Pill>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1">
              <button className="btn btn-primary btn-sm" onMouseDown={(event) => event.preventDefault()} onClick={() => onInsert(prompt.token)} type="button">
                {used.has(prompt.token) ? "✓ Insert Answer" : "Insert Answer"}
              </button>
              <span className="flex-1" />
              <button className="btn btn-secondary btn-sm" disabled={index === 0} onClick={() => onChange(movePromptInTemplate(template, prompt.id, -1))} type="button">
                Up
              </button>
              <button
                className="btn btn-secondary btn-sm"
                disabled={index === template.prompts.length - 1}
                onClick={() => onChange(movePromptInTemplate(template, prompt.id, 1))}
                type="button"
              >
                Down
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  if (await appConfirm(`Remove question "${prompt.label}"?`)) onChange(removePromptFromTemplate(template, prompt.id));
                }}
                type="button"
              >
                Remove
              </button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
