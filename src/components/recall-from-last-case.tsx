"use client";

/**
 * "Recall From Last Case" button + panel for the SOAP Objective.
 * Shows the most recent other case's latest Medical Hx, Family Hx,
 * Medications and Surgeries, each with a checkbox. Nothing is filled in
 * until OK is pressed. The old case is only read.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RecallItem, RecallSource } from "@/lib/recall-from-last-case";

export function RecallFromLastCaseButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button
      data-recall-last-case-button
      disabled={disabled}
      onClick={onClick}
      size="sm"
      title="Bring Medical Hx, Family Hx, Medications and Surgeries from this patient's last case"
      variant="secondary"
    >
      Recall From Last Case
    </Button>
  );
}

export function RecallFromLastCasePanel({
  source,
  loading,
  onCancel,
  onOk,
}: {
  source: RecallSource | null;
  loading: boolean;
  onCancel: () => void;
  onOk: (items: RecallItem[]) => void;
}) {
  // Items start checked; only an explicit untick stores false.
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const isChecked = (field: string) => checked[field] !== false;
  // Keep the latest onCancel in a ref so the Escape listener is added once.
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);
  // The panel is only mounted while it is open.
  const isOpen = true;
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancelRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const picked = source?.items.filter((item) => isChecked(item.field)) ?? [];

  return (
    <div
      aria-labelledby="recall-last-case-title"
      aria-modal="true"
      className="modal-overlay fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[rgba(15,46,70,0.5)] px-4 py-8"
      data-recall-last-case-panel
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      role="dialog"
    >
      <div className="panel-card w-full max-w-lg p-5">
        <h2 className="text-lg font-semibold text-[var(--text-main)]" id="recall-last-case-title">
          Recall From Last Case
        </h2>
        {source && (
          <p className="mt-1 text-sm text-[var(--text-muted)]" data-recall-last-case-source>
            Last Case: {source.caseLabel}
          </p>
        )}
        <div className="mt-3 space-y-2">
          {loading && <p className="text-sm text-[var(--text-muted)]">Loading…</p>}
          {!loading && source && source.items.length === 0 && (
            <p className="text-sm text-[var(--text-muted)]">No saved history found in the last case.</p>
          )}
          {!loading &&
            source?.items.map((item) => (
              <label
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3"
                data-recall-last-case-item={item.field}
                key={item.field}
              >
                <input
                  checked={isChecked(item.field)}
                  className="mt-1 h-4 w-4 accent-[var(--brand-primary)]"
                  onChange={(event) => setChecked((prev) => ({ ...prev, [item.field]: event.target.checked }))}
                  type="checkbox"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--text-main)]">{item.label}</span>
                  <span className="block whitespace-pre-line text-sm text-[var(--text-main)]">{item.value}</span>
                </span>
              </label>
            ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onCancel} variant="secondary">
            Cancel
          </Button>
          <Button disabled={loading || picked.length === 0} onClick={() => onOk(picked)} variant="primary">
            OK
          </Button>
        </div>
      </div>
    </div>
  );
}
