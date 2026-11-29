"use client";

import { PatientCaseFile } from "@/components/patient-case-file";
import type { PatientRecord } from "@/lib/mock-data";

/** Fictional cash case. Rendered only on the fixture preview route. */
const cashPatient: PatientRecord = {
  id: "preview-cash-case",
  fullName: "Nguyen, Linh",
  dob: "04/02/1988",
  sex: "Female",
  phone: "(818) 555-0144",
  email: "linh.nguyen@example.com",
  address: "88 Example Ave, Apt 4, Glendale, CA 91206",
  attorney: "",
  caseStatus: "Active",
  dateOfLoss: "",
  lastUpdate: "2026-11-20",
  priority: "Normal",
  isCashPatient: true,
  alerts: ["Balance due at front desk"],
};

const piPatient: PatientRecord = {
  ...cashPatient,
  id: "preview-pi-case",
  fullName: "Smith, John",
  dob: "03/14/1980",
  sex: "Male",
  phone: "(818) 555-0142",
  email: "john.smith@example.com",
  attorney: "Hart & Lowe Injury Law",
  dateOfLoss: "2026-09-28",
  isCashPatient: undefined,
  alerts: ["Allergic to latex"],
  matrix: { caseNumberFormat: "", initialExam: "2026-10-02" },
};

export function CashDesignCaseFile({ kind = "cash" }: { kind?: "cash" | "pi" }) {
  return <PatientCaseFile patient={kind === "pi" ? piPatient : cashPatient} />;
}
