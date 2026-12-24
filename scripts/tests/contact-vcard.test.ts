import assert from "node:assert/strict";
import { buildVCard } from "../../src/lib/vcard";
import { contactToVCardInput, isOrganizationContact } from "../../src/lib/contact-vcard";
import type { ContactRecord } from "../../src/lib/mock-data";

const lines = (c: ContactRecord, label?: string) =>
  buildVCard(contactToVCardInput(c, label ? { categoryLabel: label } : {})).split("\r\n");

// Attorney (firm) → company card with firm as FN + ORG, phone, fax, emails, address, category.
const attorney: ContactRecord = {
  id: "a1",
  name: "Hale & Ortega Law Group",
  category: "Attorney",
  phone: "(555) 010-0201",
  fax: "555-010-0299",
  email: "frontdesk.hale@example.com",
  emails: [
    { name: "", label: "", email: "frontdesk.hale@example.com", main: true },
    { name: "Jason", label: "Paralegal", email: "jason.hale@example.com" },
  ],
  address: "10 Counsel Row, Glendale, CA 91206",
};
let v = lines(attorney);
assert.ok(v.includes("FN:Hale & Ortega Law Group"), v.join("|"));
assert.ok(v.includes("ORG:Hale & Ortega Law Group"));
assert.ok(v.includes("X-ABShowAs:COMPANY"));
assert.ok(v.includes("TEL;TYPE=CELL,VOICE:+15550100201"));
assert.ok(v.includes("TEL;TYPE=FAX:+15550100299"));
assert.ok(v.includes("EMAIL;TYPE=INTERNET:frontdesk.hale@example.com"));
assert.ok(v.includes("EMAIL;TYPE=INTERNET:jason.hale@example.com"));
assert.ok(v.includes("ADR;TYPE=HOME:;;10 Counsel Row\\, Glendale\\, CA 91206;;;;"));
assert.ok(v.includes("NOTE:Attorney"));
assert.ok(v.includes("CATEGORIES:Attorney"));
assert.equal(v[0], "BEGIN:VCARD");
assert.equal(v[v.length - 2], "END:VCARD");

// Pain management specialist (person) → person card, specialty in note, exact name kept.
const pain: ContactRecord = {
  id: "s1",
  name: "Dr. Luis Ortega Pain Management",
  category: "Specialist",
  subCategory: "Pain Management",
  phone: "555-010-0221",
  email: "clinic.ortega@example.com",
};
assert.equal(isOrganizationContact(pain), false);
v = lines(pain);
assert.ok(v.includes("FN:Dr. Luis Ortega Pain Management"));
assert.ok(!v.includes("X-ABShowAs:COMPANY"));
assert.ok(!v.some((l) => l.startsWith("ORG:")));
assert.ok(v.includes("NOTE:Specialist · Pain Management"), v.join("|"));
assert.ok(v.includes("CATEGORIES:Specialist,Pain Management"));

// Specialist clinic (organization name) → company card.
assert.equal(isOrganizationContact({ name: "Glendale Spine Clinic", category: "Specialist" }), true);

// Imaging center.
const mri: ContactRecord = {
  id: "i1",
  name: "Vega Open MRI",
  category: "Imaging Center",
  phone: "555-010-0210",
  email: "scheduling.vega@example.com",
  address: "700 Scan Way, Glendale, CA 91206",
};
v = lines(mri);
assert.ok(v.includes("FN:Vega Open MRI"));
assert.ok(v.includes("ORG:Vega Open MRI"));
assert.ok(v.includes("X-ABShowAs:COMPANY"));
assert.ok(v.includes("NOTE:Imaging Center"));

// Insurance agent → person, carrier as ORG.
v = lines({ id: "g1", name: "Mina Cho", category: "Insurance Agent", subCategory: "State Farm", phone: "", email: "" });
assert.ok(v.includes("ORG:State Farm"));
assert.ok(!v.includes("X-ABShowAs:COMPANY"));

// Missing optional fields → no empty TEL / EMAIL / ADR / fax lines.
v = lines({ id: "m1", name: "Park & Diaz LLP", category: "Attorney", phone: "", email: "" });
assert.ok(!v.some((l) => l.startsWith("TEL")), v.join("|"));
assert.ok(!v.some((l) => l.startsWith("EMAIL")));
assert.ok(!v.some((l) => l.startsWith("ADR")));
assert.ok(v.includes("FN:Park & Diaz LLP"));

// Special characters are escaped.
v = lines({ id: "x1", name: "Smith; Jones, LLP \\ Co", category: "Attorney", phone: "", email: "a@example.com", address: "1 A St; Suite 2\nFloor 3" });
assert.ok(v.includes("FN:Smith\\; Jones\\, LLP \\\\ Co"), v.join("|"));
assert.ok(v.includes("ADR;TYPE=HOME:;;1 A St\\; Suite 2\\nFloor 3;;;;"), v.join("|"));

// Custom category label is used.
v = lines({ id: "c1", name: "Nguyen Injury Counsel", category: "Attorney", phone: "", email: "" }, "Attorneys");
assert.ok(v.includes("NOTE:Attorneys"));

// Patient vCards are unchanged by the new optional fields.
const patient = buildVCard({ firstName: "Jane", lastName: "Doe", phone: "555-123-4567", dob: "01/02/1990" });
assert.equal(
  patient,
  "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;Jane;;;\r\nFN:Jane Doe\r\nTEL;TYPE=CELL,VOICE:+15551234567\r\nBDAY:1990-01-02\r\nEND:VCARD\r\n",
);

console.log("contact-vcard tests passed");
