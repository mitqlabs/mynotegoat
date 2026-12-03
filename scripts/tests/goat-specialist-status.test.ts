/**
 * "Has Rudy been scheduled for pain management yet" is a question about the referral:
 * yes/no with date and doctor, or "no referral or appointment found". Never a booking.
 * Made-up patients only. Run:  npx tsx scripts/tests/goat-specialist-status.test.ts
 */
import assert from "node:assert/strict";
import { askGoat, type GoatContext } from "../../src/lib/goat";
import { DEFAULT_GOAT_TERM_GROUPS } from "../../src/lib/goat-terms";
import { isSpecialistStatusQuestion } from "../../src/lib/goat-referrals";
import { understand } from "../../src/lib/goat-understand";
import { isBookingRequest } from "../../src/lib/goat-howto";
import { emptyDialog, goatTurn } from "../../src/lib/goat-dialog";
import { getDefaultScheduleSettings } from "../../src/lib/schedule-settings";
import { findPatientsInQuestion } from "../../src/lib/goat-ai/global-chat";
import { readFileSync } from "node:fs";

let pass = 0;
function test(name: string, fn: () => void) { fn(); pass++; console.log("PASS", name); }
const base: GoatContext = {
  today: "2026-10-12", patientName: "Lazo, Rudy", dob: "", phone: "", email: "", address: "", alerts: [], attorney: "", caseStatus: "", lien: "", review: "", isCashPatient: false,
  doi: "2025-12-01", initialExam: "", priorCare: "", xrayFindings: "", mriFindings: "", specialistRecommendations: "", imaging: [], specialists: [], notes: "", encounters: [], plans: [], diagnoses: [], details: null, billing: null,
  termGroups: [...DEFAULT_GOAT_TERM_GROUPS, { id: "pm", terms: ["PM", "pain management", "Mockerton"], updatedAt: "" }],
  people: [
    { name: "Dr. Jane Mockerton", specialty: "Pain Management" } as never,
    { name: "Dr. Otto Bonesmith", specialty: "Orthopedics" } as never,
  ],
  appointments: [],
  files: [],
};


const text = (c: GoatContext, q: string) => askGoat(c, q).answers.map((a) => a.lines.join(" ")).join(" ");
const Q = "Has Rudy been scheduled for pain management yet";
const PTS: any[] = [{ id: "P1", fullName: "Lazo, Rudy", caseStatus: "Active", attorney: "" }, { id: "P2", fullName: "Smith, Rudy", caseStatus: "Active", attorney: "" }];
const uctx = (patients: any[]) => ({ today: "2026-12-02", patients, lastPatientId: null, pagePatientId: null, attorneys: [], learned: {}, names: [] }) as any;

test("status questions are recognised, commands are not", () => {
  for (const q of [Q, "has rudy been scheduled for PM yet", "is she scheduled with ortho", "did he go to pain management", "have they been referred to pm"]) assert.ok(isSpecialistStatusQuestion(q), q);
  for (const q of ["book Rudy Lazo", "book rudy with pm tomorrow", "can you book him for pain management", "when was kara referred to pm"]) assert.ok(!isSpecialistStatusQuestion(q), q);
});
test("never routes to booking", () => {
  assert.equal(understand(Q, uctx(PTS.slice(0, 1))), null);
  assert.equal(isBookingRequest(Q), false);
  const r = goatTurn(Q, emptyDialog(), { data: { today: "2026-12-02", patients: PTS.slice(0, 1), tasks: [], contacts: [], appointments: [] } as any, team: [], openPatientId: null, settings: getDefaultScheduleSettings() }).reply;
  assert.notEqual(r.kind, "booking");
  assert.ok(understand("book Rudy Lazo", uctx(PTS.slice(0, 1)))?.action === "book");
});
test("first name only: one Rudy resolves, two Rudys ask which", () => {
  assert.equal(findPatientsInQuestion(Q, PTS.slice(0, 1)).confident?.patient.id, "P1");
  const two = findPatientsInQuestion(Q, PTS);
  assert.equal(two.confident, null);
  assert.equal(two.candidates.length, 2);
});
test("no referral on file -> says none found, no date invented", () => {
  const t = text(base, Q);
  assert.match(t, /No pain management referral or appointment found for Rudy/);
});
test("scheduled -> yes with date and doctor", () => {
  const c = { ...base, specialists: [{ name: "Dr. Armen Haroutunian (Pain Management)", sentDate: "11/20/2026", scheduledDate: "12/15/2026", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "", refused: false }] } as GoatContext;
  const t = text(c, Q);
  assert.match(t, /Yes/); assert.match(t, /12\/15\/2026/); assert.match(t, /Haroutunian/);
});
test("referred but no date -> not scheduled yet", () => {
  const c = { ...base, specialists: [{ name: "Dr. Armen Haroutunian (Pain Management)", sentDate: "11/20/2026", scheduledDate: "", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "", refused: false }] } as GoatContext;
  assert.match(text(c, Q), /Not scheduled yet.*11\/20\/2026/);
});
test("booking path is guarded so it never throws", () => {
  const src = readFileSync("src/components/global-goat.tsx", "utf8");
  assert.match(src, /startBookingInner\(question, patient\)/);
  assert.match(src, /I couldn't set up that booking for/);
});
console.log(`${pass} passed`);
