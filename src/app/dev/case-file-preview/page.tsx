"use client";

/**
 * Local screenshot page for the case file Save and Close controls.
 * Made-up person only. Nothing here is linked from the app.
 */

import { useState } from "react";
import { GoatChatFab } from "@/components/global-goat-button";
import { PatientCaseFile } from "@/components/patient-case-file";
import { getPatientById, replacePatientsFromCloud, type PatientRecord } from "@/lib/mock-data";

const DEMO_PATIENT: PatientRecord = {
  id: "demo-case-save",
  fullName: "Sample, Riley",
  dob: "1984-06-18",
  sex: "Female",
  maritalStatus: "Married",
  phone: "(555) 010-0142",
  email: "riley.sample@example.test",
  address: "40 Example Ave., Testville, CA 90000",
  attorney: "Sample Law",
  caseStatus: "Active",
  dateOfLoss: "2026-11-02",
  lastUpdate: "2026-12-20",
  priority: "Normal",
  matrix: { initialExam: "2026-11-06", lien: "Pending" },
};

export default function CaseFilePreviewPage() {
  const [patient] = useState(() => {
    const existing = getPatientById(DEMO_PATIENT.id);
    if (!existing) replacePatientsFromCloud([DEMO_PATIENT]);
    return getPatientById(DEMO_PATIENT.id) ?? DEMO_PATIENT;
  });
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-main)]">
      <main className="mx-auto max-w-6xl p-4 pb-24">
        <PatientCaseFile patient={patient} />
      </main>
      <GoatChatFab />
    </div>
  );
}
