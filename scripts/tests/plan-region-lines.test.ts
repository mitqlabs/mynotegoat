/**
 * Plan note lines for sided regions.
 *
 * Same treatments on both sides → "Bilateral Shoulders: …"
 * Different sides → "Left Shoulder: …" and "Right Shoulder: …" (singular)
 * A single Right pick → "Right Shoulder: …" (singular)
 * A leftover Right/Left must never prefix a plural or combined line.
 *
 * Run:  npx tsx scripts/tests/plan-region-lines.test.ts
 */
import assert from "node:assert/strict";
import {
  planRegionFillGroups,
  planRegionLineTexts,
} from "../../src/lib/plan-region-lines";
import { copyPlanDayRegions, type WeekdayRegion } from "../../src/lib/treatment-plans";

const shoulder = {
  buttonName: "Shoulder",
  body: "<p>[[q-side]] Shoulder: [[q-tx]]</p>",
  questions: [
    { id: "q-side", label: "LEFT/RIGHT (PICK ONE)", options: ["Right", "Left", "Bilateral"] },
    {
      id: "q-tx",
      label: "TREATMENTS PERFORMED",
      options: ["Therapeutic Massage", "Therapeutic Exercise", "EMS", "Shockwave"],
      linksCharges: true,
    },
  ],
};

const knee = {
  buttonName: "Knee",
  body: "<p>[[q-side]] Knee: [[q-tx]]</p>",
  questions: [
    { id: "q-side", label: "Side", options: ["Left", "Right", "Bilateral"] },
    { id: "q-tx", label: "TREATMENTS PERFORMED", options: ["EMS", "LLLT"], linksCharges: true },
  ],
};

const sameBothSides: WeekdayRegion = {
  macroId: "macro-shoulder",
  treatments: [],
  answers: { "q-side": ["Right"] },
  sideTreatments: {
    left: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
    right: ["Therapeutic Massage", "Therapeutic Exercise", "EMS"],
  },
};

const differentSides: WeekdayRegion = {
  macroId: "macro-shoulder",
  treatments: [],
  answers: { "q-side": ["Right", "Left"] },
  sideTreatments: {
    left: ["Therapeutic Massage"],
    right: ["Shockwave", "EMS"],
  },
};

const singleRight: WeekdayRegion = {
  macroId: "macro-shoulder",
  treatments: ["Therapeutic Massage", "EMS"],
  answers: { "q-side": ["Right"] },
};

const singleRightKnee: WeekdayRegion = {
  macroId: "macro-knee",
  treatments: ["EMS"],
  answers: { "q-side": ["Right"] },
};

const onlyRightList: WeekdayRegion = {
  macroId: "macro-knee",
  treatments: [],
  answers: { "q-side": ["Left"] },
  sideTreatments: { left: [], right: ["EMS", "LLLT"] },
};

// Same treatments on both sides, even with a leftover Right, writes one bilateral line.
assert.deepEqual(planRegionLineTexts(sameBothSides, shoulder), [
  "Bilateral Shoulders: Therapeutic Massage, Therapeutic Exercise, and EMS",
]);
const sameAnswers = planRegionFillGroups(sameBothSides, shoulder.questions)[0].answers["q-side"];
assert.deepEqual(sameAnswers, ["Bilateral"], "Inserted Macro Inputs must store Bilateral, not the stale Right");

// Different treatments: two singular lines, never a stacked "Right Left Shoulders".
const splitLines = planRegionLineTexts(differentSides, shoulder);
assert.deepEqual(splitLines, [
  "Left Shoulder: Therapeutic Massage",
  "Right Shoulder: EMS and Shockwave",
]);
assert.equal(splitLines.some((line) => /Shoulders/.test(line)), false, "different sides stay singular");
assert.equal(
  splitLines.some((line) => /Right.*Left|Left.*Right/.test(line) && /Shoulders/.test(line)),
  false,
  "never stack two side words in front of a plural",
);

// A single Right pick (not separately mode) stays "Right Shoulder", singular.
assert.deepEqual(planRegionLineTexts(singleRight, shoulder), [
  "Right Shoulder: Therapeutic Massage and EMS",
]);
assert.deepEqual(planRegionLineTexts(singleRightKnee, knee), ["Right Knee: EMS"]);

// Only the right list ticked in separately mode, even with a leftover Left pick,
// is a legitimate "Right Knee" line — not the stale-side bug.
assert.deepEqual(planRegionLineTexts(onlyRightList, knee), ["Right Knee: EMS and LLLT"]);

// Copying a separately-mode day drops the leftover Right so it cannot come back.
const copied = copyPlanDayRegions({ 1: [sameBothSides] }, 1, 3);
assert.equal(copied[3]![0].answers?.["q-side"], undefined, "copy-day strips stale side choice");
assert.deepEqual(planRegionLineTexts(copied[3]![0], shoulder), [
  "Bilateral Shoulders: Therapeutic Massage, Therapeutic Exercise, and EMS",
]);

console.log("PASS plan-region-lines: Bilateral Shoulders, Left/Right singular lines, stale Right ignored");
