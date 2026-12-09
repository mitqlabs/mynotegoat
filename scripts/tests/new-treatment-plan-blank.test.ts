/**
 * "+ Treatment Plan" must start a BLANK plan — never a copy of the
 * patient's previous plan (owner request, Dec 9 2026). Copying the last
 * plan is opt-in only, via the "Copy last plan" link in the add form.
 *
 * Run:  npx tsx scripts/tests/new-treatment-plan-blank.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  newPlanFormDefaults,
  pickCarryoverSourcePlan,
  type TreatmentPlan,
} from "../../src/lib/treatment-plans";

const previous: TreatmentPlan = {
  id: "tp-old",
  patientId: "demo-patient",
  startDate: "03/18/2026",
  endDate: "04/15/2026",
  days: {
    1: [{ macroId: "macro-cervical", treatments: ["EMS", "LLLT"] }],
    3: [{ macroId: "macro-lumbar", treatments: ["Therapeutic Exercise"] }],
  },
  decompression: { startWeight: "12", increase: "2", cycles: "3" },
  active: true,
  createdAt: "x",
  updatedAt: "x",
};

// The patient already has a plan that COULD be copied…
assert.equal(pickCarryoverSourcePlan([previous])?.id, "tp-old");

// …but the + Treatment Plan form opens blank: no copy, today as start, no end.
const defaults = newPlanFormDefaults("12/09/2026");
assert.equal(defaults.copyLastPlan, false, "new plan must not copy the last plan");
assert.equal(defaults.startDate, "12/09/2026", "start date defaults to today");
assert.equal(defaults.endDate, "", "end date starts empty");
assert.ok(!("days" in defaults) && !("decompression" in defaults), "no content carried over");

// Source check: the section's "+ Treatment Plan" button opens the form via
// openAddForm, and the created plan only carries content when the user
// explicitly picked "Copy last plan".
const section = readFileSync("src/components/treatment-plan-section.tsx", "utf8");
const openAdd = section.slice(section.indexOf("const openAddForm = () => {"));
const openAddBody = openAdd.slice(0, openAdd.indexOf("};"));
assert.match(openAddBody, /newPlanFormDefaults\(/, "+ Treatment Plan uses the blank defaults");
assert.doesNotMatch(openAddBody, /resetAddDrafts\(carryoverSource\)/, "+ Treatment Plan must not prefill from the last plan");
assert.match(section, /onClick=\{openAddForm\}[\s\S]{0,200}\+ Treatment Plan/, "button is wired to openAddForm");
assert.match(section, /const \[copyLastPlan, setCopyLastPlan\] = useState\(false\)/, "copy is off by default");
assert.match(section, /const copyingFrom = copyLastPlan \? carryoverSource : null;/, "content is copied only after opting in");
assert.doesNotMatch(section, /startBlank/, "old copy-by-default flag is gone");

console.log("PASS new-treatment-plan-blank: + Treatment Plan starts blank (copy last plan is opt-in)");
