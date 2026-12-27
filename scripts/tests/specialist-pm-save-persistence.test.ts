/**
 * Regression (12/27, Andreasyan, Ashot): deleting the findings part of a PM
 * specialist's Recommendations and clicking Save Specialist did not persist.
 * The referral had no Sent Date, and Save Specialist refused to save an
 * existing referral without one; the "Sent Date required" message sat on the
 * page behind the popup, so the save looked like it did nothing.
 * Mock data only.
 * Run: npx tsx scripts/tests/specialist-pm-save-persistence.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
(globalThis as Record<string, unknown>).window = globalThis;
(globalThis as Record<string, unknown>).localStorage = localStorage;
(globalThis as Record<string, unknown>).addEventListener ??= () => {};
(globalThis as Record<string, unknown>).removeEventListener ??= () => {};

async function main() {
  const { specialistEditorSaveError } = await import("../../src/lib/specialist-editor-save");
  const { flatten, editedPatch } = await import("../../src/lib/field-merge");
  const { normalizeReferralList } = await import("../../src/lib/imaging-dates");

  // 1) An existing specialist with no Sent Date can still be saved.
  assert.equal(specialistEditorSaveError({ specialist: "Dr. Test Pm", sentDate: "" }), null);
  assert.equal(specialistEditorSaveError({ specialist: "Dr. Test Pm", sentDate: "11/19/2026" }), null);
  // A missing specialist name is still refused.
  assert.equal(specialistEditorSaveError({ specialist: "  ", sentDate: "" }), "Specialist is required.");

  // 2) The Edit Specialist Referral save uses that check (no Sent Date requirement),
  //    and shows any refusal inside the popup.
  const src = readFileSync(new URL("../../src/components/patient-case-file.tsx", import.meta.url), "utf8");
  const start = src.indexOf("const saveSpecialistEditor = () => {");
  const end = src.indexOf("const removeSpecialist", start);
  const body = src.slice(start, end);
  assert.ok(body.includes("specialistEditorSaveError(editingSpecialist)"));
  assert.ok(!body.includes("sentDate.trim()"), "Save Specialist must not require a Sent Date on an existing referral");
  assert.ok(body.includes("setSpecialistEditorError(editorError)"));
  assert.ok(src.includes('data-testid="specialist-editor-error"'));
  // Adding a NEW specialist still asks for a Sent Date.
  const addStart = src.indexOf("const addSpecialist = () => {");
  assert.ok(src.slice(addStart, addStart + 400).includes("!specialistDraft.sentDate.trim()"));

  // 3) Partial deletion and full clearing of Recommendations both count as edits
  //    in the field-level save, so the shortened / empty text is written.
  const entry = (recommendations: string) => ({
    id: "sp-test",
    specialist: "Dr. Test Pm",
    sentDate: "",
    scheduledDate: "",
    completedDate: "11/19/2026",
    reportReceivedDate: "",
    reportReviewedDate: "",
    recommendations,
  });
  const before = "Initial Findings:\nNeck pain.\n\nFurther Treatments / Recommendations:\nPhysical therapy.\nIbuprofen.";
  const partial = "- Physical therapy.\n- Ibuprofen.";
  for (const after of [partial, ""]) {
    const base = flatten({ specialistReferrals: normalizeReferralList([entry(before)]), matrix: { notes: "" } });
    const full = { specialistReferrals: normalizeReferralList([entry(after)]), matrix: { notes: "" } };
    const patch = editedPatch(full, base, { always: ["lastUpdate"] });
    assert.ok(patch && "specialistReferrals" in patch, "changed recommendations must be in the save patch");
    assert.equal((patch!.specialistReferrals as Array<{ recommendations: string }>)[0].recommendations, after);
  }
  // Unchanged recommendations are not rewritten.
  {
    const base = flatten({ specialistReferrals: normalizeReferralList([entry(before)]) });
    assert.equal(editedPatch({ specialistReferrals: normalizeReferralList([entry(before)]) }, base), null);
  }

  console.log("specialist-pm-save-persistence: ok");
}

void main();
