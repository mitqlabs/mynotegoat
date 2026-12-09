/**
 * G.O.A.T. Page Appointment Check box: each patient name is a link to that patient,
 * using the patient id from the data that builds the line (no name matching).
 * The wording stays identical to the chat reply. Mock data only.
 * Run: npx tsx scripts/tests/appt-check-board-links.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apptCheckLinesText, apptCheckPatientHref, appointmentCheck, appointmentCheckLines, type BriefData } from "../../src/lib/goat-briefs";

const TODAY = "2026-12-09";
const appt = (id: string, pid: string, name: string, date: string) => ({ id, patientId: pid, patientName: name, provider: "", location: "", appointmentType: "Follow-Up Visit", caseLabel: "", room: "", date, startTime: "09:00", durationMin: 15, status: "Scheduled", note: "", overrideOfficeHours: false });
// Two patients share the exact same name: links must still go to the right id.
const data = {
  today: TODAY, tasks: [], locations: [], unreadMessages: 0,
  patients: [
    { id: "PT-A", fullName: "Demo, Same", caseStatus: "Active" },
    { id: "PT-B", fullName: "Demo, Same", caseStatus: "Active" },
    { id: "PT-C", fullName: "Sample, Run", caseStatus: "Active" },
    { id: "PT-D", fullName: "Booked, Later", caseStatus: "Active" },
  ],
  appointments: [
    appt("a1", "PT-A", "Demo, Same", "2026-11-23"),
    appt("a2", "PT-B", "Demo, Same", "2026-12-01"),
    appt("a3", "PT-C", "Sample, Run", "2026-12-09"),
    appt("a4", "PT-D", "Booked, Later", "2026-12-20"),
  ],
} as unknown as BriefData;

let pass = 0, fail = 0;
const check = (name: string, fn: () => void) => { try { fn(); pass++; } catch (e) { fail++; console.log(`FAIL ${name}: ${(e as Error).message.split("\n")[0]}`); } };

const lines = appointmentCheckLines(data);
check("card text equals chat reply text", () => assert.equal(apptCheckLinesText(lines), appointmentCheck(data).text));

const patientLines = lines.filter((l) => l.kind === "patient") as Array<Extract<(typeof lines)[number], { kind: "patient" }>>;
check("three patients listed (booked-later one not)", () => assert.deepEqual(patientLines.map((l) => l.patientId).sort(), ["PT-A", "PT-B", "PT-C"]));
check("same-name patients keep their own ids", () => {
  const a = patientLines.find((l) => l.patientId === "PT-A")!;
  const b = patientLines.find((l) => l.patientId === "PT-B")!;
  assert.match(a.after, /last visit 11\/23\/2026 \(16 days ago\)/);
  assert.match(b.after, /last visit 12\/01\/2026 \(8 days ago\)/);
});
check("running-out line wording", () => assert.match(patientLines.find((l) => l.patientId === "PT-C")!.after, /last this week 12\/09\/2026, nothing after 12\/13\/2026/));
check("href uses the id", () => assert.equal(apptCheckPatientHref("PT-A"), "/patients/PT-A"));

const empty = appointmentCheckLines({ ...data, appointments: data.appointments.map((a) => ({ ...a, date: "2026-12-21" })) } as BriefData);
check("all booked: single plain line, same as chat", () => {
  assert.equal(empty.length, 1);
  assert.equal(empty[0].kind, "text");
  assert.equal(apptCheckLinesText(empty), appointmentCheck({ ...data, appointments: data.appointments.map((a) => ({ ...a, date: "2026-12-21" })) } as BriefData).text);
});

const board = readFileSync("src/components/goat-briefing-board.tsx", "utf8");
check("board card renders lines with a Link by patient id", () => {
  assert.match(board, /appointmentCheckLines\(data\)/);
  assert.match(board, /href=\{apptCheckPatientHref\(line\.patientId\)\}/);
  assert.match(board, /cursor-pointer font-medium hover:underline/);
});
check("board no longer drops the card into plain text", () => assert.ok(!/box\.kind === "appointment-check"\) return <p className="whitespace-pre-wrap text-sm">\{briefs\.check\}<\/p>/.test(board)));

console.log(`appt-check-board-links: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
