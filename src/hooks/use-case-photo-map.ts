"use client";

import { useEffect, useMemo, useState } from "react";
import { patientFoldersEnabled } from "@/lib/patient-folder-flag";
import { groupPatientCases } from "@/lib/patient-folders";
import { loadFolderCloud, subscribeFolderCloud } from "@/lib/patient-folder-store";
import { PATIENTS_STORAGE_KEY, patients } from "@/lib/mock-data";
import { onLocalChange } from "@/lib/local-sync";

/**
 * Case id to saved person photo, read from the same place the Patient List
 * reads it. Read only. Empty (and no avatars) when patient folders are off.
 */
export function useCasePhotoMap(): { enabled: boolean; photos: Map<string, string> } {
  const enabled = patientFoldersEnabled();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const bump = () => setTick((value) => value + 1);
    const stopCloud = subscribeFolderCloud(bump);
    const stopPatients = onLocalChange(PATIENTS_STORAGE_KEY, bump);
    return () => {
      stopCloud();
      stopPatients();
    };
  }, [enabled]);
  const photos = useMemo(() => {
    void tick;
    const map = new Map<string, string>();
    if (!enabled) return map;
    try {
      const rows = patients
        .filter((row) => !row.deleted)
        .map((row) => ({ id: row.id, fullName: row.fullName, dob: row.dob, phone: row.phone, address: row.address }));
      const people = loadFolderCloud().people;
      for (const folder of groupPatientCases(rows).folders) {
        const photo = people[folder.id]?.photoDataUrl;
        if (!photo) continue;
        for (const id of folder.caseIds) map.set(id, photo);
      }
    } catch {
      /* a photo that cannot be read just shows initials */
    }
    return map;
  }, [enabled, tick]);
  return { enabled, photos };
}
