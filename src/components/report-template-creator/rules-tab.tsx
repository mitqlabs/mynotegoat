"use client";

import {
  conditionPresets,
  examToken,
  fieldGroups,
  specialistNumbers,
  specialistParts,
  tokenLabel,
  type ExamPick,
} from "@/lib/report-template-catalog";
import type { NarrativeReportPrompt } from "@/lib/report-templates";
import { ExamSectionPicker } from "./exam-section-picker";
import { fieldClass, headingClass, Pill } from "./ui";

export const EXAM_CONDITION = "__EXAM__";

export interface RuleDraft {
  /** A token, or EXAM_CONDITION to use `exam`. */
  condition: string;
  exam: ExamPick;
  show: string;
  otherwise: string;
}

export function ruleToken(draft: RuleDraft) {
  return draft.condition === EXAM_CONDITION ? examToken(draft.exam) : draft.condition;
}

export function RulesTab({
  draft,
  onChange,
  onPreset,
  onShowFocus,
  onInsert,
  onInsertOtherwise,
  prompts,
  typeNames,
  usedRules,
}: {
  draft: RuleDraft;
  onChange: (next: RuleDraft) => void;
  onPreset: (token: string) => void;
  onShowFocus: () => void;
  onInsert: () => void;
  onInsertOtherwise: () => void;
  prompts: NarrativeReportPrompt[];
  typeNames: string[];
  usedRules: string[];
}) {
  const promptTokens = new Set(prompts.map((prompt) => prompt.token));
  const presets = conditionPresets.map((preset) => ({
    ...preset,
    disabled: Boolean(preset.needsPrompt) && !promptTokens.has(preset.token),
  }));
  const presetTokens = new Set(presets.map((preset) => preset.token));
  return (
    <div className="space-y-4">
      <section>
        <h5 className={`mb-1.5 ${headingClass}`}>Quick Presets</h5>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => (
            <Pill
              disabled={preset.disabled}
              key={preset.token}
              onClick={() => onPreset(preset.token)}
              testId={`preset-${preset.token}`}
              title={preset.disabled ? "Add A Future Care Amount Question First" : preset.label}
              used={draft.condition === preset.token}
            >
              {preset.short}
            </Pill>
          ))}
        </div>
      </section>

      <section className="space-y-3 rounded-xl border border-[var(--brand-primary)] p-3" data-testid="rule-builder">
        <label className="block">
          <span className={`mb-1 block ${headingClass}`}>If</span>
          <select
            className={fieldClass}
            data-testid="rule-condition"
            onChange={(event) => onChange({ ...draft, condition: event.target.value })}
            value={draft.condition}
          >
            {presets.map((preset) => (
              <option disabled={preset.disabled} key={preset.token} value={preset.token}>
                {preset.label}
              </option>
            ))}
            <option value={EXAM_CONDITION}>Exam Section Exists…</option>
            {prompts.length ? (
              <optgroup label="Question Was Answered">
                {prompts
                  .filter((prompt) => !presetTokens.has(prompt.token))
                  .map((prompt) => (
                    <option key={prompt.id} value={prompt.token}>
                      {prompt.label}
                    </option>
                  ))}
              </optgroup>
            ) : null}
            {fieldGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.tokens
                  .filter((token) => !presetTokens.has(token))
                  .map((token) => (
                    <option key={token} value={token}>
                      Has {tokenLabel(token)}
                    </option>
                  ))}
              </optgroup>
            ))}
            <optgroup label="Numbered Specialists">
              {specialistNumbers.flatMap((n) =>
                specialistParts.map((part) => (
                  <option key={`${n}-${part.value}`} value={`SPECIALIST_${n}_${part.value}`}>
                    Has Specialist #{n} {part.label}
                  </option>
                )),
              )}
            </optgroup>
            {/* A token picked from search that has no entry above. */}
            {draft.condition !== EXAM_CONDITION &&
            !presetTokens.has(draft.condition) &&
            !promptTokens.has(draft.condition) &&
            !fieldGroups.some((group) => group.tokens.includes(draft.condition)) &&
            !/^SPECIALIST_\d+_/.test(draft.condition) ? (
              <option value={draft.condition}>Has {tokenLabel(draft.condition, typeNames)}</option>
            ) : null}
          </select>
        </label>
        {draft.condition === EXAM_CONDITION ? (
          <ExamSectionPicker onChange={(exam) => onChange({ ...draft, exam })} typeNames={typeNames} value={draft.exam} />
        ) : null}
        <label className="block">
          <span className={`mb-1 block ${headingClass}`}>Show This</span>
          <textarea
            className={`${fieldClass} min-h-[84px] resize-y`}
            data-testid="rule-show"
            onChange={(event) => onChange({ ...draft, show: event.target.value })}
            onFocus={onShowFocus}
            value={draft.show}
          />
        </label>
        <label className="block">
          <span className={`mb-1 block ${headingClass}`}>Otherwise (Optional)</span>
          <textarea
            className={`${fieldClass} min-h-[64px] resize-y`}
            data-testid="rule-otherwise"
            onChange={(event) => onChange({ ...draft, otherwise: event.target.value })}
            placeholder="Leave Blank to Hide"
            value={draft.otherwise}
          />
        </label>
        <button
          className="btn btn-primary w-full"
          data-testid="rule-insert"
          disabled={!draft.show.trim() && !draft.otherwise.trim()}
          onClick={onInsert}
          type="button"
        >
          Insert Rule
        </button>
        <button
          className="btn btn-secondary btn-sm w-full"
          data-testid="insert-else"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onInsertOtherwise}
          title="Adds The Otherwise Break Inside A Rule, At The Cursor"
          type="button"
        >
          Add Otherwise At Cursor
        </button>
      </section>

      {usedRules.length ? (
        <section>
          <h5 className={`mb-1.5 ${headingClass}`}>Rules In This Template</h5>
          <ul className="space-y-1">
            {usedRules.map((token) => (
              <li className="rounded-lg border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-1.5 text-sm font-semibold" key={token}>
                If {tokenLabel(token, typeNames, prompts)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
