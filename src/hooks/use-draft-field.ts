"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Editor state for a text field whose saved copy lives in shared settings.
 * The field is UNCONTROLLED (defaultValue): React never writes its value
 * while he types, so the caret can't jump to the end. The text is saved on a
 * short pause and on blur. A newer saved value from elsewhere is written
 * into the field only while it is not being edited.
 */
export function useDraftField<T extends HTMLTextAreaElement | HTMLInputElement>(
  saved: string,
  save: (next: string) => void,
  delayMs = 700,
): [
  RefObject<T | null>,
  {
  draft: string;
  onInput: () => void;
  onFocus: () => void;
  onBlur: () => void;
  insertAtCaret: (text: string) => void;
  replace: (next: string) => void;
  flush: () => void;
  },
] {
  const ref = useRef<T | null>(null);
  const [draft, setDraft] = useState(saved);
  const savedRef = useRef(saved);
  const focusedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const el = ref.current;
    if (!el) return;
    const next = el.value;
    if (next === savedRef.current) return;
    savedRef.current = next;
    saveRef.current(next);
  }, []);

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, delayMs);
  }, [delayMs, flush]);

  const onInput = useCallback(() => {
    const el = ref.current;
    if (el) setDraft(el.value);
    schedule();
  }, [schedule]);

  // Outside change (other device, reset). Only while he is not editing here.
  useEffect(() => {
    if (saved === savedRef.current) return;
    const el = ref.current;
    if (focusedRef.current) return;
    if (el && el.value !== savedRef.current) return; // unsaved local typing wins
    savedRef.current = saved;
    if (el) el.value = saved;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror an outside change into the preview
    setDraft(saved);
  }, [saved]);

  useEffect(() => () => flush(), [flush]);

  const onFocus = useCallback(() => {
    focusedRef.current = true;
  }, []);

  const onBlur = useCallback(() => {
    focusedRef.current = false;
    flush();
  }, [flush]);

  const insertAtCaret = useCallback(
    (text: string) => {
      const el = ref.current;
      if (!el) return;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      el.setRangeText(text, start, end, "end");
      el.focus();
      setDraft(el.value);
      schedule();
    },
    [schedule],
  );

  const replace = useCallback((next: string) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    savedRef.current = next;
    if (ref.current) ref.current.value = next;
    setDraft(next);
  }, []);

  return [ref, { draft, onInput, onFocus, onBlur, insertAtCaret, replace, flush }];
}
