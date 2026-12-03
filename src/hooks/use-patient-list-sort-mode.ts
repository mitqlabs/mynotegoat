"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  DEFAULT_PATIENT_LIST_SORT_MODE,
  PATIENT_LIST_SORT_MODE_KEY,
  parsePatientListSortMode,
  type PatientListSortMode,
} from "@/lib/patient-folder-list-sort";

// Same pattern as the Date arrow sort (use-date-sort-preference): the saved
// choice sits under the "notegoat.sort." prefix, which the cloud key registry
// syncs per user, so it follows the person to their other devices.
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function readSaved(): PatientListSortMode {
  try {
    return parsePatientListSortMode(window.localStorage.getItem(PATIENT_LIST_SORT_MODE_KEY)) ?? DEFAULT_PATIENT_LIST_SORT_MODE;
  } catch {
    return DEFAULT_PATIENT_LIST_SORT_MODE;
  }
}

export function usePatientListSortMode() {
  const mode = useSyncExternalStore(subscribe, readSaved, () => DEFAULT_PATIENT_LIST_SORT_MODE);
  const setMode = useCallback((next: PatientListSortMode) => {
    try {
      window.localStorage.setItem(PATIENT_LIST_SORT_MODE_KEY, next);
    } catch {
      // Storage full or off: the choice just isn't remembered.
    }
    listeners.forEach((notify) => notify());
  }, []);
  return { mode, setMode };
}
