/**
 * X-Ray Review / MRI Review macros: region checkboxes start from the same
 * referral that supplies the Date of Xray / MRI (Fill From). Mock data only.
 * Run: npx tsx scripts/tests/macro-region-prefill.test.ts
 */
import assert from "node:assert/strict";
import {
  imagingEntryForSource,
  macroRegionPrefills,
  regionAnswersForOptions,
} from "../../src/lib/macro-region-prefill";
import { macroDatePrefills, type MacroDateContext } from "../../src/lib/macro-date-sources";

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

// Mike's X-Ray Review / MRI Review options (as saved in Settings → Macros).
const xrayOptions = [
  "cervical spine", "thoracic spine", "lumbar spine", "chest", "hip",
  "right shoulder", "right arm", "right elbow", "right wrist", "right hand", "right leg", "right knee", "right ankle", "right foot",
  "left shoulder", "left arm", "left elbow", "left wrist", "left hand", "left knee", "left leg", "left ankle", "left foot",
];
const mriOptions = [
  "cervical spine", "thoracic spine", "lumbar spine", "brain", "chest", "hip", "abdomen",
  "right shoulder", "right arm", "right elbow", "right wrist", "right hand", "right knee", "right leg", "right ankle", "right foot",
  "left shoulder", "left arm", "left elbow", "left wrist", "left hand", "left knee", "left leg", "left ankle", "left foot",
];

const xrayReview = [
  { id: "x_ray_review", label: "X-Ray Review:", options: xrayOptions, multiSelect: true },
  { id: "date_of_xray", label: "Date of Xray", options: [], dateInput: true, dateFillFrom: "xrayCompleted" as const },
];
const mriReview = [
  { id: "mri_review", label: "MRI Review:", options: mriOptions, multiSelect: true },
  { id: "date_of_mri", label: "Date of MRI:", options: [], dateInput: true, dateFillFrom: "mriCompleted" as const },
];

const ctx: MacroDateContext = {
  visitDate: "12/09/2026",
  xrayReferrals: [
    { id: "x1", doneDate: "01/10/2026", regions: ["Thoracic"], lateralityByRegion: {} },
    {
      id: "x2",
      doneDate: "02/17/2026",
      regions: ["Cervical", "Lumbar", "Shoulder", "Sacrum"],
      lateralityByRegion: { Shoulder: "R" },
    },
  ],
  mriReferrals: [
    { id: "m1", doneDate: "03/02/2026", regions: ["Knee", "Brain"], lateralityByRegion: { Knee: "BL" } },
  ],
};

test("X-Ray Review: regions come from the referral that gave the Date of Xray", () => {
  assert.equal(macroDatePrefills(xrayReview, ctx).date_of_xray, "02/17/2026");
  assert.equal(imagingEntryForSource("xrayCompleted", ctx)?.id, "x2");
  assert.deepEqual(macroRegionPrefills(xrayReview, ctx), {
    x_ray_review: ["cervical spine", "lumbar spine", "right shoulder", "sacrum"],
  });
});

test("MRI Review: bilateral stored region ticks both sides; MRI-only option brain maps", () => {
  assert.deepEqual(macroRegionPrefills(mriReview, ctx), {
    mri_review: ["brain", "right knee", "left knee"],
  });
});

test("sides: L / R map to left / right; an unsided sided-region with no plain option goes to Other / edit", () => {
  assert.deepEqual(
    regionAnswersForOptions({ regions: ["Wrist", "Ankle", "Shoulder"], lateralityByRegion: { Wrist: "L", Ankle: "R" } }, xrayOptions),
    ["right ankle", "left wrist", "shoulder"],
  );
});

test("stored x-ray bones map to the macro's arm / leg options", () => {
  assert.deepEqual(regionAnswersForOptions({ regions: ["Humerus", "Femur"] }, xrayOptions), ["humerus", "femur"]);
  assert.deepEqual(regionAnswersForOptions({ regions: ["Humerus"] }, ["right arm", "left arm"]), ["humerus"]);
});

test("no stored regions → nothing prefilled (dialog stays as today)", () => {
  const none: MacroDateContext = { visitDate: "12/09/2026", xrayReferrals: [{ id: "x", doneDate: "02/17/2026", regions: [] }] };
  assert.deepEqual(macroRegionPrefills(xrayReview, none), {});
  assert.deepEqual(macroRegionPrefills(xrayReview, { visitDate: "12/09/2026" }), {});
});

test("a macro without an X-Ray / MRI Fill From date is not touched", () => {
  const plain = [{ id: "regions", options: xrayOptions, multiSelect: true }];
  assert.deepEqual(macroRegionPrefills(plain, ctx), {});
  const doi = [
    { id: "regions", options: xrayOptions, multiSelect: true },
    { id: "d", options: [], dateInput: true, dateFillFrom: "dateOfInjury" as const },
  ];
  assert.deepEqual(macroRegionPrefills(doi, ctx), {});
});

test("a multi-select that is not a region grid is not filled", () => {
  const other = [
    { id: "pain", options: ["mild", "moderate", "severe"], multiSelect: true },
    { id: "d", options: [], dateInput: true, dateFillFrom: "xrayCompleted" as const },
  ];
  assert.deepEqual(macroRegionPrefills(other, ctx), {});
});

test("referrals with no done date: the last referral with regions is used", () => {
  const c: MacroDateContext = {
    visitDate: "12/09/2026",
    xrayReferrals: [{ id: "a", regions: ["Lumbar"] }, { id: "b", regions: [] }],
  };
  assert.deepEqual(macroRegionPrefills(xrayReview, c), { x_ray_review: ["lumbar spine"] });
});

console.log(`PASS macro-region-prefill: ${passed} checks`);
