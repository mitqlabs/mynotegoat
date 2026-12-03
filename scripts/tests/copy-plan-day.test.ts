/**
 * Copying a plan day (e.g. Monday → Wednesday) must keep left/right
 * separately mode: both side lists, the side choice, and the note lines.
 * Also covers copying a whole plan onto a new one.
 *
 * Run:  npx tsx scripts/tests/copy-plan-day.test.ts
 */
import assert from "node:assert/strict";
import {
  cloneTreatmentPlanContent,
  copyPlanDayRegions,
  planRegionNoteLines,
  type TreatmentPlan,
  type WeekdayRegion,
} from "../../src/lib/treatment-plans";

const MON = 1;
const WED = 3;

const sameBothSides: WeekdayRegion = {
  macroId: "macro-shoulder",
  treatments: [],
  // Leftover from the LEFT/RIGHT picker before switching to separately.
  answers: { "q-side": ["Right"] },
  sideTreatments: {
    left: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
    right: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
  },
};

const differentSides: WeekdayRegion = {
  macroId: "macro-knee",
  treatments: ["LLLT"],
  answers: { "q-side": ["Left"] },
  sideTreatments: {
    left: ["Therapeutic Massage"],
    right: ["Shockwave"],
  },
};

const unsided: WeekdayRegion = {
  macroId: "macro-cervical",
  treatments: ["ADJ (1-2)", "EMS"],
  answers: { "q-other": ["Option A"] },
};

function dayMap(region: WeekdayRegion, day = MON): Record<number, WeekdayRegion[]> {
  return { [day]: [region] };
}

// The reported bug: separately mode with the same chips on both sides.
const copied = copyPlanDayRegions(dayMap(sameBothSides), MON, WED);
assert.deepEqual(copied[WED], copied[MON], "Wednesday matches Monday, including sideTreatments");
assert.deepEqual(
  copied[WED]![0].sideTreatments,
  {
    left: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
    right: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
  },
  "both side lists are copied",
);
assert.deepEqual(copied[WED]![0].answers, { "q-side": ["Right"] }, "side-choice answers are copied");
assert.deepEqual(
  planRegionNoteLines(copied[MON]![0]),
  planRegionNoteLines(copied[WED]![0]),
  "generated note lines for the copied day match the original",
);
assert.deepEqual(
  planRegionNoteLines(copied[WED]![0]),
  ["bilateral: Therapeutic Massage, Therapeutic Exercise, EMS"],
  "identical left and right lists write one bilateral line",
);
assert.notEqual(copied[WED], copied[MON], "the two days are separate arrays");
assert.notEqual(copied[WED]![0].sideTreatments, copied[MON]![0].sideTreatments, "side lists are not shared");
copied[WED]![0].sideTreatments!.left.push("Shockwave");
copied[WED]![0].answers!["q-side"].push("Left");
assert.deepEqual(
  copied[MON]![0].sideTreatments!.left,
  ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
  "editing Wednesday does not change Monday's left list",
);
assert.deepEqual(copied[MON]![0].answers, { "q-side": ["Right"] }, "editing Wednesday does not change Monday's answers");

// Without the fix, a copy that dropped sideTreatments would collapse to an
// empty shared list — the "nothing selected" Wednesday Mike saw.
const droppedSides: WeekdayRegion = {
  macroId: sameBothSides.macroId,
  treatments: [...sameBothSides.treatments],
  answers: { "q-side": ["Right"] },
};
assert.deepEqual(planRegionNoteLines(droppedSides), ["both: "], "losing side lists yields an empty combined line");
assert.notDeepEqual(
  planRegionNoteLines(droppedSides),
  planRegionNoteLines(sameBothSides),
  "dropping side lists changes the note text",
);

// Different treatments per side stay split after a copy.
const split = copyPlanDayRegions(dayMap(differentSides), MON, WED);
assert.deepEqual(split[WED]![0].sideTreatments, differentSides.sideTreatments);
assert.deepEqual(split[WED]![0].treatments, ["LLLT"]);
assert.deepEqual(
  planRegionNoteLines(split[MON]![0]),
  planRegionNoteLines(split[WED]![0]),
);
assert.deepEqual(planRegionNoteLines(split[WED]![0]), [
  "both: LLLT",
  "left: Therapeutic Massage",
  "right: Shockwave",
]);

// A region with no sides still copies treatments and answers.
const plain = copyPlanDayRegions(dayMap(unsided), MON, WED);
assert.deepEqual(plain[WED], [unsided]);
assert.equal(plain[WED]![0].sideTreatments, undefined);
assert.deepEqual(planRegionNoteLines(plain[WED]![0]), ["both: ADJ (1-2), EMS"]);

// Copying an empty day (Tuesday has no regions) clears the target.
const emptied = copyPlanDayRegions({ [MON]: [unsided], [WED]: [sameBothSides] }, 2, WED);
assert.deepEqual(emptied[MON], [unsided]);
assert.equal(emptied[WED], undefined, "copying an empty day clears the target");

// Same-day copy is a no-op.
const original = dayMap(sameBothSides);
assert.equal(copyPlanDayRegions(original, MON, MON), original);

// New-plan carryover (cloneTreatmentPlanContent) already kept side lists —
// regression check so that path stays correct.
const plan: TreatmentPlan = {
  id: "tp1",
  patientId: "p1",
  startDate: "11/02/2026",
  endDate: "12/02/2026",
  days: { [MON]: [sameBothSides, unsided] },
  decompression: {
    startWeight: "12",
    increase: "2",
    cycles: "3",
    region: differentSides,
  },
  active: true,
  createdAt: "x",
  updatedAt: "x",
};
const content = cloneTreatmentPlanContent(plan);
assert.deepEqual(content.days[MON]![0].sideTreatments, sameBothSides.sideTreatments);
assert.deepEqual(content.decompression?.region?.sideTreatments, differentSides.sideTreatments);
assert.notEqual(content.days[MON]![0].sideTreatments, sameBothSides.sideTreatments);
content.days[MON]![0].sideTreatments!.right.pop();
assert.equal(sameBothSides.sideTreatments!.right.length, 3, "cloning a plan does not alias side lists");

console.log("PASS copy-plan-day: separately mode, note lines, and plan carryover all keep left/right lists");
