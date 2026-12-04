/**
 * Prev Enc. and Next Enc. share the same appointment list, order, and
 * matching, and the Prev button sits immediately left of Next.
 * Mock data only. Run: npx tsx scripts/tests/prev-next-encounter.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  findAdjacentAppointment,
  listNavigableAppointments,
  usToIsoDate,
} from "../../src/lib/adjacent-encounter";

const toUsDate = (value: string) => {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${month}/${day}/${year}`;
  }
  return trimmed;
};

const apt = (
  date: string,
  startTime: string,
  appointmentType: string,
  status = "Check In",
) => ({ date, startTime, appointmentType, status });

const visits = [
  apt("2026-03-30", "09:00", "Follow-Up", "Check Out"),
  apt("2026-04-06", "09:00", "Follow-Up", "Check Out"),
  apt("2026-04-13", "09:00", "Follow-Up", "Check Out"),
  apt("2026-04-20", "09:00", "Follow-Up", "Canceled"),
  apt("2026-04-27", "09:00", "Follow-Up", "No Show"),
  apt("2026-05-04", "09:00", "Follow-Up", "Check In"),
  apt("2026-05-04", "14:00", "Re-Exam", "Check In"),
];

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

test("skips canceled and no-show, and sorts by date then time", () => {
  const list = listNavigableAppointments(visits);
  assert.deepEqual(
    list.map((entry) => `${entry.date} ${entry.startTime} ${entry.appointmentType}`),
    [
      "2026-03-30 09:00 Follow-Up",
      "2026-04-06 09:00 Follow-Up",
      "2026-04-13 09:00 Follow-Up",
      "2026-05-04 09:00 Follow-Up",
      "2026-05-04 14:00 Re-Exam",
    ],
  );
});

test("us date conversion", () => {
  assert.equal(usToIsoDate("04/13/2026"), "2026-04-13");
  assert.equal(usToIsoDate("bad"), "");
});

test("next and prev walk the same list in opposite directions", () => {
  const current = { encounterDate: "04/06/2026", appointmentType: "Follow-Up" };
  const next = findAdjacentAppointment(visits, current, "next", toUsDate);
  const prev = findAdjacentAppointment(visits, current, "prev", toUsDate);
  assert.equal(next?.date, "2026-04-13");
  assert.equal(prev?.date, "2026-03-30");
});

test("first encounter has no prev, last encounter has no next", () => {
  const first = { encounterDate: "03/30/2026", appointmentType: "Follow-Up" };
  const last = { encounterDate: "05/04/2026", appointmentType: "Re-Exam" };
  assert.equal(findAdjacentAppointment(visits, first, "prev", toUsDate), null);
  assert.equal(findAdjacentAppointment(visits, last, "next", toUsDate), null);
  assert.equal(findAdjacentAppointment(visits, first, "next", toUsDate)?.date, "2026-04-06");
  assert.equal(findAdjacentAppointment(visits, last, "prev", toUsDate)?.date, "2026-05-04");
  assert.equal(findAdjacentAppointment(visits, last, "prev", toUsDate)?.startTime, "09:00");
});

test("same-day visits go by start time", () => {
  const morning = { encounterDate: "05/04/2026", appointmentType: "Follow-Up" };
  const afternoon = { encounterDate: "05/04/2026", appointmentType: "Re-Exam" };
  assert.equal(findAdjacentAppointment(visits, morning, "next", toUsDate)?.appointmentType, "Re-Exam");
  assert.equal(findAdjacentAppointment(visits, afternoon, "prev", toUsDate)?.appointmentType, "Follow-Up");
});

test("skips a canceled visit sitting between two real ones", () => {
  const current = { encounterDate: "04/13/2026", appointmentType: "Follow-Up" };
  const next = findAdjacentAppointment(visits, current, "next", toUsDate);
  assert.equal(next?.date, "2026-05-04");
  assert.equal(next?.startTime, "09:00");
});

test("falls back to date only, then to the next later or earlier date", () => {
  const unmatched = { encounterDate: "04/06/2026", appointmentType: "Re-Exam" };
  assert.equal(findAdjacentAppointment(visits, unmatched, "next", toUsDate)?.date, "2026-04-13");
  assert.equal(findAdjacentAppointment(visits, unmatched, "prev", toUsDate)?.date, "2026-03-30");
  const gap = { encounterDate: "04/15/2026", appointmentType: "Follow-Up" };
  assert.equal(findAdjacentAppointment(visits, gap, "next", toUsDate)?.date, "2026-05-04");
  assert.equal(findAdjacentAppointment(visits, gap, "prev", toUsDate)?.date, "2026-04-13");
});

test("empty or all-canceled lists return null", () => {
  const current = { encounterDate: "04/06/2026", appointmentType: "Follow-Up" };
  assert.equal(findAdjacentAppointment([], current, "next", toUsDate), null);
  assert.equal(
    findAdjacentAppointment([apt("2026-04-06", "09:00", "Follow-Up", "Canceled")], current, "prev", toUsDate),
    null,
  );
});

const workspace = readFileSync("src/components/encounter-workspace.tsx", "utf8");
const prevAt = workspace.indexOf("← Prev Enc.");
const nextAt = workspace.indexOf("Next Enc. →");
test("Prev Enc. sits immediately left of Next Enc. and shares its style and handler", () => {
  assert.ok(prevAt > 0 && nextAt > prevAt, "Prev Enc. is to the left of Next Enc.");
  const between = workspace.slice(prevAt, nextAt);
  assert.ok(!between.includes("Fill Treatment Plan") && !between.includes("Delete"), "nothing sits between Prev and Next");
  assert.ok(workspace.includes('handleGoToAdjacentEncounter("prev")'));
  assert.ok(workspace.includes('handleGoToAdjacentEncounter("next")'));
  assert.ok(!workspace.includes("handleGoToNextEncounter"));
  assert.equal(
    workspace.includes("disabled={!previousAppointment}"),
    true,
    "Prev is disabled on the first encounter",
  );
  assert.equal(
    workspace.includes("disabled={!nextAppointment}"),
    true,
    "Next is disabled on the last encounter",
  );
  const brandClass =
    'className="rounded-lg border border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_8%,transparent)] px-2 py-1 text-[11px] font-semibold text-[var(--brand-primary)] transition-all active:scale-[0.97] disabled:opacity-40"';
  assert.equal(workspace.split(brandClass).length - 1, 2, "Prev and Next use the same button style");
});

test("navigation only: the shared handler does not rewrite note content", () => {
  const handlerStart = workspace.indexOf("const handleGoToAdjacentEncounter");
  const handlerEnd = workspace.indexOf("const addChargeFromTreatment");
  assert.ok(handlerStart > 0 && handlerEnd > handlerStart);
  const handler = workspace.slice(handlerStart, handlerEnd);
  assert.ok(handler.includes("setSelectedEncounterId"));
  assert.ok(handler.includes("createEncounter"));
  assert.ok(!/subjective|objective|assessment|planHtml|soapHtml/.test(handler));
});

console.log(`${passed} passed`);
