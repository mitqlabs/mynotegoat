"use client";

/**
 * Local screenshot page for the email templates. Mock people and a mock office only.
 * Nothing here is linked from the app. Nothing is sent: a click on an email choice
 * is caught here and shown decoded, exactly as the link would hand it to a mail app.
 * Works on localhost only: it writes mock values to this browser, so it never runs on a real site.
 * ?show=attorney | patient | settings | all   ?open=attorney | patient (open that menu)
 */

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AttorneyEmailCopy } from "@/components/attorney-email-copy";
import { AttorneyUpdateButton } from "@/components/attorney-update-button";
import { AttorneyUpdateSettingsPanel } from "@/components/attorney-update-settings-panel";
import { EmailTemplatesPanel } from "@/components/email-templates-panel";
import { PatientFileHeader } from "@/components/patient-file-header";
import { SettingsSection } from "@/components/settings-section";
import type { PatientPersonDraft } from "@/components/patient-person-fields";
import { BRAND_STORAGE_KEY, TONE_STORAGE_KEY } from "@/lib/brand";
import { STORAGE_KEY_OFFICE_SETTINGS } from "@/lib/office-settings";

const OFFICE = { officeName: "Sample Spine & Wellness", doctorName: "Dr. Sample", phone: "(555) 555-0100", email: "office@example.com" };

const ATTORNEY_CONTACT = {
  name: "Example Law Group",
  email: "jordan@examplelaw.test",
  emails: [
    { name: "Jordan", label: "Attorney", email: "jordan@examplelaw.test", main: true },
    { name: "Casey", label: "Paralegal", email: "casey@examplelaw.test" },
  ],
};

const CASE_PATIENT = {
  id: "mock-1",
  fullName: "Aslanyan, Armen",
  dob: "03/15/1978",
  dateOfLoss: "09/01/2026",
  attorney: "Example Law Group",
  xrayReferrals: [{ center: "Sample Imaging", sentDate: "11/02/2026", scheduledDate: "11/05/2026", doneDate: "11/05/2026" }],
  mriReferrals: [{ modalityLabel: "MRI", center: "Sample MRI", regions: ["Lumbar"], sentDate: "11/20/2026", scheduledDate: "12/12/2026" }],
  specialistReferrals: [],
};
const APPOINTMENTS = [
  { patientId: "mock-1", date: "2026-12-07", status: "Check Out" },
  { patientId: "mock-1", date: "2026-12-14", status: "Scheduled" },
];

const PERSON: PatientPersonDraft = {
  lastName: "Aslanyan",
  firstName: "Armen",
  dob: "03/15/1978",
  phone: "818-555-0148",
  sex: "Male",
  maritalStatus: "Married",
  email: "armen@example.com",
  address: "123 Main St, Unit 4, Glendale, CA 91206",
  textRemindersOff: false,
};

function Preview() {
  const params = useSearchParams();
  const show = params.get("show") ?? "all";
  const [ready, setReady] = useState(false);
  const [person, setPerson] = useState<PatientPersonDraft>(PERSON);
  const [alerts, setAlerts] = useState<string[]>([]);
  const [alertDraft, setAlertDraft] = useState("");
  const [opened, setOpened] = useState<{ to: string; subject: string; body: string } | null>(null);

  const [isLocal, setIsLocal] = useState(true);
  const [openSections, setOpenSections] = useState({ attorneyEmailTemplates: true, attorneyUpdate: true, attorneyEmails: true, patientEmailTemplates: true });
  const toggle = (key: keyof typeof openSections) => setOpenSections((current) => ({ ...current, [key]: !current[key] }));
  useEffect(() => {
    const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- local-only screenshot page
    setIsLocal(local);
    if (!local) return;
    window.localStorage.setItem(STORAGE_KEY_OFFICE_SETTINGS, JSON.stringify(OFFICE));
    window.localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({ theme: "blue" }));
    window.localStorage.setItem(TONE_STORAGE_KEY, "dark");
    const root = document.documentElement;
    root.setAttribute("data-brand", "blue");
    root.setAttribute("data-tone", "dark");
    root.setAttribute("data-theme-lock", "1");
    setReady(true);
  }, []);

  // Catch the mail link instead of launching a mail app, and show what it carries.
  const catchMailLink = (event: React.MouseEvent) => {
    const link = (event.target as Element | null)?.closest("a");
    const href = link?.getAttribute("href") ?? "";
    if (!href.startsWith("mailto:")) return;
    event.preventDefault();
    const url = new URL(href);
    setOpened({
      to: decodeURIComponent(url.pathname),
      subject: url.searchParams.get("subject") ?? "",
      body: (url.searchParams.get("body") ?? "").replace(/\r\n/g, "\n"),
    });
  };

  if (!ready) return isLocal ? null : <p className="p-6">This page only works on localhost.</p>;
  const panel = "panel-card grid gap-3 px-4 py-4";
  const heading = "text-lg font-bold text-[var(--text-main)]";

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] px-4 py-6 text-[var(--text-main)]" onClickCapture={catchMailLink}>
      <div className="mx-auto grid w-full max-w-4xl gap-5">
        {show === "all" || show === "attorney" ? (
          <section className={panel} data-testid="shot-attorney">
            <h2 className={heading}>Case: Attorney Area</h2>
            <div className="grid max-w-md gap-1">
              <span className="text-sm font-semibold text-[var(--text-muted)]">Attorney Email</span>
              <AttorneyEmailCopy
                contact={ATTORNEY_CONTACT}
                update={{ patient: CASE_PATIENT, appointments: APPOINTMENTS, overrides: null }}
              />
            </div>
            <div className="grid max-w-md gap-1">
              <span className="text-sm font-semibold text-[var(--text-muted)]">Attorney Update</span>
              <AttorneyUpdateButton appointments={APPOINTMENTS} attorneyContact={ATTORNEY_CONTACT} patient={CASE_PATIENT} />
            </div>
          </section>
        ) : null}
        {show === "all" || show === "patient" ? (
          <section className="panel-card px-4 py-3" data-testid="shot-patient">
            <PatientFileHeader
              alertDraft={alertDraft}
              alerts={alerts}
              folderCrumb={{ id: "pf-mock", name: "Aslanyan, Armen" }}
              name="Aslanyan, Armen"
              onAddAlert={(text) => setAlerts((c) => [...c, text])}
              onAlertDraftChange={setAlertDraft}
              onPersonChange={setPerson}
              onRemoveAlert={(i) => setAlerts((c) => c.filter((_, n) => n !== i))}
              person={person}
              recordLabel="120926ARAS"
            />
          </section>
        ) : null}
        {show === "all" || show === "settings" ? (
          <div className="grid gap-5" data-testid="shot-settings">
            <SettingsSection
              isOpen={openSections.attorneyEmailTemplates}
              onToggle={() => toggle("attorneyEmailTemplates")}
              title="Attorney Email Templates"
            >
              <div className="grid gap-4">
                <div data-testid="send-update-template">
                  <SettingsSection isOpen={openSections.attorneyUpdate} onToggle={() => toggle("attorneyUpdate")} title="Send Update Template">
                    <AttorneyUpdateSettingsPanel />
                  </SettingsSection>
                </div>
                <div data-testid="attorney-emails-section">
                  <SettingsSection isOpen={openSections.attorneyEmails} onToggle={() => toggle("attorneyEmails")} title="Attorney Emails">
                    <EmailTemplatesPanel initialOpenId={params.get("edit") === "1" ? "EMAIL-attorney-records-request" : null} kind="attorney" />
                  </SettingsSection>
                </div>
              </div>
            </SettingsSection>
            <SettingsSection
              isOpen={openSections.patientEmailTemplates}
              onToggle={() => toggle("patientEmailTemplates")}
              title="Patient Email Templates"
            >
              <EmailTemplatesPanel kind="patient" />
            </SettingsSection>
          </div>
        ) : null}
        {opened ? (
          <section className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] p-4" data-testid="mail-link-opened">
            <h2 className={heading}>Mail App Opens With</h2>
            <dl className="mt-2 grid gap-2 text-sm">
              <div>
                <dt className="font-semibold text-[var(--text-muted)]">To</dt>
                <dd data-testid="opened-to">{opened.to}</dd>
              </div>
              <div>
                <dt className="font-semibold text-[var(--text-muted)]">Subject</dt>
                <dd data-testid="opened-subject">{opened.subject || "(empty)"}</dd>
              </div>
              <div>
                <dt className="font-semibold text-[var(--text-muted)]">Body</dt>
                <dd className="whitespace-pre-wrap" data-testid="opened-body">{opened.body || "(empty)"}</dd>
              </div>
            </dl>
          </section>
        ) : null}
      </div>
    </div>
  );
}

export default function EmailTemplatesPreviewPage() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
