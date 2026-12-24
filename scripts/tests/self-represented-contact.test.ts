/**
 * Self Represented attorney contact: Attorney Phone / Email are editable for
 * SELF cases and saved on the patient (matrix), never from / into Contacts.
 * Run: npx tsx scripts/tests/self-represented-contact.test.ts
 */
import assert from "node:assert/strict";
import { isSelfRepresentedAttorney } from "../../src/lib/attorney-picker";
import {
  attorneyContactForCase,
  attorneyContactIsEditable,
  readSelfRepresentedContact,
  resolveAttorneyContact,
  selfRepresentedContactPatch,
} from "../../src/lib/self-represented-contact";

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

check("isSelfRepresentedAttorney matches Self Represented spellings", () => {
  for (const v of ["SELF", "Self", " self ", "Self Represented", "SELF REPRESENTED", "Self-Represented", "self_represented", "pro se", "Pro-Se", "pro per"]) {
    assert.equal(isSelfRepresentedAttorney(v), true, v);
  }
  for (const v of ["", "The Grigoryan Law Firm", "Selfridge Law", "Self Help Legal", null, undefined]) {
    assert.equal(isSelfRepresentedAttorney(v), false, String(v));
  }
  assert.equal(attorneyContactIsEditable(" Self-Represented "), true);
  assert.equal(attorneyContactIsEditable("Doe Law"), false);
});

const firm = { name: "Doe Law", category: "Attorney", phone: "(818) 555-0100", email: "pi@doelaw.com" };
const matrix = { ...selfRepresentedContactPatch("(323) 555-0199", "pat@example.com"), lien: "Pending" };

check("Self Represented shows the patient's own saved phone / email and is editable", () => {
  const r = resolveAttorneyContact({ attorney: "SELF", contactPhone: firm.phone, contactEmail: firm.email, matrix });
  assert.deepEqual(r, { phone: "(323) 555-0199", email: "pat@example.com", editable: true });
});

check("Self Represented with nothing saved shows blank (not a Contacts value)", () => {
  const r = resolveAttorneyContact({ attorney: "Self Represented", contactPhone: firm.phone, contactEmail: firm.email, matrix: {} });
  assert.deepEqual(r, { phone: "", email: "", editable: true });
});

check("Regular attorneys keep the Contacts auto-fill, read-only", () => {
  const r = resolveAttorneyContact({ attorney: "Doe Law", contactPhone: firm.phone, contactEmail: firm.email, matrix });
  assert.deepEqual(r, { phone: firm.phone, email: firm.email, editable: false });
});

check("Switching back and forth keeps the patient's own values", () => {
  // SELF -> firm: firm values shown; saved SELF values untouched in matrix.
  assert.equal(resolveAttorneyContact({ attorney: "Doe Law", contactPhone: firm.phone, contactEmail: firm.email, matrix }).phone, firm.phone);
  // firm -> SELF: the patient's own values come back.
  assert.equal(resolveAttorneyContact({ attorney: "SELF", matrix }).phone, "(323) 555-0199");
  assert.deepEqual(readSelfRepresentedContact(matrix), { phone: "(323) 555-0199", email: "pat@example.com" });
});

check("Documents / reports / G.O.A.T.+ use the patient's own contact for SELF", () => {
  assert.deepEqual(attorneyContactForCase("SELF", null, matrix), { name: "SELF", category: "Attorney", phone: "(323) 555-0199", email: "pat@example.com" });
  assert.equal(attorneyContactForCase("SELF", null, {}), null);
  assert.equal(attorneyContactForCase("Doe Law", firm, matrix), firm);
  assert.equal(attorneyContactForCase("Doe Law", null, matrix), null);
});

check("Patch trims and writes both keys", () => {
  assert.deepEqual(selfRepresentedContactPatch(" 555 ", " a@b.c "), { selfAttorneyPhone: "555", selfAttorneyEmail: "a@b.c" });
});

console.log(`${passed} passed`);
