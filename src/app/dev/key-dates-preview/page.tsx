"use client";

/**
 * Local screenshot page for Key Dates. Made-up office data only.
 * Nothing here is linked from the app. Works on localhost only.
 */

import { useEffect, useState } from "react";
import KeyDatesPage from "@/app/(portal)/key-dates/page";

const KEY_DATES = [
  {
    id: "preview-pending-presidents",
    startDate: "2027-02-15",
    endDate: "2027-02-15",
    officeStatus: "Pending",
    reason: "Presidents Day",
    suggestedOfficeStatus: "Closed",
  },
  {
    id: "preview-mlk",
    startDate: "2027-01-18",
    endDate: "2027-01-18",
    officeStatus: "Open",
    reason: "MLK Day",
  },
  {
    id: "preview-year-end",
    startDate: "2026-12-23",
    endDate: "2027-01-03",
    officeStatus: "Closed",
    reason: "Year End Break",
  },
  {
    id: "preview-thanksgiving",
    startDate: "2026-11-26",
    endDate: "2026-11-26",
    officeStatus: "Closed",
    reason: "Thanksgiving",
  },
  {
    id: "preview-training",
    startDate: "2026-10-16",
    endDate: "2026-10-16",
    officeStatus: "Closed",
    reason: "Staff Training",
  },
];

const APPOINTMENTS = [
  {
    id: "preview-appt-1",
    patientId: "preview-p-1",
    patientName: "Hale, Nora",
    provider: "Dr. Sample",
    location: "Sample Office",
    appointmentType: "Office Visit",
    caseLabel: "PI",
    room: "Room 1",
    date: "2027-02-15",
    startTime: "09:00",
    durationMin: 30,
    status: "Scheduled",
    note: "",
  },
  {
    id: "preview-appt-2",
    patientId: "preview-p-2",
    patientName: "Quinn, Ellis",
    provider: "Dr. Sample",
    location: "Sample Office",
    appointmentType: "Office Visit",
    caseLabel: "PI",
    room: "Room 2",
    date: "2026-12-24",
    startTime: "10:00",
    durationMin: 30,
    status: "Canceled",
    note: "",
  },
  {
    id: "preview-appt-3",
    patientId: "preview-p-3",
    patientName: "Brooks, Lena",
    provider: "Dr. Sample",
    location: "Sample Office",
    appointmentType: "Re-Exam",
    caseLabel: "PI",
    room: "Room 1",
    date: "2026-11-26",
    startTime: "11:00",
    durationMin: 45,
    status: "Canceled",
    note: "",
  },
];

export default function KeyDatesPreviewPage() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const host = window.location.hostname;
    if (host !== "localhost" && host !== "127.0.0.1") {
      setReady(false);
      return;
    }
    window.localStorage.setItem("casemate.key-dates.v1", JSON.stringify(KEY_DATES));
    window.localStorage.setItem("casemate.schedule-appointments.v1", JSON.stringify(APPOINTMENTS));
    window.localStorage.setItem("casemate.holiday-keydate-dismissals.v1", JSON.stringify([]));
    setReady(true);
  }, []);

  if (!ready) {
    return <p className="p-6 text-sm text-[var(--text-muted)]">Loading Key Dates preview…</p>;
  }

  return (
    <div className="min-h-screen bg-[var(--shell-bg)] p-6 text-[var(--text-main)]">
      <KeyDatesPage />
    </div>
  );
}
