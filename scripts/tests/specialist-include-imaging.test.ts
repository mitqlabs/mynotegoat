import assert from "node:assert/strict";
import {
  buildIncludeImagingSection,
  includeImagingFields,
  specialistIncludesImaging,
  templateUsesImagingTokens,
} from "../../src/lib/specialist-include-imaging";

// Older entries: any chip choice reads as Include Imaging = on.
assert.equal(specialistIncludesImaging({ imagingFindingsMode: "both" }), true);
assert.equal(specialistIncludesImaging({ imagingFindingsMode: "mri" }), true);
assert.equal(specialistIncludesImaging({ imagingFindingsMode: "xray" }), true);
assert.equal(specialistIncludesImaging({ includeImagingFindings: true }), true);
assert.equal(specialistIncludesImaging({ imagingFindingsMode: "none", includeImagingFindings: true }), false);
// Older entries with nothing saved stay off.
assert.equal(specialistIncludesImaging({}), false);
assert.equal(specialistIncludesImaging({ imagingFindingsMode: "none" }), false);
assert.equal(specialistIncludesImaging(includeImagingFields(true)), true);
assert.equal(specialistIncludesImaging(includeImagingFields(false)), false);

assert.equal(
  buildIncludeImagingSection("C-spine: loss of lordosis", "L4-5 disc herniation"),
  "Imaging Findings:\nX-Ray:\nC-spine: loss of lordosis\n\nMRI:\nL4-5 disc herniation",
);
assert.equal(buildIncludeImagingSection("-", "L4-5 disc herniation"), "Imaging Findings:\nMRI:\nL4-5 disc herniation");
assert.equal(buildIncludeImagingSection("C-spine", ""), "Imaging Findings:\nX-Ray:\nC-spine");
assert.equal(buildIncludeImagingSection("-", "-"), "");
assert.equal(buildIncludeImagingSection("", "  "), "");

assert.equal(templateUsesImagingTokens("Findings: {{MRI_CT_FINDINGS}}"), true);
assert.equal(templateUsesImagingTokens("{{ IMAGING_FINDINGS }}"), true);
assert.equal(templateUsesImagingTokens("Dear {{SPECIALIST_NAME}}"), false);
console.log("specialist-include-imaging: ok");
