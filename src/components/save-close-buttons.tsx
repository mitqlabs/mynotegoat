"use client";

/**
 * Case page and Patient Page used to share one red Save & Close control.
 * Save now stays on the page; Close leaves after pending edits are flushed.
 */

type SaveCloseButtonsProps = {
  saving?: boolean;
  saved?: boolean;
  disabled?: boolean;
  onSave: () => void;
  onClose: () => void;
  saveTestId?: string;
  closeTestId?: string;
};

function FloppyIcon() {
  return (
    <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24">
      <path
        d="M5 4.5A1.5 1.5 0 0 1 6.5 3H16l3.5 3.5V19.5A1.5 1.5 0 0 1 18 21H6.5A1.5 1.5 0 0 1 5 19.5v-15Z"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
      <path d="M8 3.2v5.3h7.2V3.2" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.8" />
      <path d="M8 20.8v-6.2h8v6.2" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" className="h-5 w-5" fill="none" viewBox="0 0 24 24">
      <path d="M5 12.5 10 17.5 19 7.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" />
    </svg>
  );
}

export function SaveCloseButtons({
  saving = false,
  saved = false,
  disabled = false,
  onSave,
  onClose,
  saveTestId = "patient-save",
  closeTestId = "patient-close",
}: SaveCloseButtonsProps) {
  const busy = saving || disabled;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        aria-label="Save"
        className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] text-[var(--text-main)] transition hover:bg-[var(--bg-soft)] disabled:opacity-50 ${
          saved ? "border-[var(--status-active)] text-[var(--status-active)]" : ""
        }`}
        data-saved={saved && !saving ? "true" : "false"}
        data-testid={saveTestId}
        disabled={busy}
        onClick={onSave}
        title="Save"
        type="button"
      >
        {saved && !saving ? <CheckIcon /> : <FloppyIcon />}
      </button>
      <button
        className="rounded-xl bg-[#de3a31] px-6 py-2 font-semibold text-white disabled:opacity-50"
        data-testid={closeTestId}
        disabled={busy}
        onClick={onClose}
        title="Close"
        type="button"
      >
        {saving ? "Saving…" : "Close"}
      </button>
      <span aria-live="polite" className="sr-only">
        {saved && !saving ? "Saved" : ""}
      </span>
    </div>
  );
}
