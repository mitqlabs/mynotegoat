/** Mock data only.  Run:  npx tsx scripts/tests/referral-email.test.ts */
import assert from "node:assert/strict";
import { referralEmailSubject, referralMailtoHref, referralPdfFileName } from "../../src/lib/referral-email";

const title = "121426SMJO Smith, John - Specialist Referral - Dr. Haroutunian";
assert.equal(referralPdfFileName(title), `${title}.pdf`);
assert.equal(referralPdfFileName(`${title}.pdf`), `${title}.pdf`);
assert.equal(referralPdfFileName('A/B:C*?"<>|D'), "A B C D.pdf");
assert.equal(referralPdfFileName("   "), "Referral.pdf");

assert.equal(referralEmailSubject(`${title}.pdf`), title, "subject is the file name without .pdf");

assert.equal(
  referralMailtoHref("info@insightimaging.org", "firm@lawoffice.com", title),
  `mailto:info@insightimaging.org?cc=firm@lawoffice.com&subject=${encodeURIComponent(title)}`,
);
assert.equal(
  referralMailtoHref("info@insightimaging.org", "", title),
  `mailto:info@insightimaging.org?subject=${encodeURIComponent(title)}`,
  "no attorney email: no CC",
);
assert.equal(
  referralMailtoHref("same@x.com", "SAME@x.com", "T"),
  "mailto:same@x.com?subject=T",
  "attorney same as referred place: not repeated",
);
assert.ok(!referralMailtoHref("a@b.c", "", "").includes("?"));

console.log("referral-email: OK");
