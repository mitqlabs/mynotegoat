"use client";

import { activityDate, logActivity } from "@/lib/activity-log";

/**
 * Cloud-first Key Dates hook — PILOT for the new architecture.
 *
 * Pattern this proves out:
 *
 *   - READ comes from cloud (Supabase workspace_kv row). Cached in
 *     memory by React Query for 30 seconds. No localStorage. No
 *     "bootstrap" that pulls everything down on app load and races
 *     with React state init.
 *   - WRITE goes to cloud first. The mutation does a read-modify-
 *     write on the kv row, then updates the local React Query cache
 *     on success. If the cloud write fails, the cache stays at the
 *     last successful state — no optimistic update getting silently
 *     overwritten later.
 *   - REALTIME subscription on the workspace_kv row means a change
 *     made on Device B propagates to Device A's open page within
 *     seconds. The subscription invalidates the cache, which
 *     triggers an automatic refetch. No localStorage drift across
 *     devices because there IS no localStorage.
 *
 * Once this is proven end-to-end on Key Dates (the pilot), the same
 * pattern goes on encounters, appointments, patients, and every
 * other entity that's been losing data.
 *
 * NOTE: workspace_kv stores key dates as a single JSON blob. There's
 * a small theoretical race when two devices write simultaneously
 * (last write wins). For key dates that's acceptable — they're
 * edited rarely. For encounters and appointments (which already have
 * per-record tables), the race doesn't exist because each record is
 * its own row.
 */

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSupabaseBrowserClient, getSessionUser } from "@/lib/supabase-browser";
import { buildWorkspaceIdForUser } from "@/lib/cloud-state";
import { notifyChange } from "@/lib/local-sync";
import {
  createKeyDateId,
  findClosedKeyDateForDate,
  isPendingKeyDate,
  loadKeyDates,
  normalizeKeyDateTime,
  normalizeKeyDates,
  saveKeyDates,
  type KeyDateOfficeStatus,
  type KeyDateRecord,
} from "@/lib/key-dates";

const STORAGE_KEY = "casemate.key-dates.v1";
const QUERY_KEY = ["cloud-key-dates"] as const;

type KeyDateDraft = {
  startDate: string;
  endDate?: string;
  officeStatus: KeyDateOfficeStatus;
  reason: string;
  openStart?: string;
  openEnd?: string;
};

/** Special hours from a draft ("" / invalid → omitted = whole day). */
function draftHours(draft: KeyDateDraft): Pick<KeyDateRecord, "openStart" | "openEnd"> {
  const openStart = normalizeKeyDateTime(draft.openStart);
  const openEnd = normalizeKeyDateTime(draft.openEnd);
  return { ...(openStart ? { openStart } : {}), ...(openEnd ? { openEnd } : {}) };
}

type AddKeyDateResult =
  | { added: true; keyDate: KeyDateRecord }
  | { added: false; reason: string };

type UpdateKeyDateResult =
  | { updated: true; keyDate: KeyDateRecord }
  | { updated: false; reason: string };

function normalizeReason(value: string) {
  return value.trim();
}

async function getActiveWorkspaceId(): Promise<string | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data } = await getSessionUser(supabase);
  const userId = data.user?.id;
  if (!userId) return null;
  // Must match the workspace_id the rest of the app uses:
  // `${userId}:${officeId}` (e.g. "…:main-office"). Returning the BARE
  // user id read/wrote a DIFFERENT workspace_kv row, so every key date
  // saved through the legacy (correct-id) path was invisible here.
  return buildWorkspaceIdForUser(userId, data.user);
}

async function fetchKeyDatesFromCloud(): Promise<KeyDateRecord[]> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return loadKeyDates();
  const workspaceId = await getActiveWorkspaceId();
  if (!workspaceId) return loadKeyDates();

  const { data, error } = await supabase
    .from("workspace_kv")
    .select("value")
    .eq("workspace_id", workspaceId)
    .eq("key", STORAGE_KEY)
    .maybeSingle();

  if (error) {
    throw new Error(`[cloud-key-dates] fetch failed: ${error.message}`);
  }

  return normalizeKeyDates(data?.value);
}

async function writeKeyDatesToCloud(records: KeyDateRecord[]): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    saveKeyDates(normalizeKeyDates(records));
    return;
  }
  const workspaceId = await getActiveWorkspaceId();
  if (!workspaceId) {
    saveKeyDates(normalizeKeyDates(records));
    return;
  }

  const { error } = await supabase
    .from("workspace_kv")
    .upsert(
      { workspace_id: workspaceId, key: STORAGE_KEY, value: records },
      { onConflict: "workspace_id,key" },
    );

  if (error) {
    throw new Error(`[cloud-key-dates] write failed: ${error.message}`);
  }
  mirrorKeyDatesLocally(records);
}

function mirrorKeyDatesLocally(records: KeyDateRecord[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeKeyDates(records)));
    notifyChange(STORAGE_KEY);
  } catch {
    // Quota — the cloud row is the source of truth and rehydrates on boot.
  }
}

const keyDateLabel = (k: { startDate: string; endDate: string; officeStatus: string; reason: string }) =>
  `${activityDate(k.startDate)}${k.endDate && k.endDate !== k.startDate ? ` – ${activityDate(k.endDate)}` : ""} ${k.officeStatus}${k.reason ? ` (${k.reason})` : ""}`;

/**
 * Add several key dates (any status) in ONE cloud read-modify-write, using the
 * same workspace_kv row the Key Dates page reads. For callers outside the
 * Key Dates page (e.g. the New Appointment modal offering to close the
 * office on a federal holiday) that don't want this hook's realtime
 * subscription. Also mirrors the result into the localStorage cache the
 * scheduling modals read (`useKeyDates`), WITHOUT a second cloud write.
 * Callers should invalidate `cloudKeyDatesQueryKey` afterwards.
 */
export async function addKeyDatesToCloud(
  entries: {
    date: string;
    reason: string;
    officeStatus: KeyDateOfficeStatus;
    suggestedOfficeStatus?: "Closed" | "Open";
  }[],
): Promise<KeyDateRecord[]> {
  if (!entries.length) return [];
  const current = await fetchKeyDatesFromCloud();
  const added: KeyDateRecord[] = entries.map((entry) => ({
    id: createKeyDateId(),
    startDate: entry.date,
    endDate: entry.date,
    officeStatus: entry.officeStatus,
    reason: normalizeReason(entry.reason),
    ...(entry.officeStatus === "Pending"
      ? { suggestedOfficeStatus: entry.suggestedOfficeStatus === "Open" ? "Open" : "Closed" }
      : {}),
  }));
  const next = [...current, ...added];
  await writeKeyDatesToCloud(next);
  added.forEach((record) =>
    logActivity({ category: "keyDates", action: "keydate.added", summary: `Added key date ${keyDateLabel(record)}` }),
  );
  return added;
}

/** Single-day CLOSED key dates — see addKeyDatesToCloud. */
export function addClosedKeyDatesToCloud(entries: { date: string; reason: string }[]) {
  return addKeyDatesToCloud(entries.map((entry) => ({ ...entry, officeStatus: "Closed" as const })));
}

/**
 * One full closed day, the same row the Key Dates page writes.
 * Already closed (a full-day Closed row, not a partial-hours day) → no second row.
 */
export async function addClosedDayIfMissing(date: string, reason: string): Promise<"added" | "already"> {
  const current = await fetchKeyDatesFromCloud();
  if (findClosedKeyDateForDate(current, date)) return "already";
  await addClosedKeyDatesToCloud([{ date, reason }]);
  return "added";
}

export const cloudKeyDatesQueryKey = QUERY_KEY;

export function useCloudKeyDates() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchKeyDatesFromCloud,
  });

  // Realtime subscription. When ANY device upserts the workspace_kv
  // row for this key, we invalidate our cache → React Query refetches
  // → the UI shows the latest state without a refresh. This is the
  // mechanism that makes cross-device sync feel automatic.
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let workspaceId: string | null = null;
    let cancelled = false;
    const setupChannel = async () => {
      workspaceId = await getActiveWorkspaceId();
      if (!workspaceId || cancelled) return;
      const channel = supabase
        .channel(`cloud-key-dates:${workspaceId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "workspace_kv",
            filter: `key=eq.${STORAGE_KEY}`,
          },
          (payload) => {
            // payload includes the new/old row. We could optimistically
            // use payload.new.value here, but invalidating is safer —
            // it forces a fresh fetch with the canonical RLS-filtered
            // view of the data.
            void payload;
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
          },
        )
        .subscribe();
      return () => {
        void channel.unsubscribe();
      };
    };
    const cleanupPromise = setupChannel();
    return () => {
      cancelled = true;
      void cleanupPromise.then((cleanup) => cleanup?.());
    };
  }, [queryClient]);

  const addMutation = useMutation({
    mutationFn: async (draft: KeyDateDraft): Promise<AddKeyDateResult> => {
      const startDate = draft.startDate.trim();
      const endDate = (draft.endDate ?? draft.startDate).trim() || startDate;
      const reason = normalizeReason(draft.reason);
      if (!startDate) return { added: false, reason: "Start date is required." };
      if (!endDate) return { added: false, reason: "End date is required." };
      if (endDate < startDate) {
        return { added: false, reason: "End date cannot be before start date." };
      }
      // Read-modify-write. Read the current cloud list, append, write back.
      const current = await fetchKeyDatesFromCloud();
      const newRecord: KeyDateRecord = {
        id: createKeyDateId(),
        startDate,
        endDate,
        officeStatus: draft.officeStatus,
        reason,
        ...draftHours(draft),
      };
      if (newRecord.openStart && newRecord.openEnd && newRecord.openEnd <= newRecord.openStart) {
        return { added: false, reason: "The closing time must be after the opening time." };
      }
      const next = [...current, newRecord];
      await writeKeyDatesToCloud(next);
      logActivity({ category: "keyDates", action: "keydate.added", summary: `Added key date ${keyDateLabel(newRecord)}` });
      return { added: true, keyDate: newRecord };
    },
    onSuccess: (result) => {
      if (result.added) {
        // Pre-populate the cache with what we know is now in cloud so
        // the UI doesn't flash to "empty" while waiting for the
        // realtime invalidation + refetch.
        queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (args: { id: string; draft: KeyDateDraft }): Promise<UpdateKeyDateResult> => {
      const { id, draft } = args;
      const startDate = draft.startDate.trim();
      const endDate = (draft.endDate ?? draft.startDate).trim() || startDate;
      const reason = normalizeReason(draft.reason);
      if (!startDate) return { updated: false, reason: "Start date is required." };
      if (!endDate) return { updated: false, reason: "End date is required." };
      if (endDate < startDate) {
        return { updated: false, reason: "End date cannot be before start date." };
      }
      const current = await fetchKeyDatesFromCloud();
      const before = current.find((entry) => entry.id === id);
      let updated: KeyDateRecord | null = null;
      const next = current.map((entry) => {
        if (entry.id !== id) return entry;
        const { openStart: _s, openEnd: _e, suggestedOfficeStatus: _suggested, ...rest } = entry;
        void _s;
        void _e;
        void _suggested;
        updated = {
          ...rest,
          startDate,
          endDate,
          officeStatus: draft.officeStatus,
          reason,
          ...draftHours(draft),
          ...(draft.officeStatus === "Pending"
            ? { suggestedOfficeStatus: entry.suggestedOfficeStatus === "Open" ? "Open" : "Closed" }
            : {}),
        };
        return updated;
      });
      if (!updated) return { updated: false, reason: "Key date not found." };
      const u = updated as KeyDateRecord;
      if (u.openStart && u.openEnd && u.openEnd <= u.openStart) {
        return { updated: false, reason: "The closing time must be after the opening time." };
      }
      await writeKeyDatesToCloud(next);
      if (before) {
        logActivity({
          category: "keyDates",
          action: "keydate.changed",
          summary: `Changed key date ${keyDateLabel(before)} → ${keyDateLabel(updated)}`,
        });
      }
      return { updated: true, keyDate: updated };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (id: string): Promise<void> => {
      const current = await fetchKeyDatesFromCloud();
      const removed = current.find((entry) => entry.id === id);
      const next = current.filter((entry) => entry.id !== id);
      await writeKeyDatesToCloud(next);
      if (removed) {
        logActivity({ category: "keyDates", action: "keydate.deleted", summary: `Deleted key date ${keyDateLabel(removed)}` });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  return {
    keyDates: query.data ?? [],
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    addKeyDate: (draft: KeyDateDraft): Promise<AddKeyDateResult> => addMutation.mutateAsync(draft),
    updateKeyDate: (id: string, draft: KeyDateDraft): Promise<UpdateKeyDateResult> =>
      updateMutation.mutateAsync({ id, draft }),
    removeKeyDate: (id: string): Promise<void> => removeMutation.mutateAsync(id),
    approvePendingHoliday: async (id: string, officeStatus: "Closed" | "Open"): Promise<UpdateKeyDateResult> => {
      const current = await fetchKeyDatesFromCloud();
      const before = current.find((entry) => entry.id === id);
      if (!before || !isPendingKeyDate(before)) {
        return { updated: false, reason: "Pending holiday not found." };
      }
      return updateMutation.mutateAsync({
        id,
        draft: {
          startDate: before.startDate,
          endDate: before.endDate,
          officeStatus,
          reason: before.reason,
        },
      });
    },
    isSaving: addMutation.isPending || updateMutation.isPending || removeMutation.isPending,
  };
}
