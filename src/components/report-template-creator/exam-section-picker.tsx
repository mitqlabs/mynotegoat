"use client";

import {
  examNumberChoices,
  examOptions,
  examSectionChoices,
  normalizeExamPick,
  type ExamPick,
} from "@/lib/report-template-catalog";
import { fieldClass, headingClass } from "./ui";

/** Exam + number + section. Used to insert a section and to build a rule about one. */
export function ExamSectionPicker({
  typeNames,
  value,
  onChange,
}: {
  typeNames: string[];
  value: ExamPick;
  onChange: (next: ExamPick) => void;
}) {
  const { types, overall } = examOptions(typeNames);
  const numbers = examNumberChoices(value.exam);
  const set = (patch: Partial<ExamPick>) => onChange(normalizeExamPick({ ...value, ...patch }));
  return (
    <div className="space-y-3">
      <div>
        <p className={`mb-1 ${headingClass}`}>1 · Exam</p>
        <div className="flex gap-2">
          <select aria-label="Exam" className={fieldClass} onChange={(event) => set({ exam: event.target.value })} value={value.exam}>
            {types.length ? (
              <optgroup label="Appointment Types">
                {types.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Across Visits">
              {overall.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          </select>
          {numbers.length ? (
            <select
              aria-label="Visit Number"
              className={`${fieldClass} !w-24`}
              onChange={(event) => set({ number: event.target.value })}
              value={value.number}
            >
              {numbers.map((n) => (
                <option key={n} value={String(n)}>
                  #{n}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>
      <div>
        <p className={`mb-1 ${headingClass}`}>2 · Section</p>
        <div className="grid grid-cols-2 gap-1.5">
          {examSectionChoices(value.exam).map((section) => (
            <button
              aria-pressed={value.section === section.value}
              className={`rounded-lg border px-2 py-2 text-sm font-bold transition ${
                value.section === section.value
                  ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-[var(--on-brand)]"
                  : "border-[var(--line-soft)] bg-[var(--bg-soft)] text-[var(--text-main)] hover:border-[var(--brand-primary)]"
              }`}
              key={section.value}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => set({ section: section.value })}
              type="button"
            >
              {section.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
