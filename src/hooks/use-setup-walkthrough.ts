"use client";

import { useCallback, useEffect, useState } from "react";
import { notifyChange, onLocalChange } from "@/lib/local-sync";
import { SETUP_WALKTHROUGH_KEY, mergeProgress, normalizeProgress, type WalkthroughProgress } from "@/lib/setup-walkthrough";

export const OPEN_SETUP_WALKTHROUGH_EVENT = "notegoat:open-setup-walkthrough";

export function loadWalkthroughProgress(): WalkthroughProgress {
  if (typeof window === "undefined") return normalizeProgress(null);
  try {
    return normalizeProgress(window.localStorage.getItem(SETUP_WALKTHROUGH_KEY));
  } catch {
    return normalizeProgress(null);
  }
}

/** Saved to the cloud (workspace_kv) every time; this browser keeps a cache. */
export function saveWalkthroughProgress(next: WalkthroughProgress) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SETUP_WALKTHROUGH_KEY, JSON.stringify(next));
  } catch {
    // cache only; the cloud write below is the record
  }
  notifyChange(SETUP_WALKTHROUGH_KEY);
  void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(SETUP_WALKTHROUGH_KEY, "tasks", next));
}

export function useSetupWalkthroughProgress() {
  const [progress, setProgress] = useState<WalkthroughProgress>(() => loadWalkthroughProgress());
  useEffect(() => onLocalChange(SETUP_WALKTHROUGH_KEY, () => setProgress(loadWalkthroughProgress())), []);
  // Built from the saved copy (written synchronously below), so two updates
  // in one click both land.
  const update = useCallback((patch: Partial<WalkthroughProgress>) => {
    const next = normalizeProgress({ ...loadWalkthroughProgress(), ...patch, updatedAt: new Date().toISOString() });
    setProgress(next);
    saveWalkthroughProgress(next);
  }, []);
  return { progress, update };
}

/**
 * Pull the cloud copy (another computer may be further along). Newer wins.
 * Needed because an office with no patients yet skips the boot pull of
 * workspace_kv. Read-only; a failed read keeps this browser's copy.
 */
export async function refreshWalkthroughFromCloud(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const { fetchKvValue } = await import("@/lib/kv-cloud");
    const cloud = await fetchKvValue(SETUP_WALKTHROUGH_KEY);
    if (cloud === null || cloud === undefined) return;
    const local = loadWalkthroughProgress();
    const merged = mergeProgress(local, cloud);
    if (merged === local) return;
    window.localStorage.setItem(SETUP_WALKTHROUGH_KEY, JSON.stringify(merged));
    notifyChange(SETUP_WALKTHROUGH_KEY);
  } catch {
    // keep this browser's copy
  }
}

/** Open the walkthrough from anywhere (the Settings card uses this). */
export function openSetupWalkthrough() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_SETUP_WALKTHROUGH_EVENT));
}
