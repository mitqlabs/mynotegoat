"use client";

export type CasePickerCase = {
  id: string;
  label: string;
  kind?: "pi" | "cash";
  /** Date of injury, shown in the picker. */
  date?: string;
  /** Attorney / firm, shown in the picker. */
  firm?: string;
};

export function CaseTypeBadge({ kind }: { kind: "pi" | "cash" }) {
  const cash = kind === "cash";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide text-white ${cash ? "bg-[#157bbf]" : "bg-[#1f9d60]"}`}
    >
      {cash ? "CASH" : "PI"}
    </span>
  );
}

/** Small dark list of this patient's cases. Cancel does nothing. Used for Upload (pick a case) and Copy To. */
export function PatientCasePicker({
  cases,
  labels,
  value,
  onPick,
  onConfirm,
  onCancel,
  title = "Upload to which case?",
  confirmLabel = "Upload",
  busy = false,
  error = "",
  testIdPrefix = "patient-upload-case",
}: {
  cases: CasePickerCase[];
  labels: Record<string, string>;
  value: string;
  onPick: (id: string) => void;
  onConfirm: (id: string) => void;
  onCancel: () => void;
  title?: string;
  confirmLabel?: string;
  busy?: boolean;
  error?: string;
  testIdPrefix?: string;
}) {
  return (
    <div
      className="modal-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/50 px-4 py-8"
      data-testid={`${testIdPrefix}-picker`}
    >
      <div
        aria-labelledby={`${testIdPrefix}-title`}
        aria-modal="true"
        className="panel-card w-full max-w-md p-4"
        role="dialog"
      >
        <h3 className="font-semibold text-[var(--text-main)]" id={`${testIdPrefix}-title`}>
          {title}
        </h3>
        <ul className="mt-3 grid gap-2">
          {cases.map((row) => {
            const selected = value === row.id;
            const date = (row.date ?? "").trim();
            const firm = (row.firm ?? "").trim();
            const label = labels[row.id] || row.label;
            return (
              <li key={row.id}>
                <button
                  className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm text-[var(--text-main)] ${
                    selected
                      ? "border-[var(--brand-primary)] bg-[var(--bg-soft)]"
                      : "border-[var(--line-soft)] bg-[var(--bg-panel)]"
                  }`}
                  data-testid={`${testIdPrefix}-${row.id}`}
                  onClick={() => onPick(row.id)}
                  type="button"
                >
                  <CaseTypeBadge kind={row.kind === "cash" ? "cash" : "pi"} />
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">{label}</span>
                    {date && date !== "—" && <span className="ml-2 text-[var(--text-muted)]">{date}</span>}
                    {firm && firm !== "—" && <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">{firm}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {error && <p className="mt-2 text-xs font-semibold text-[#b43b34]">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-secondary btn-sm" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="btn btn-primary btn-sm" disabled={!value || busy} onClick={() => onConfirm(value)} type="button">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
