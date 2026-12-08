import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickGlance } from "../../src/components/quick-glance";

// Fictional case: the compact Quick Glance (encounter header) shows the same
// dates as the full panel, but never the appointment counts or the panel chrome.
const props = {
  doi: "2026-01-10",
  ie: "2026-01-12",
  billed: 1250,
  discharge: { date: "03/02/2026", source: "manual" as const, visit: null, scheduled: null, differsFromVisit: false },
  appointments: [{ appointmentType: "Re-Exam", status: "Scheduled" }],
  mriReferrals: [
    {
      id: "m1",
      center: "Sample Imaging",
      regions: ["Lumbar"],
      sentDate: "02/01/2026",
      doneDate: "02/10/2026",
      reportReviewedDate: "02/12/2026",
    },
  ],
  specialistReferrals: [{ id: "s1", specialist: "Dr. Sample", sentDate: "02/15/2026", patientRefused: true }],
};

const compact = renderToStaticMarkup(createElement(QuickGlance, { ...props, compact: true }));
assert.ok(compact.includes('data-quick-glance="compact"'), "compact marker");
assert.ok(compact.includes("01/10/26") && compact.includes("01/12/26"), "DOI and IE, short dates");
assert.ok(compact.includes("$1,250"), "billed");
assert.ok(compact.includes("Sample Imaging"), "facility name");
assert.ok(compact.includes("Lumbar"), "regions shown in the compact header regions column");
assert.ok(compact.includes("✓ 02/10/26") && compact.includes("✓ 02/12/26"), "completed and reviewed checks");
assert.ok(compact.includes("Dr. Sample") && compact.includes("Refused"), "specialist refused");
assert.ok(!compact.includes("Appointments"), "no appointment counts in the header row");
assert.ok(!compact.includes("Quick Glance"), "no panel title");

const full = renderToStaticMarkup(createElement(QuickGlance, props));
assert.ok(full.includes("Appointments"), "the Encounters side-rail card keeps Appointments");
assert.ok(!full.includes("Quick Glance"), "the Encounters side-rail card has no Quick Glance header bar");
assert.ok(!full.includes("Sample Imaging") && !full.includes("Dr. Sample"), "the Encounters side-rail card drops the XR / MR / PM boxes");
assert.ok(full.includes("Re-Exam"), "appointment counts still listed");
assert.ok(!full.includes("Lumbar"), "regions are not repeated in the Encounters side-rail card");
console.log("quick-glance-compact: ok");
