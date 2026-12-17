import assert from "node:assert/strict";
import { isRelatedCaseSearchable, RELATED_CASES_ACTIVE_ONLY } from "../../src/lib/patient-name-match";

assert.equal(RELATED_CASES_ACTIVE_ONLY, true);
for (const s of ["Active", "active", " ACTIVE ", "", undefined, null]) assert.equal(isRelatedCaseSearchable(s), true, String(s));
for (const s of ["Discharged", "Ready To Submit", "Submitted", "Dropped", "Paid", "Closed"]) assert.equal(isRelatedCaseSearchable(s), false, s);
console.log("related-cases-active: ok");
