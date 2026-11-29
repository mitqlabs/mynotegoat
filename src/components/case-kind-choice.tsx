"use client";

/** PI or Cash. An empty value means the person has not chosen yet. */
export function CaseKindChoice({
  value,
  onChange,
  testId = "case-kind-choice",
}: {
  value: "" | "pi" | "cash";
  onChange: (next: "pi" | "cash") => void;
  testId?: string;
}) {
  const button = (kind: "pi" | "cash", label: string) => {
    const selected = value === kind;
    const tone =
      kind === "cash"
        ? selected
          ? "bg-[#157bbf] text-white"
          : "bg-[var(--bg-soft)] text-[var(--text-main)]"
        : selected
          ? "bg-[#1f9d60] text-white"
          : "bg-[var(--bg-soft)] text-[var(--text-main)]";
    return (
      <button
        className={`rounded-full px-4 py-1.5 text-sm font-semibold ${tone}`}
        data-testid={`${testId}-${kind}`}
        onClick={() => onChange(kind)}
        type="button"
      >
        {label}
      </button>
    );
  };
  return (
    <div className="flex flex-wrap gap-2" data-testid={testId}>
      {button("pi", "PI case")}
      {button("cash", "Cash case")}
    </div>
  );
}
