"use client";

/**
 * Medication Names box with type-ahead. The ONE control used wherever
 * medications are typed (the visit note's macro questions and the patient form).
 *
 *  - Suggests names from the bundled common-medications list, plus (in the app)
 *    names this office already entered. No outside lookups, no AI.
 *  - Free text always works. Several medications are separated with commas.
 *  - Up / Down move, Enter or click picks, Escape closes.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  MEDICATION_ASSET,
  activeToken,
  applyMedication,
  namesAlreadyEntered,
  parseMedicationAsset,
  suggestMedications,
  tidyMedicationValue,
  type MedicationSuggestion,
} from "@/lib/medication-suggest";

let bundled: string[] | null = null;
let bundledLoad: Promise<string[]> | null = null;
function loadBundledMedications(): Promise<string[]> {
  if (bundled) return Promise.resolve(bundled);
  bundledLoad ??= fetch(MEDICATION_ASSET)
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => (bundled = parseMedicationAsset(json)))
    .catch(() => {
      bundledLoad = null; // try again on the next focus
      return [] as string[];
    });
  return bundledLoad;
}

type ListPlace = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

/** Where the floating list goes: under the box, or above it when there is little room below. */
function listPlace(el: HTMLElement | null): ListPlace | null {
  const r = el?.getBoundingClientRect();
  if (!r) return null;
  const below = window.innerHeight - r.bottom;
  const above = r.top;
  const flip = below < 200 && above > below;
  return {
    left: r.left,
    width: r.width,
    maxHeight: Math.max(120, Math.min(256, (flip ? above : below) - 12)),
    ...(flip ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
  };
}

export interface MedicationInputProps {
  value: string;
  onChange: (next: string) => void;
  /** A multi-line box instead of one line. */
  multiline?: boolean;
  rows?: number;
  className?: string;
  /** Wrapper classes (e.g. flex-1 inside a row). */
  wrapperClassName?: string;
  placeholder?: string;
  ariaLabel?: string;
  /** Suggest names this office already entered. Off on the public patient form. */
  includeOffice?: boolean;
  /** "light" for the public patient form, "app" (follows the app theme) everywhere else. */
  tone?: "app" | "light";
  maxLength?: number;
}

export function MedicationInput({
  value,
  onChange,
  multiline = false,
  rows = 1,
  className = "",
  wrapperClassName = "",
  placeholder,
  ariaLabel,
  includeOffice = true,
  tone = "app",
  maxLength,
}: MedicationInputProps) {
  const listId = useId();
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [list, setList] = useState<string[]>(bundled ?? []);
  const [office, setOffice] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // Where the caret goes once the picked name is in the box (applied after the new value renders).
  const pending = useRef<{ value: string; caret: number } | null>(null);

  const warm = useCallback(() => {
    void loadBundledMedications().then((names) => setList(names));
    if (includeOffice) {
      void import("@/lib/office-medication-names").then(async (m) => {
        setOffice(m.getOfficeMedicationNames()); // this computer's notes, right away
        setOffice(await m.loadOfficeMedicationNames()); // plus older notes from the cloud (read-only)
      });
    }
  }, [includeOffice]);

  const token = useMemo(() => activeToken(value, caret), [value, caret]);
  const suggestions: MedicationSuggestion[] = useMemo(
    () => (open && !dismissed ? suggestMedications(token.text, { office, list, exclude: namesAlreadyEntered(value, token) }) : []),
    [open, dismissed, token, office, list, value],
  );
  const showing = suggestions.length > 0;

  // The list floats above everything (so a scrolling dialog never clips it) and
  // flips above the box when there is little room below.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<ListPlace | null>(null);
  useEffect(() => {
    setPlace(showing ? listPlace(wrapRef.current) : null);
  }, [showing, suggestions.length]);
  useEffect(() => {
    if (!showing) return;
    const measure = () => setPlace(listPlace(wrapRef.current));
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [showing]);

  useEffect(() => {
    setActive(0);
  }, [token.text]);

  const pick = (s: MedicationSuggestion) => {
    const next = applyMedication(value, token, s.name);
    pending.current = next;
    onChange(next.value);
    setOpen(false);
  };

  useEffect(() => {
    const p = pending.current;
    if (!p || value !== p.value) return;
    pending.current = null;
    const el = ref.current;
    if (el) {
      el.focus();
      el.setSelectionRange(p.caret, p.caret);
    }
    setCaret(p.caret);
  }, [value]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (!showing) {
      if (e.key === "ArrowDown" && token.text.trim().length >= 2) {
        setDismissed(false);
        setOpen(true);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(suggestions[Math.min(active, suggestions.length - 1)]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // close the list, not the dialog around it
      setDismissed(true);
    }
  };

  const light = tone === "light";
  const panel = light
    ? "border-slate-300 bg-white text-slate-900 shadow-lg"
    : "border-[var(--line-soft)] bg-[var(--bg-panel)] text-[var(--text-main)] shadow-lg";
  const rowOn = light ? "bg-[#eaf1fb]" : "bg-[var(--bg-soft)]";
  const tag = light ? "text-slate-500" : "text-[var(--text-muted)]";

  const sharedProps = {
    "aria-label": ariaLabel,
    "aria-autocomplete": "list" as const,
    "aria-controls": showing ? listId : undefined,
    "aria-expanded": showing,
    "aria-activedescendant": showing ? `${listId}-${active}` : undefined,
    autoComplete: "off",
    className,
    maxLength,
    onBlur: () => {
      setOpen(false);
      const tidy = tidyMedicationValue(value);
      if (tidy !== value) onChange(tidy);
    },
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(e.target.value);
      setCaret(e.target.selectionStart ?? e.target.value.length);
      setDismissed(false);
      setOpen(true);
    },
    onClick: (e: React.MouseEvent<HTMLInputElement | HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart ?? value.length),
    onFocus: warm,
    onKeyDown,
    onKeyUp: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") setCaret(e.currentTarget.selectionStart ?? value.length);
    },
    placeholder,
    role: "combobox" as const,
    spellCheck: false,
    value,
  };

  return (
    <div className={`relative ${wrapperClassName}`} data-medication-input ref={wrapRef}>
      {multiline ? (
        <textarea {...sharedProps} ref={ref as React.RefObject<HTMLTextAreaElement>} rows={rows} />
      ) : (
        <input {...sharedProps} ref={ref as React.RefObject<HTMLInputElement>} type="text" />
      )}
      {showing && place && typeof document !== "undefined" && createPortal(
        <ul
          className={`fixed z-[9999] overflow-auto rounded-xl border py-1 text-sm ${panel}`}
          id={listId}
          onMouseDown={(e) => e.preventDefault()}
          role="listbox"
          style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
        >
          {suggestions.map((s, i) => (
            <li
              aria-selected={i === active}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 ${i === active ? rowOn : ""}`}
              id={`${listId}-${i}`}
              key={s.name}
              onMouseDown={(e) => {
                e.preventDefault(); // keep focus in the box
                pick(s);
              }}
              onMouseEnter={() => setActive(i)}
              role="option"
            >
              <span>{s.name}</span>
              {s.source === "office" && <span className={`text-xs ${tag}`}>Used Here</span>}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}
