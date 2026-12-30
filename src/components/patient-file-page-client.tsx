"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PatientCaseFile } from "@/components/patient-case-file";
import { PatientFolderRecordPage } from "@/components/patient-folder-live";
import { getPatientById, PATIENTS_STORAGE_KEY } from "@/lib/mock-data";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { onLocalChange } from "@/lib/local-sync";

type PatientFilePageClientProps = {
  patientId: string;
};

export function PatientFilePageClient({ patientId }: PatientFilePageClientProps) {
  const [, setPersonTick] = useState(0);
  useEffect(() => {
    if (!patientFoldersEnabled() || patientId.startsWith("pf-")) return;
    let cancelled = false;
    let stopCloud: (() => void) | undefined;
    const bump = () => setPersonTick((value) => value + 1);
    const stopPatients = onLocalChange(PATIENTS_STORAGE_KEY, bump);
    void import("@/lib/patient-folder-store").then((mod) => {
      if (cancelled) return;
      stopCloud = mod.subscribeFolderCloud(bump);
    });
    void import("@/lib/patient-folder-runtime").then((mod) => {
      if (cancelled) return;
      mod.installFolderPersonOverlay();
      bump();
    });
    return () => {
      cancelled = true;
      stopPatients();
      stopCloud?.();
    };
  }, [patientId]);

  // Folder ids (pf-…) open the person page. A real case id always opens the
  // existing full case file. The folder preview does not replace that page.
  if (patientFoldersEnabled() && patientId.startsWith("pf-")) {
    return <PatientFolderRecordPage folderId={patientId} />;
  }
  const patient = getPatientById(patientId);

  if (!patient) {
    return (
      <div className="panel-card p-5">
        <p className="text-lg font-semibold">Patient Not Found</p>
        <p className="mt-2 text-sm text-[var(--text-muted)]">
          This patient ID is not available in the current import set.
        </p>
        <Link className="mt-3 inline-block font-semibold text-[var(--brand-primary)] underline" href="/patients">
          Return to Patients
        </Link>
      </div>
    );
  }

  // Remount on case change so a pending Date of Injury autosave cannot land
  // on the next related case. Unmount flushes the date onto the case being left.
  return <PatientCaseFile key={patient.id} patient={patient} />;
}
