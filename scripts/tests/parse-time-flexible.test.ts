/**
 * Quick-edit time parser: bare 1–12 uses office hours / clinic AM/PM.
 * Explicit AM/PM and 24-hour hours above 12 stay as they were.
 * Mock data only. Run: npx tsx scripts/tests/parse-time-flexible.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clinicDefaultMeridiem,
  formatTimeLabel,
  parseTimeFlexible,
} from "../../src/lib/schedule-appointments";
import { officeHoursForAppointmentLocation } from "../../src/lib/office-settings";
import type { DailyOfficeHours } from "../../src/lib/schedule-settings";

let passed = 0;
const test = (name: string, fn: () => void) => {
  fn();
  passed++;
  console.log(`ok - ${name}`);
};

const weekdayHours: DailyOfficeHours[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  dayOfWeek: d,
  enabled: d >= 1 && d <= 5,
  start: "08:00",
  end: "18:00",
}));

const afternoonOnly: DailyOfficeHours[] = weekdayHours.map((h) =>
  h.dayOfWeek === 4 ? { ...h, start: "13:00", end: "18:00" } : h,
);

test("explicit AM/PM still wins", () => {
  assert.equal(parseTimeFlexible("4:30 AM"), "04:30");
  assert.equal(parseTimeFlexible("4:30 PM"), "16:30");
  assert.equal(parseTimeFlexible("0430a"), "04:30");
  assert.equal(parseTimeFlexible("0430p"), "16:30");
  assert.equal(parseTimeFlexible("4:45pm"), "16:45");
  assert.equal(parseTimeFlexible("12am"), "00:00");
  assert.equal(parseTimeFlexible("12p"), "12:00");
});

test("24-hour input above 12 stays 24-hour", () => {
  assert.equal(parseTimeFlexible("16:45"), "16:45");
  assert.equal(parseTimeFlexible("1645"), "16:45");
  assert.equal(parseTimeFlexible("13:00"), "13:00");
  assert.equal(parseTimeFlexible("00:30"), "00:30");
  assert.equal(parseTimeFlexible("0030"), "00:30");
});

test("bare 0430 uses clinic default PM", () => {
  assert.equal(parseTimeFlexible("0430"), "16:30");
  assert.equal(parseTimeFlexible("4:30"), "16:30");
  assert.equal(parseTimeFlexible("430"), "16:30");
  assert.equal(parseTimeFlexible("4"), "16:00");
  assert.equal(clinicDefaultMeridiem(4), "PM");
});

test("bare morning hours use clinic default AM", () => {
  assert.equal(parseTimeFlexible("0930"), "09:30");
  assert.equal(parseTimeFlexible("9:30"), "09:30");
  assert.equal(parseTimeFlexible("11:00"), "11:00");
  assert.equal(clinicDefaultMeridiem(9), "AM");
});

test("noon without AM/PM is 12:00 PM", () => {
  assert.equal(parseTimeFlexible("12:00"), "12:00");
  assert.equal(parseTimeFlexible("1200"), "12:00");
  assert.equal(clinicDefaultMeridiem(12), "PM");
});

test("office hours pick the half of the day that is open", () => {
  const thu = "2027-02-04"; // Thursday
  assert.equal(parseTimeFlexible("0430", { officeHours: weekdayHours, dateIso: thu }), "16:30");
  assert.equal(parseTimeFlexible("0930", { officeHours: weekdayHours, dateIso: thu }), "09:30");
  // Thursday afternoon-only: 9:30 AM is closed, 9:30 PM is also closed → clinic AM
  assert.equal(parseTimeFlexible("0930", { officeHours: afternoonOnly, dateIso: thu }), "09:30");
  // 2:00 on an afternoon-only Thursday is PM
  assert.equal(parseTimeFlexible("2:00", { officeHours: afternoonOnly, dateIso: thu }), "14:00");
  // Morning-only Saturday 8-12: 9:00 is AM
  const satMorning: DailyOfficeHours[] = weekdayHours.map((h) =>
    h.dayOfWeek === 6 ? { ...h, enabled: true, start: "08:00", end: "12:00" } : h,
  );
  assert.equal(parseTimeFlexible("9:00", { officeHours: satMorning, dateIso: "2027-02-06" }), "09:00");
});

test("explicit AM/PM beats office hours", () => {
  assert.equal(
    parseTimeFlexible("4:30 AM", { officeHours: weekdayHours, dateIso: "2027-02-04" }),
    "04:30",
  );
});

test("opening the 12-hour label and leaving it parses back to storage", () => {
  for (const stored of ["04:30", "09:00", "12:00", "16:30", "00:15"]) {
    const shown = formatTimeLabel(stored);
    assert.equal(parseTimeFlexible(shown), stored, shown);
  }
});

test("location hours win over global hours", () => {
  const globalHours = weekdayHours;
  const northHours = afternoonOnly;
  const hours = officeHoursForAppointmentLocation({
    appointmentLocation: "North",
    patientLocationId: "south",
    locations: [
      { id: "north", name: "North Office", nickname: "North", officeHours: northHours },
      { id: "south", name: "South Office", nickname: "South" },
    ],
    globalHours,
  });
  assert.equal(hours, northHours);
  const fallback = officeHoursForAppointmentLocation({
    appointmentLocation: "",
    patientLocationId: "south",
    locations: [
      { id: "north", name: "North Office", nickname: "North", officeHours: northHours },
      { id: "south", name: "South Office", nickname: "South" },
    ],
    globalHours,
  });
  assert.equal(fallback, globalHours);
});

test("unparseable input stays null", () => {
  assert.equal(parseTimeFlexible(""), null);
  assert.equal(parseTimeFlexible("nope"), null);
  assert.equal(parseTimeFlexible("25:00"), null);
  assert.equal(parseTimeFlexible("13pm"), null);
});

test("case file prefills 12-hour and goat still parses a different time", () => {
  const caseFile = readFileSync(join(process.cwd(), "src/components/patient-case-file.tsx"), "utf8");
  assert.match(caseFile, /formatTimeLabel\(appointment\.startTime\)/);
  assert.match(caseFile, /parseTimeFlexible\(quickTimeDraft,/);
  assert.match(caseFile, /officeHoursForAppointmentLocation/);
  const goat = readFileSync(join(process.cwd(), "src/components/global-goat.tsx"), "utf8");
  assert.match(goat, /parseTimeFlexible\(other\)/);
  // Bare "3:30" from G.O.A.T. now lands in clinic PM, same as the case editor.
  assert.equal(parseTimeFlexible("3:30"), "15:30");
  assert.equal(parseTimeFlexible("3:30p"), "15:30");
  assert.equal(parseTimeFlexible("15:30"), "15:30");
});

console.log(`${passed} passed`);
