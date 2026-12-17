"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { flushPendingSignIn, logAccessEvent } from "@/lib/activity-log";
import { chartPatientIdFromPath } from "@/lib/activity-access-events";

/**
 * Mounted once in the portal layout. Writes a "Signed In" entry when a
 * sign-in is waiting to be recorded, and one "Viewed Chart" entry each time
 * a patient chart (/patients/pf-<id> or /patients/<id>) is opened. Re-renders
 * and tab focus don't change the path, and repeats within 10 minutes are
 * skipped by the dedupe in logAccessEvent.
 */
export function ActivityAccessTracker() {
  const pathname = usePathname();

  useEffect(() => {
    flushPendingSignIn();
  }, [pathname]);

  useEffect(() => {
    const patientId = chartPatientIdFromPath(pathname);
    if (!patientId) return;
    void logAccessEvent("chart.viewed", { patientId });
  }, [pathname]);

  return null;
}
