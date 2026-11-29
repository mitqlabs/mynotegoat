"use client";

import { useLayoutEffect, useState } from "react";
import { CashDesignCaseFile } from "@/components/cash-design-case-file";
import { NewPatientCasePopup } from "@/components/new-patient-case-popup";
import { PatientFolderPageView, type FolderDetail } from "@/components/patient-folder-views";

const noop = () => {};

function person(partial: Partial<FolderDetail> & Pick<FolderDetail, "id" | "name" | "cases">): FolderDetail {
  return {
    dob: "04/02/1988",
    phone: "(818) 555-0144",
    sex: "Female",
    maritalStatus: "Single",
    email: "linh.nguyen@example.com",
    address: "88 Example Ave, Apt 4, Glendale, CA 91206",
    alerts: ["Balance due at front desk"],
    todos: [],
    notes: [{ id: "n1", date: "11/20/26", author: "Hannah M.", text: "Prefers afternoon visits." }],
    ...partial,
  };
}

const cashOnly = person({
  id: "pf-cash",
  name: "Nguyen, Linh",
  cases: [
    {
      id: "cash-1",
      caseNumber: "Cash",
      dateOfInjury: "—",
      initialExam: "—",
      attorney: "",
      attorneyPhone: "",
      location: "Glendale",
      status: "Active",
      review: "",
      lop: "",
      priorCare: "",
      discharge: "",
      billed: 0,
      paid: 640,
      paidDate: "",
      owed: 0,
      notes: [],
      kind: "cash",
      summary: "8 of 12 used · 4 remaining · 11/20/26 · $640 paid",
    },
  ],
});

const mixed = person({
  id: "pf-mixed",
  name: "Garcia, Elena",
  dob: "09/12/1990",
  alerts: ["Latex allergy", "Call daughter before procedures"],
    notes: [
    { id: "g1", date: "11/02/26", author: "Dr. Mike", text: "Both records are active. Afternoon visits work best." },
    { id: "g2", date: "10/14/26", author: "Hannah M.", text: "Updated the mailing address for both records." },
  ],
  cases: [
    {
      id: "pi-1",
      caseNumber: "090126GAEL",
      dateOfInjury: "09/01/26",
      initialExam: "09/04/26",
      attorney: "Hart & Lowe",
      attorneyPhone: "",
      location: "Glendale",
      status: "Active",
      review: "",
      lop: "",
      priorCare: "",
      discharge: "",
      billed: 4200,
      paid: 0,
      paidDate: "",
      owed: 4200,
      notes: [{ id: "cn1", date: "09/04/26", author: "Dr. Mike", text: "Initial exam after the collision." }],
      kind: "pi",
    },
    {
      id: "cash-2",
      caseNumber: "Cash",
      dateOfInjury: "—",
      initialExam: "—",
      attorney: "",
      attorneyPhone: "",
      location: "Glendale",
      status: "Active",
      review: "",
      lop: "",
      priorCare: "",
      discharge: "",
      billed: 0,
      paid: 240,
      paidDate: "",
      owed: 0,
      notes: [],
      kind: "cash",
      summary: "3 of 8 used · 5 remaining · 11/18/26 · $240 paid",
    },
  ],
});

const piOnly = person({
  id: "pf-pi",
  name: "Smith, John",
  dob: "03/14/1980",
  sex: "Male",
  maritalStatus: "Married",
  email: "john.smith@example.com",
  phone: "(818) 555-0142",
  alerts: ["Allergic to latex"],
  notes: [{ id: "p1", date: "10/02/26", author: "Dr. Mike", text: "Prefers afternoon appointments." }],
  cases: [
    {
      id: "pi-2",
      caseNumber: "092826SMJO",
      dateOfInjury: "09/28/26",
      initialExam: "10/02/26",
      attorney: "Hart & Lowe Injury Law",
      attorneyPhone: "(818) 555-0100",
      location: "Glendale",
      status: "Active",
      review: "",
      lop: "Yes",
      priorCare: "No",
      discharge: "",
      billed: 8400,
      paid: 0,
      paidDate: "",
      owed: 8400,
      notes: [{ id: "pn", date: "10/02/26", author: "Dr. Mike", text: "Cervical and lumbar complaints after the collision." }],
      kind: "pi",
    },
  ],
});

const folders = { cash: cashOnly, mixed, pi: piOnly };

export function CashDesignPreview({ screen }: { screen: "cash" | "mixed" | "pi" | "chooser" | "workspace" | "pi-file" }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme-lock", "1");
    root.setAttribute("data-brand", "blue");
    root.setAttribute("data-tone", "dark");
  }, []);
  const [chooserOpen, setChooserOpen] = useState(screen === "chooser");
  const folder = screen === "mixed" ? folders.mixed : screen === "pi" ? folders.pi : folders.cash;
  return (
    <main className="min-h-screen bg-[var(--bg-canvas)] p-4 text-[var(--text-main)]">
      {screen === "workspace" || screen === "pi-file" ? (
        <CashDesignCaseFile kind={screen === "pi-file" ? "pi" : "cash"} />
      ) : (
        <PatientFolderPageView
          folder={folder}
          onAddAlert={noop}
          onAddCase={() => setChooserOpen(true)}
          onAddNote={noop}
          onAddTodo={() => ""}
          onBack={noop}
          onOpenCase={noop}
          onSavePerson={noop}
          onSavePhoto={noop}
          onToggleTodo={noop}
          todoItems={[{ id: "t1", title: "Confirm next visit", done: false, priority: "Medium", dueDate: "2026-12-02" }]}
        />
      )}
      {chooserOpen && screen !== "workspace" && (
        <NewPatientCasePopup
          askKind
          attorneys={[{ id: "a1", name: "Hart & Lowe Injury Law", phone: "8185550100" }]}
          onCaseNumber={() => ""}
          onClose={() => setChooserOpen(false)}
          onDismissIssue={noop}
          onSave={noop}
          purpose="intake"
        />
      )}
    </main>
  );
}
