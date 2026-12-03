/**
 * Case status reorder and display-label rename.
 * The stored case status key never changes; cases are not rewritten.
 * Run: npx tsx scripts/tests/case-status-reorder.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  caseStatusLabel,
  caseStatusLabelMap,
  getDefaultCaseStatuses,
  normalizeCaseStatusSettings,
  normalizeCaseStatuses,
  renameCaseStatusLabel,
  reorderCaseStatuses,
  statusDisplayLabel,
  type CaseStatusConfig,
} from "../../src/lib/case-statuses";

function sample(): CaseStatusConfig[] {
  return [
    { name: "Active", label: "Active", showOnDashboard: true, color: "#1f9d60", isCaseClosed: false, autoFolder: false },
    { name: "Discharged", label: "Discharged", showOnDashboard: true, color: "#5f75ff", isCaseClosed: false, autoFolder: false },
    { name: "Submitted", label: "Submitted", showOnDashboard: true, color: "#f4e526", isCaseClosed: false, autoFolder: false },
    { name: "Paid", label: "Paid", showOnDashboard: true, color: "#80e74b", isCaseClosed: true, autoFolder: true },
  ];
}

// Reorder
assert.deepEqual(
  reorderCaseStatuses(["Active", "Discharged", "Submitted"], 2, 0),
  ["Submitted", "Active", "Discharged"],
  "drag last item to the top",
);
assert.deepEqual(
  reorderCaseStatuses(["Active", "Discharged", "Submitted"], 0, 1),
  ["Discharged", "Active", "Submitted"],
  "move first item down one",
);
const same = sample();
assert.equal(reorderCaseStatuses(same, 0, 0), same, "no-op returns the same array");
assert.equal(reorderCaseStatuses(same, -1, 0), same, "out of range returns the same array");
assert.deepEqual(
  normalizeCaseStatuses([
    { name: "Paid", showOnDashboard: true },
    { name: "Active", showOnDashboard: true },
  ]).map((status) => status.name),
  ["Paid", "Active"],
  "saved order is kept when settings are loaded",
);

// Rename is a display label; the stable key stays the original name
const renamed = renameCaseStatusLabel(sample(), "Active", "Open");
assert.ok(renamed, "rename Active to Open");
assert.equal(renamed![0].name, "Active", "stored key stays Active");
assert.equal(renamed![0].label, "Open", "display label is Open");
assert.equal(caseStatusLabel(renamed!, "Active"), "Open");
assert.equal(caseStatusLabel(renamed!, "active"), "Open", "lookup is case-insensitive");
assert.equal(caseStatusLabel(renamed!, "Paid"), "Paid");
assert.equal(caseStatusLabel(renamed!, "Subpoena Rec."), "Subpoena Rec.", "unknown stored values pass through");
assert.equal(statusDisplayLabel(renamed![0]), "Open");
assert.deepEqual(caseStatusLabelMap(renamed!), {
  Active: "Open",
  Discharged: "Discharged",
  Submitted: "Submitted",
  Paid: "Paid",
});

assert.equal(renameCaseStatusLabel(sample(), "Active", "   "), null, "empty label is rejected");
assert.equal(renameCaseStatusLabel(sample(), "Active", "Paid"), null, "duplicate display name is rejected");
assert.equal(renameCaseStatusLabel(sample(), "Active", "paid"), null, "duplicate check is case-insensitive");
const unchanged = sample();
assert.equal(renameCaseStatusLabel(unchanged, "Active", "Active"), unchanged, "same label is a no-op");
assert.equal(renameCaseStatusLabel(sample(), "Missing", "Open"), null, "unknown key is rejected");

// Old saved settings (name only, no label) still load, and a labels map applies
const fromLegacy = normalizeCaseStatuses([{ name: "Active", showOnDashboard: true, color: "#1f9d60" }]);
assert.equal(fromLegacy[0].name, "Active");
assert.equal(fromLegacy[0].label, "Active");
const fromMap = normalizeCaseStatusSettings({
  statuses: [{ name: "Active", showOnDashboard: true }],
  labels: { Active: "Open" },
});
assert.equal(fromMap.statuses[0].name, "Active");
assert.equal(fromMap.statuses[0].label, "Open");
assert.equal(caseStatusLabel(fromMap.statuses, "Active"), "Open");

const defaults = getDefaultCaseStatuses();
assert.ok(defaults.length >= 6, "defaults still include the built-in statuses");
assert.equal(defaults[0].label, defaults[0].name);

// Settings UI: drag handle, arrows, editable name; never rewrite cases
const settingsSrc = readFileSync(
  new URL("../../src/app/(portal)/settings/page.tsx", import.meta.url),
  "utf8",
);
const hookSrc = readFileSync(
  new URL("../../src/hooks/use-case-statuses.ts", import.meta.url),
  "utf8",
);
assert.ok(settingsSrc.includes('aria-label="Drag to reorder"'), "drag handle is present");
assert.match(settingsSrc, /aria-label="Drag to reorder"[\s\S]{0,400}\bdraggable\b/, "grip is the drag source");
assert.ok(settingsSrc.includes("Move ") && settingsSrc.includes(" up") && settingsSrc.includes(" down"), "up/down arrows for touch");
assert.ok(settingsSrc.includes("function StatusNameInput"), "status name is editable");
assert.ok(settingsSrc.includes("renameStatus("), "settings commits a rename through the hook");
assert.ok(hookSrc.includes("renameCaseStatusLabel"), "rename goes through the label helper");
assert.ok(hookSrc.includes("saveCaseStatusSettings"), "order and labels still use the cloud-backed status store");
assert.equal(hookSrc.includes("updatePatient"), false, "rename does not write patient records");
assert.equal(hookSrc.includes("case_status"), false, "rename does not touch case_status rows");
assert.equal(settingsSrc.includes("Drag the statuses"), false, "no drag explainer");

const patientsSrc = readFileSync(
  new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url),
  "utf8",
);
assert.ok(patientsSrc.includes("statusLabel(statusOption)"), "the list filter shows the display label");
assert.ok(patientsSrc.includes('value={statusOption}'), "the list filter still uses the stored key");
assert.ok(patientsSrc.includes("statusLabel(patient.caseStatus)"), "the list shows the display label");
assert.ok(patientsSrc.includes("patient.caseStatus === status") || patientsSrc.includes('patient.caseStatus === status'), "filters still match the stored key");

const caseFileSrc = readFileSync(
  new URL("../../src/components/patient-case-file.tsx", import.meta.url),
  "utf8",
);
assert.ok(caseFileSrc.includes("statusLabel(statusConfigEntry.name)"), "the case status picker shows the display label");
assert.ok(caseFileSrc.includes("value={statusConfigEntry.name}"), "the case status picker still uses the stored key");

console.log("case-status-reorder.test.ts: ok");
