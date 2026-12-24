"use client";

import { useState } from "react";
import { fieldGroups, specialistNumbers, specialistParts, tokenLabel } from "@/lib/report-template-catalog";
import { fieldClass, headingClass, Pill } from "./ui";

export function FieldsTab({ used, onInsert }: { used: Set<string>; onInsert: (token: string) => void }) {
  const [specialist, setSpecialist] = useState(1);
  return (
    <div className="space-y-4">
      {fieldGroups.map((group) => (
        <section key={group.label}>
          <h5 className={`mb-1.5 ${headingClass}`}>{group.label}</h5>
          <div className="flex flex-wrap gap-1.5">
            {group.tokens.map((token) => (
              <Pill key={token} onClick={() => onInsert(token)} used={used.has(token)}>
                {tokenLabel(token)}
              </Pill>
            ))}
          </div>
          {group.label === "Referrals & Care" ? (
            <div className="mt-2 rounded-xl border border-[var(--line-soft)] p-2">
              <select
                aria-label="Specialist Number"
                className={`mb-2 ${fieldClass}`}
                onChange={(event) => setSpecialist(Number(event.target.value))}
                value={specialist}
              >
                {specialistNumbers.map((n) => (
                  <option key={n} value={n}>
                    Specialist #{n}
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1.5">
                {specialistParts.map((part) => {
                  const token = `SPECIALIST_${specialist}_${part.value}`;
                  return (
                    <Pill key={token} onClick={() => onInsert(token)} used={used.has(token)}>
                      {part.label}
                    </Pill>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );
}
