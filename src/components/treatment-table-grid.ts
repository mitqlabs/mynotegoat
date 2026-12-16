// Shared column grids for treatment price tables, so the Treatment
// Macros table and the Price Schedules table line up the same way.
// Treatment Macros: Treatment Name | CPT Code | Mod | Price ($) | Units | Status | Action
// Price Schedules:  Treatment Name | CPT Code | Mod | Price ($) | Units | Before ($) | Change
export const treatmentTableGrid =
  "grid min-w-[570px] grid-cols-[minmax(8.5rem,1fr)_5rem_3.25rem_4.75rem_3.25rem_5rem_5.75rem] gap-x-2";
// Treatment Macros (no prices): Treatment Name | CPT Code | Mod | Units | Status | Action
export const treatmentMacroTableGrid =
  "grid min-w-[495px] grid-cols-[minmax(8.5rem,1fr)_5rem_3.25rem_3.25rem_5rem_5.75rem] gap-x-2";
export const treatmentTableRow = "col-span-full grid grid-cols-subgrid";
export const treatmentColLabel = "text-xs font-semibold text-[var(--text-muted)]";
export const treatmentField = "w-full min-w-0 rounded-lg border border-[var(--line-soft)] bg-white";
