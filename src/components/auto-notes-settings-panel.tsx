"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TokenChips } from "@/components/token-chips";
import { ToggleSwitch } from "@/components/toggle-switch";
import { appConfirm } from "@/components/app-dialog";
import { useAutoNoteSettings } from "@/hooks/use-auto-notes";
import { useDraftField } from "@/hooks/use-draft-field";
import { findBrokenTokens, renderTokenTemplate } from "@/lib/attorney-update";
import {
  autoNoteEvents,
  autoNoteFieldLabels,
  autoNoteFields,
  autoNoteValues,
  type AutoNoteEventId,
  type AutoNoteRow,
  type AutoNoteSettings,
} from "@/lib/auto-notes";
import { loadOfficeSettings } from "@/lib/office-settings";

const fieldClass =
  "w-full rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 py-2 text-sm text-[var(--text-main)]";

type EventDef = (typeof autoNoteEvents)[number];

/** What the note would say for a fictional case (an X-Ray at Valley Imaging, 12/01). */
function exampleNote(def: EventDef, text: string): string {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const details = def.id.startsWith("pm") ? "Dr. Example (Pain Management)" : def.id.startsWith("xray") || def.id.startsWith("mri") ? "Valley Imaging" : "";
  return renderTokenTemplate(
    text,
    autoNoteValues({
      event: def.id,
      patient: { id: "example", fullName: "Doe, John", dob: "05/12/1990", dateOfLoss: "09/01/2026", attorney: "Example Law Group" },
      date: def.id === "attorneyUpdateSent" ? today : `${today.slice(0, 8)}01`,
      details,
      officeName: loadOfficeSettings().officeName || "Your Office",
      today,
    }),
  );
}

function AutoNoteEventRow({
  def,
  row,
  active,
  onActivate,
  onChange,
}: {
  def: EventDef;
  row: AutoNoteRow;
  active: boolean;
  onActivate: () => void;
  onChange: (next: AutoNoteRow) => void;
}) {
  const rowRef = useRef(row);
  useEffect(() => {
    rowRef.current = row;
  }, [row]);
  const saveText = useCallback((text: string) => onChange({ ...rowRef.current, text }), [onChange]);
  const [textRef, text] = useDraftField<HTMLInputElement>(row.text, saveText);
  const broken = useMemo(() => findBrokenTokens(text.draft, autoNoteFields), [text.draft]);

  return (
    <div className="grid gap-2 border-t border-[var(--line-soft)] px-3 py-2.5 first:border-t-0" data-event={def.id} data-testid="auto-note-row">
      <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
        <span className="w-40 shrink-0 text-sm font-semibold text-[var(--text-main)]">{def.label}</span>
        <input
          aria-label={`${def.label} Note`}
          className={`${fieldClass} min-w-0 flex-1`}
          data-testid="auto-note-text"
          defaultValue={row.text}
          onBlur={text.onBlur}
          onFocus={() => {
            text.onFocus();
            onActivate();
          }}
          onInput={text.onInput}
          ref={textRef}
        />
        <div className="flex w-[72px] shrink-0 items-center gap-2">
          <ToggleSwitch
            ariaLabel={`${def.label} Auto-Note ${row.on ? "On" : "Off"}`}
            checked={row.on}
            onChange={(on) => onChange({ ...rowRef.current, text: textRef.current?.value ?? rowRef.current.text, on })}
            title={row.on ? "On" : "Off"}
          />
          <span className={`text-xs font-semibold ${row.on ? "text-emerald-500" : "text-[var(--text-muted)]"}`}>{row.on ? "On" : "Off"}</span>
        </div>
      </div>
      {active && (
        <div className="grid gap-2 sm:pl-[172px]" data-testid="auto-note-active">
          <TokenChips fields={autoNoteFields} labels={autoNoteFieldLabels} onInsert={(f) => text.insertAtCaret(`{{${f}}}`)} target="the note" />
          {broken.length > 0 && <span className="text-xs text-[var(--text-muted)]">Check these fields: {broken.join(", ")}.</span>}
          <p className="text-xs text-[var(--text-muted)]">
            <span className="font-semibold">Example:</span> {exampleNote(def, text.draft) || "—"}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Settings → Templates → Auto-Notes: one row per case event, each with its
 * note text (chips) and an On / Off switch. All start Off. A note is written
 * to the case's Notes only when someone does that thing on a case, dated with
 * the event's own date.
 */
export function AutoNotesSettingsPanel() {
  const { settings, update } = useAutoNoteSettings();
  const [activeId, setActiveId] = useState<AutoNoteEventId | null>(null);
  const settingsRef = useRef<AutoNoteSettings>(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const changeRow = useCallback(
    (id: AutoNoteEventId, next: AutoNoteRow) => update({ events: { ...settingsRef.current.events, [id]: next } }),
    [update],
  );
  const handlers = useMemo(() => {
    const out = {} as Record<AutoNoteEventId, (next: AutoNoteRow) => void>;
    for (const e of autoNoteEvents) out[e.id] = (next) => changeRow(e.id, next);
    return out;
  }, [changeRow]);

  return (
    <div className="grid gap-3" data-testid="auto-notes-settings">
      <div className="overflow-hidden rounded-xl border border-[var(--line-soft)]">
        {autoNoteEvents.map((def) => (
          <AutoNoteEventRow
            active={activeId === def.id}
            def={def}
            key={def.id}
            onActivate={() => setActiveId(def.id)}
            onChange={handlers[def.id]}
            row={settings.events[def.id]}
          />
        ))}
      </div>
      <div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={async () => {
            if (await appConfirm("Put every Auto-Note's text back to the default? On / Off stays as it is.")) {
              const events = { ...settingsRef.current.events };
              for (const e of autoNoteEvents) events[e.id] = { ...events[e.id], text: e.text };
              update({ events });
            }
          }}
          type="button"
        >
          Reset Text to Default
        </button>
      </div>
    </div>
  );
}
