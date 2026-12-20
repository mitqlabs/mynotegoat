/**
 * Diagnosis Code folders and Diagnosis Bundles list codes S first, then M,
 * then every other code (natural order inside each group).
 * The patient-level list and the G.O.A.T.+ V/G positions are untouched.
 *
 * Mock data only.  Run:  npx tsx scripts/tests/diagnosis-code-sort.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareDiagnosisCodesSThenM,
  sortBundleDiagnosisIdsSThenM,
  sortDiagnosisEntriesSThenM,
} from "../../src/lib/diagnosis-code-sort";
import { buildDiagnosisProposal } from "../../src/lib/mcp/diagnosis-rules";
import { getDefaultBillingMacroLibrary } from "../../src/lib/billing-macros";

// 1. Comparator: folder order from Mike's screenshot (Thoracic).
const folder = ["M43.04", "M43.14", "M50.93", "M53.84", "M54.6", "M99.02", "M99.32", "M99.52", "S23.3XXA", "S29.012A"];
assert.deepEqual([...folder].sort(compareDiagnosisCodesSThenM), [
  "S23.3XXA",
  "S29.012A",
  "M43.04",
  "M43.14",
  "M50.93",
  "M53.84",
  "M54.6",
  "M99.02",
  "M99.32",
  "M99.52",
]);

// S before M before others; others natural among themselves.
assert.deepEqual(
  ["V43.52XA", "G44.309", "M54.6", "S29.012A", "M43.04", "R51.9", "S23.3XXA", "M99.52"].sort(compareDiagnosisCodesSThenM),
  ["S23.3XXA", "S29.012A", "M43.04", "M54.6", "M99.52", "G44.309", "R51.9", "V43.52XA"],
);

// Case-insensitive and whitespace tolerant; numeric (M54.6 before M54.16? natural: 6 < 16).
assert.deepEqual(["m54.16", " s13.4xxa ", "M54.6"].sort(compareDiagnosisCodesSThenM), [" s13.4xxa ", "M54.6", "m54.16"]);
assert.ok(compareDiagnosisCodesSThenM("s23.3xxa", "M43.04") < 0);

// Entries helper does not mutate input.
const entries = [{ code: "M54.6" }, { code: "G44.309" }, { code: "S23.3XXA" }];
assert.deepEqual(sortDiagnosisEntriesSThenM(entries).map((e) => e.code), ["S23.3XXA", "M54.6", "G44.309"]);
assert.deepEqual(entries.map((e) => e.code), ["M54.6", "G44.309", "S23.3XXA"]);

// 2. Bundle ids sorted by their code.
const lib = [
  { id: "a", code: "M25.561" },
  { id: "b", code: "S83.511A" },
  { id: "c", code: "V43.52XA" },
  { id: "d", code: "M99.03" },
  { id: "e", code: "G44.309" },
];
assert.deepEqual(sortBundleDiagnosisIdsSThenM(["a", "c", "b", "e", "d", "missing"], lib), ["b", "a", "d", "e", "c", "missing"]);

// 3. G.O.A.T.+ bundle expansion sorts each bundle S then M, but keeps V #1 and G #2.
const base = getDefaultBillingMacroLibrary();
const diagnoses = [...base.diagnoses];
const byCode = (code: string) => {
  const existing = diagnoses.find((d) => d.code.toUpperCase() === code.toUpperCase());
  if (existing) return existing.id;
  const id = "dx-test-" + code.toLowerCase().replace(/[^a-z0-9]/g, "");
  diagnoses.push({ id, code, description: code + " test", folderId: "folder-general", active: true });
  return id;
};
const library = {
  ...base,
  diagnoses,
  bundles: [
    // Saved out of order on purpose: M codes before the S code.
    { id: "b-knee", name: "Right Knee PI Bundle", diagnosisIds: [byCode("M25.561"), byCode("M99.06"), byCode("S83.511A")], active: true },
    { id: "b-thor", name: "Thoracic PI Bundle", diagnosisIds: [byCode("M54.6"), byCode("S23.3XXA"), byCode("M99.02")], active: true },
  ],
};
const proposal = buildDiagnosisProposal({
  billingLibrary: library,
  existingDiagnoses: [],
  encounters: [
    {
      appointmentType: "Initial Exam",
      encounterDate: "2026-12-01",
      objective: "<p>Patient was the DRIVER of a sedan.</p>",
    },
  ],
  chiefComplaints: ["Headaches", "Upper back pain", "Right knee pain"],
});
const order = proposal.proposed_final_order.map((x) => x.code);
assert.equal(order[0], "V43.52XA", "vehicle code stays #1");
assert.equal(order[1], "G44.309", "headache code stays #2");
const t = order.indexOf("S23.3XXA");
assert.ok(t > 1, "thoracic S code present after V and G");
assert.deepEqual(order.slice(t, t + 3), ["S23.3XXA", "M54.6", "M99.02"], "thoracic bundle S then M");
const k = order.indexOf("S83.511A");
assert.ok(k > t, "knee bundle follows thoracic");
assert.deepEqual(order.slice(k, k + 3), ["S83.511A", "M25.561", "M99.06"], "knee bundle S then M");

// 4. Source checks: every folder/bundle view uses the shared helper.
const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
assert.ok(read("src/components/diagnosis-settings-section.tsx").includes("compareDiagnosisCodesSThenM"));
assert.ok(read("src/components/patient-case-file.tsx").includes("compareDiagnosisCodesSThenM"));
assert.ok(read("src/hooks/use-billing-macros.ts").includes("sortBundleDiagnosisIdsSThenM"));
assert.ok(!read("src/lib/patient-diagnoses.ts").includes("diagnosis-code-sort"), "patient list order untouched");

console.log("diagnosis-code-sort: ok");
