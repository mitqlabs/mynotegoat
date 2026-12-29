"use client";
import { appendInlineToLastBlock } from "@/lib/macro-inline";
import {
  collapseMirroredHtml,
  MACRO_RUN_PRUNE_GRACE_MS,
  macroRunIdInHtml,
  markMacroRunSeen,
  reconcileMacroRuns,
  type MacroRunPresence,
} from "@/lib/macro-run-list";
import { getSessionUser } from "@/lib/supabase-browser";
import { loadBillingMacroLibrary } from "@/lib/billing-macros";
import { loadPriceSchedules, priceForMacroOptionCharge } from "@/lib/price-schedules";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createEncounterChargeId,
  createEncounterDiagnosisId,
  createEncounterId,
  createEncounterMacroRunId,
  dehydrateNoteToSummary,
  encounterNoteFingerprint,
  forceSaveAllEncountersToCloud,
  isEncounterNoteLoaded,
  markEncounterNoteLoaded,
  encounterSections,
  getNowUsDate,
  isNoteSoapHydrated,
  loadEncounterNoteRecords,
  loadEncounterNotesFromCloud,
  mergeHydratedEncounterNotesIntoCache,
  saveEncounterNoteRecords,
  saveEncounterNoteToCloudNow,
  findNotesWithUnsavedSignedState,
  forgetCloudCopy,
  type EncounterChargeEntry,
  type EncounterMacroRunRecord,
  type EncounterDiagnosisEntry,
  type EncounterNoteRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { getActiveWorkspaceIdSync, registerWorkspaceCacheClearListener } from "@/lib/workspace-storage";
import { isUnverifiedEmptyNote, noteTextIsEmpty } from "@/lib/encounter-note-load-state";
import {
  formatMacroAnswerValue,
  renderMacroPromptSpan,
  type MacroLinkedCharge,
  type MacroTemplate,
} from "@/lib/macro-templates";
import { notifyChange, onLocalChange } from "@/lib/local-sync";
import {
  appointmentToCheckInAfterDelete,
  appointmentToCheckInForOpenNote,
  findNoteForTypeChange,
} from "@/lib/encounter-link";
import { applyCheckInIfCheckedOut, loadScheduleAppointments } from "@/lib/schedule-appointments";
import {
  isEncounterDeleted,
  markEncounterDeleted,
  mergeFreshPatientCloudNotes,
  mergeNewerById,
  unmarkEncounterDeleted,
} from "@/lib/encounter-merge";
import { logActivity } from "@/lib/activity-log";

const SYNC_KEY = "casemate.encounter-notes.v1";

// Coalesce concurrent on-demand per-patient hydration requests across hook instances.
const patientHydrationInFlight = new Map<string, Promise<EncounterNoteRecord[] | null>>();

// Lets a patient read detect realtime changes that arrived while it was in flight.
let realtimeSequence = 0;
let allRealtimeSequence = 0;
const realtimeSequenceByPatient = new Map<string, number>();
const hydrationStartedAt = new WeakMap<Promise<EncounterNoteRecord[] | null>, number>();

function noteRealtimeChange(patientId: string): void {
  realtimeSequence++;
  if (patientId) realtimeSequenceByPatient.set(patientId, realtimeSequence);
  else allRealtimeSequence = realtimeSequence;
}

function latestRealtimeChangeForPatient(patientId: string): number {
  return Math.max(allRealtimeSequence, realtimeSequenceByPatient.get(patientId) ?? 0);
}

// One stored-row read per note, shared by every hook instance on the page.
const realtimeNoteRefetches = new Map<string, Promise<EncounterNoteRecord[] | null>>();

function refetchRealtimeNote(id: string): Promise<EncounterNoteRecord[] | null> {
  const running = realtimeNoteRefetches.get(id);
  if (running) return running;
  const promise = (async () => {
    const { fetchEncounterNotesByIds } = await import("@/lib/encounter-notes-cloud");
    let rows: EncounterNoteRecord[] | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = realtimeSequence;
      rows = await fetchEncounterNotesByIds([id]);
      if (!rows || started === realtimeSequence) break;
    }
    return rows;
  })().finally(() => {
    realtimeNoteRefetches.delete(id);
  });
  realtimeNoteRefetches.set(id, promise);
  return promise;
}
registerWorkspaceCacheClearListener(() => {
  patientHydrationInFlight.clear();
  realtimeNoteRefetches.clear();
  realtimeSequenceByPatient.clear();
});

/** Set a linked Checked Out appointment back to Check In via the normal
 *  schedule save (localStorage + Supabase). Used when a note is deleted,
 *  created, opened, or reopened. Does not touch Canceled or No Show. */
function checkInLinkedAppointment(
  note: {
    id: string;
    patientId: string;
    patientName?: string;
    encounterDate: string;
    appointmentType: string;
    appointmentId?: string;
  },
  remainingNotes?: Array<{
    id: string;
    patientId: string;
    encounterDate: string;
    appointmentType: string;
    appointmentId?: string;
  }>,
) {
  const appointments = loadScheduleAppointments();
  const appt = remainingNotes
    ? appointmentToCheckInAfterDelete(note, remainingNotes, appointments)
    : appointmentToCheckInForOpenNote(note, appointments);
  if (!appt) return;
  if (applyCheckInIfCheckedOut(appt.id)) {
    logActivity({
      category: "appointments",
      action: "appointment.status",
      summary: `${note.encounterDate} ${note.appointmentType}: Check Out → Check In`,
      patientId: note.patientId,
      patientName: note.patientName,
      details: { appointmentId: appt.id, from: "Check Out", to: "Check In" },
    });
  }
}


type NewEncounterDraft = {
  patientId: string;
  patientName: string;
  provider: string;
  appointmentType: string;
  encounterDate?: string;
  /** Optional id of the appointment this encounter is being created
   *  from. Stored on the record so the patient-page table can keep
   *  the appointment ↔ encounter link intact even if the appointment
   *  date / type later drifts. */
  appointmentId?: string;
};

type UpdateEncounterPatch = Partial<
  Pick<
    EncounterNoteRecord,
    "provider" | "appointmentType" | "encounterDate" | "patientName" | "appointmentId"
  >
>;

function nowIso() {
  return new Date().toISOString();
}

/**
 * Which macro-run ids have actually appeared in note HTML, and when a
 * previously-seen id went missing (cut/paste grace). Module-level so it
 * survives individual setSoapSection calls. A run that was never in the
 * HTML is not given grace — see src/lib/macro-run-list.ts.
 */
const macroRunPresence: MacroRunPresence = {
  seen: new Set<string>(),
  missingSince: new Map<string, number>(),
};

/**
 * Per-encounter recheck timer. setSoapSection's grace logic only
 * re-evaluates when the user types again. If the user select-alls
 * the Plan section, hits delete, and walks away, runs stay marked
 * as "missing within grace" forever — never pruned, charges never
 * dropped. This timer fires a no-op upsertEncounter after the
 * grace window expires so the prune logic re-runs against the
 * current state without requiring another keystroke.
 *
 * Keyed by encounterId. A subsequent edit that re-marks runs as
 * missing resets the timer (clearTimeout + new setTimeout) so a
 * burst of edits doesn't fire N stale rechecks.
 */
const macroRunPruneRecheckTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Block-cleanup helpers moved to src/lib/soap-html-normalize.ts so the
// normalizer can be reused at READ time too — Previous Subjective
// preview, SOAP print export, narrative report — not just at write
// time. Old encounters were saved before the inline-content wrapping
// fix landed; running their stored HTML through normalizeEditorBlocks
// on render fixes the "Shoulder: Left glued onto Lumbar's line"
// without us touching storage.
import { normalizeEditorBlocks } from "@/lib/soap-html-normalize";
import { normalizeObjectiveExamHeadingSpacing } from "@/lib/objective-exam-spacing";

/**
 * Rewrite a single macro prompt span inside an HTML string. Used when we
 * programmatically clear an option pick (e.g. via removeCharge unpick) so
 * the rendered SOAP and the run's stored generatedText both reflect the
 * new answer value without a full template re-render.
 *
 * Matches the exact attribute shape emitted by `renderMacroPromptSpan` and
 * replaces with a freshly rendered span for the same run+prompt. If no
 * matching span is found, returns the input unchanged.
 */
function replacePromptSpan(
  html: string,
  runId: string,
  promptId: string,
  newValue: string,
): string {
  // Escape regex metacharacters in ids (they're usually safe, but be
  // defensive — underscores and hyphens are fine, but future id formats
  // could include dots or plus signs).
  const safeRun = runId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const safePrompt = promptId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<span class="macro-prompt" contenteditable="false" data-macro-run-id="${safeRun}" data-prompt-id="${safePrompt}">[\\s\\S]*?</span>`,
    "g",
  );
  if (!pattern.test(html)) return html;
  return html.replace(pattern, renderMacroPromptSpan(runId, promptId, newValue));
}

// Pure merge helpers live in lib/encounter-merge (testable without React).
export { mergeNewerById };

export function useEncounterNotes() {
  const [encounters, setEncounters] = useState<EncounterNoteRecord[]>(() =>
    loadEncounterNoteRecords(),
  );

  // Counter: skip reloads triggered by our own writes.  Each write
  // increments; each notification decrements.  Only reload from LS
  // when counter hits 0 (meaning a DIFFERENT hook instance wrote).
  const selfWriteCountRef = useRef(0);
  // Read-only mirror used ONLY to describe a change in the Activity Log.
  // Nothing in the save path reads this.
  const encountersForLogRef = useRef(encounters);
  encountersForLogRef.current = encounters;

  // Merge lightweight cloud encounter summaries into state (omits soap &
  // macro_runs). Preserves any already-hydrated local SOAP when updatedAt
  // matches, and invalidates stale hydrated SOAP when the cloud copy is newer.
  useEffect(() => {
    void loadEncounterNotesFromCloud().then((cloud) => {
      if (!cloud || cloud.length === 0) return;
      setEncounters((local) => mergeNewerById(local, cloud));
    });
  }, []);

  // Listen for changes made by other hook instances on this page
  useEffect(() => {
    return onLocalChange(SYNC_KEY, () => {
      if (selfWriteCountRef.current > 0) {
        selfWriteCountRef.current--;
        return;
      }
      // Merge instead of replace: another hook instance may have written
      // an older snapshot that doesn't include edits this instance hasn't
      // flushed yet. Replacing wholesale wiped in-progress typing until
      // our own debounced commit put it back ("text vanishes, reappears").
      const stored = loadEncounterNoteRecords();
      setEncounters((local) => mergeNewerById(local, stored));
    });
  }, []);

  // ── Realtime subscription on encounter_notes table ──
  //
  // PAYLOAD-BASED UPDATES. Earlier today the handler did a full
  // refetch of every encounter from cloud on every event. With
  // 1000+ encounters at ~5KB each, that's a 5MB pull per save —
  // multiplied by debounced typing it added up to Chrome OOM
  // tab crashes ("Aw Snap!") and Supabase Disk IO exhaustion
  // (auth.getUser → "Failed to fetch" pills cascade).
  //
  // Now we use the row data Supabase already includes in the
  // realtime payload (`payload.new` for INSERT/UPDATE,
  // `payload.old` for DELETE). Zero refetches. Per event we
  // mutate one record in React state.
  //
  // Edge cases handled:
  //   - Self-write echo: realtime broadcasts our own updates back
  //     to us. The merge-by-updatedAt logic preserves local edits
  //     when we already have a newer copy than what came back.
  //   - DELETE events: remove the matching id from state, but
  //     gracefully skip if the row wasn't in state to begin with.
  //   - Missing payload: if Supabase ever delivers an event with
  //     neither old nor new (shouldn't happen but be defensive),
  //     we just ignore it instead of refetching everything.
  //
  // Requires Supabase Realtime to be enabled on this table — see
  // supabase/workspace_kv_realtime.sql for the one-time setup.
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    const setupChannel = async () => {
      const { getSupabaseBrowserClient } = await import("@/lib/supabase-browser");
      const supabase = getSupabaseBrowserClient();
      if (!supabase) return;
      const { data: userData } = await getSessionUser(supabase);
      const workspaceId = userData.user?.id;
      if (!workspaceId || cancelled) return;
      const channel = supabase
        .channel(`encounter-notes-realtime:${workspaceId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "encounter_notes",
          },
          (payload) => {
            if (cancelled) return;
            // DELETE: drop the id from local state.
            if (payload.eventType === "DELETE") {
              const oldId = (payload.old as { id?: string } | undefined)?.id;
              if (!oldId) return;
              markEncounterDeleted(oldId);
              setEncounters((local) => {
                const idx = local.findIndex((n) => n.id === oldId);
                if (idx < 0) return local;
                const next = [...local];
                next.splice(idx, 1);
                return next;
              });
              return;
            }
            // INSERT / UPDATE: use the row data Supabase already
            // included. Normalize it through the same shaping that
            // a SELECT goes through so the field types match.
            void import("@/lib/encounter-notes-cloud").then(
              ({ realtimePayloadToNoteUpdate, applyRealtimeNoteUpdate, mergeRealtimeNoteUpdate }) => {
                if (cancelled) return;
                const update = realtimePayloadToNoteUpdate(payload.new);
                if (!update) return;
                const activeWorkspace = getActiveWorkspaceIdSync();
                noteRealtimeChange(update.note.patientId);

                const before = encountersForLogRef.current.find((n) => n.id === update.note.id);
                if (before && before.patientId !== update.note.patientId) noteRealtimeChange(before.patientId);
                setEncounters((local) => {
                  const idx = local.findIndex((n) => n.id === update.note.id);
                  // A payload without soap / macro_runs (unchanged large columns
                  // are left out of UPDATE events) never means "empty note":
                  // keep the local text and hydration state.
                  if (idx < 0) {
                    // Net-new encounter (created on another device).
                    const inserted = mergeRealtimeNoteUpdate(undefined, update);
                    if (!inserted) return local;
                    if (isNoteSoapHydrated(inserted) && !update.partial && update.missing.length === 0) {
                      markEncounterNoteLoaded(inserted.id);
                    }
                    return [...local, inserted];
                  }
                  // Merge respecting hydration: a full realtime payload upgrades
                  // a summary-only row even at the same updatedAt, while a newer
                  // local mid-edit copy is preserved.
                  const existing = local[idx];
                  const winner = applyRealtimeNoteUpdate(existing, update);
                  if (
                    !update.partial &&
                    isNoteSoapHydrated(winner) &&
                    ((winner.soap === update.note.soap && winner.macroRuns === update.note.macroRuns) ||
                      encounterNoteFingerprint(winner) === encounterNoteFingerprint(update.note))
                  ) {
                    markEncounterNoteLoaded(winner.id);
                  }
                  if (winner === existing) return local;
                  const next = [...local];
                  next[idx] = winner;
                  return next;
                });

                // Content changed in a partial event. If this tab can't assemble
                // the complete note from its own copy, read just that one row.
                const carriesContent = !update.missing.includes("soap") || !update.missing.includes("macro_runs");
                if (
                  update.partial &&
                  (carriesContent || (before && isUnverifiedEmptyNote(before))) &&
                  (!before || !isNoteSoapHydrated(before) || isUnverifiedEmptyNote(before))
                ) {
                  const id = update.note.id;
                  void refetchRealtimeNote(id).then((rows) => {
                    if (cancelled || !rows || isEncounterDeleted(id)) return;
                    if (getActiveWorkspaceIdSync() !== activeWorkspace) return;
                    const full = rows.find((row) => row.id === id);
                    if (!full) return;
                    setEncounters((local) => {
                      const idx = local.findIndex((n) => n.id === id);
                      if (idx < 0 || isEncounterDeleted(id)) return local;
                      const existing = local[idx];
                      const mergedRows = mergeFreshPatientCloudNotes([existing], [full], full.patientId);
                      const winner = mergedRows.find((n) => n.id === id) ?? existing;
                      // Patient merge: take the full stored row for its new patient.
                      const resolved = existing.patientId !== full.patientId
                        ? ((Date.parse(full.updatedAt) || 0) >= (Date.parse(existing.updatedAt) || 0) ? full : existing)
                        : winner;
                      if (
                        isNoteSoapHydrated(resolved) &&
                        (resolved === full ||
                          (resolved.soap === full.soap && resolved.macroRuns === full.macroRuns) ||
                          encounterNoteFingerprint(resolved) === encounterNoteFingerprint(full))
                      ) {
                        markEncounterNoteLoaded(id);
                      }
                      if (resolved === existing) return local;
                      const next = [...local];
                      next[idx] = resolved;
                      return next;
                    });
                  }).catch((err) => {
                    console.warn("[use-encounter-notes] could not load the stored note after a partial update", err);
                  });
                }
              },
            );
          },
        )
        .subscribe();
      cleanup = () => {
        void channel.unsubscribe();
      };
    };
    void setupChannel();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  // Debounced persistence. Before this change, every keystroke in a SOAP
  // editor triggered saveEncounterNoteRecords, which:
  //   - JSON.stringify'd the full encounter-notes blob (up to 1.25 MB)
  //   - ran pruneForLocalStorage (multiple extra serializations)
  //   - called localStorage.setItem (which the storage-sync interceptor
  //     captured and queued a full-workspace cloud push behind)
  //   - kicked off a dual-write to the encounter-notes cloud table
  // Doing all that on every keypress is what pegged the fan and crashed
  // Chrome during long editing sessions. The per-keystroke crash-safety
  // net (draft-recovery.writeDraft) is cheap and still runs inline inside
  // the editor's onInput handler — that's what survives if Chrome dies
  // in the debounce window. The "committed" encounter-notes.v1 blob only
  // needs to be refreshed after the user pauses typing.
  const pendingRecordsRef = useRef<EncounterNoteRecord[] | null>(null);
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingNow = useCallback(() => {
    if (commitTimerRef.current) {
      clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    const pending = pendingRecordsRef.current;
    if (!pending) return;
    pendingRecordsRef.current = null;
    saveEncounterNoteRecords(pending);
    selfWriteCountRef.current++;
    notifyChange(SYNC_KEY);
  }, []);

  // Stable refs to the flush + pending state. The beforeunload /
  // pagehide / visibilitychange listeners below reference these via
  // ref so we can use `[]` deps on the effect — per sanity-check rule,
  // listener-registering effects MUST have stable deps or refs only,
  // otherwise listeners can accumulate on every render.
  const flushRef = useRef(flushPendingNow);
  flushRef.current = flushPendingNow;

  useEffect(() => {
    const flush = () => flushRef.current();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      // Final flush on unmount so a route change doesn't lose pending edits.
      flush();
      window.removeEventListener("beforeunload", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const updateRecords = useCallback((updater: (current: EncounterNoteRecord[]) => EncounterNoteRecord[]) => {
    setEncounters((current) => {
      const next = updater(current);
      // React state updates immediately so typing stays responsive and the
      // UI reflects the newest input. Persistence gets debounced so the
      // heavy work (prune + stringify + dual-write) runs once per ~700ms
      // of quiet instead of once per keystroke.
      pendingRecordsRef.current = next;
      if (commitTimerRef.current) {
        clearTimeout(commitTimerRef.current);
      }
      // Tight debounce (250ms) — long enough to coalesce rapid keystrokes
      // and avoid hammering the cloud table mid-burst, short enough that
      // a Safari OOM-reload that fires before the timer is the rare edge
      // case rather than the norm. The previous 700ms window was losing
      // user data when the tab was killed by the OS before the flush ran.
      commitTimerRef.current = setTimeout(() => {
        flushPendingNow();
      }, 250);
      return next;
    });
  }, [flushPendingNow]);

  /**
   * On-demand per-patient hydration: fetch full `soap` + `macro_runs` for ONE
   * patient from Supabase, merge into React state + cache, and enforce the
   * 10-patient LRU cap (dehydrating the oldest non-dirty patient back to
   * summary-only). Coalesces concurrent calls for the same patientId.
   */
  const hydratePatientNotes = useCallback(
    async (patientId: string): Promise<EncounterNoteRecord[] | null> => {
      const pid = patientId.trim();
      if (!pid) return [];
      let rows: EncounterNoteRecord[] | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        let req = patientHydrationInFlight.get(pid);
        if (!req) {
          req = (async () => {
            const { fetchEncounterNotesForPatient } = await import("@/lib/encounter-notes-cloud");
            return fetchEncounterNotesForPatient(pid);
          })().finally(() => {
            patientHydrationInFlight.delete(pid);
          });
          hydrationStartedAt.set(req, realtimeSequence);
          patientHydrationInFlight.set(pid, req);
        }
        rows = await req;
        if (!rows) return null;
        // A realtime change arrived while this read was in flight: read again
        // so opening the patient shows the stored text, not an older copy.
        if (latestRealtimeChangeForPatient(pid) <= (hydrationStartedAt.get(req) ?? 0)) break;
      }
      if (!rows) return null;
      const loadedBefore = new Set(rows.filter((row) => isEncounterNoteLoaded(row.id)).map((row) => row.id));
      const { evictedPatientIds } = mergeHydratedEncounterNotesIntoCache(rows, pid);
      const evictedSet = evictedPatientIds.length > 0 ? new Set(evictedPatientIds) : null;
      const fetched = rows;
      setEncounters((local) => {
        let next = mergeFreshPatientCloudNotes(local, fetched, pid, isEncounterDeleted, loadedBefore);
        if (evictedSet) {
          let dehydratedAny = false;
          const mapped = next.map((rec) => {
            if (evictedSet.has(rec.patientId) && isNoteSoapHydrated(rec)) {
              dehydratedAny = true;
              return dehydrateNoteToSummary(rec);
            }
            return rec;
          });
          if (dehydratedAny) next = mapped;
        }
        return next;
      });
      return rows;
    },
    [],
  );

  const upsertEncounter = useCallback(
    (encounterId: string, updater: (current: EncounterNoteRecord) => EncounterNoteRecord) => {
      updateRecords((current) =>
        current.map((entry) => {
          if (entry.id !== encounterId) {
            return entry;
          }
          if (!isNoteSoapHydrated(entry)) {
            console.warn(
              `[use-encounter-notes] BLOCKED edit on unhydrated summary note (${encounterId}). Wait for patient notes to load.`,
            );
            return entry;
          }
          // Only an edit that starts from text proves this tab held the note.
          // Signing or editing a leftover empty copy must not mark it loaded.
          if (!noteTextIsEmpty(entry)) markEncounterNoteLoaded(entry.id);
          const next = updater(entry);
          return {
            ...next,
            updatedAt: nowIso(),
          };
        }),
      );
    },
    [updateRecords],
  );

  const createEncounter = useCallback(
    (draft: NewEncounterDraft) => {
      const patientId = draft.patientId.trim();
      const patientName = draft.patientName.trim();
      const provider = draft.provider.trim();
      const appointmentType = draft.appointmentType.trim();
      const encounterDate = (draft.encounterDate ?? "").trim() || getNowUsDate();

      if (!patientId || !patientName || !provider || !appointmentType || !encounterDate) {
        return null;
      }

      // ── Duplicate guard ──
      // If an encounter already exists for this patient + date + type,
      // return its id instead of creating a duplicate.
      let existingId: string | null = null;
      setEncounters((current) => {
        const existing = current.find(
          (e) =>
            e.patientId === patientId &&
            e.encounterDate === encounterDate &&
            e.appointmentType.toLowerCase() === appointmentType.toLowerCase(),
        );
        if (existing) {
          existingId = existing.id;
        }
        return current; // no mutation — just a read
      });
      if (existingId) {
        const existing = encountersForLogRef.current.find((entry) => entry.id === existingId);
        if (existing && !existing.signed) {
          checkInLinkedAppointment({
            id: existing.id,
            patientId: existing.patientId,
            patientName: existing.patientName,
            encounterDate: existing.encounterDate,
            appointmentType: existing.appointmentType,
            appointmentId: existing.appointmentId ?? draft.appointmentId?.trim(),
          });
        }
        return existingId;
      }

      const timestamp = nowIso();
      const newId = createEncounterId();
      // Created in this tab: its (empty) text is the real text.
      markEncounterNoteLoaded(newId);
      const newRecord: EncounterNoteRecord = {
        id: newId,
        patientId,
        patientName,
        provider,
        appointmentType,
        encounterDate,
        startTime: "",
        appointmentId: draft.appointmentId?.trim() || undefined,
        soap: {
          subjective: "",
          objective: "",
          assessment: "",
          plan: "",
        },
        macroRuns: [],
        diagnoses: [],
        charges: [],
        signed: false,
        signedAt: "",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      updateRecords((current) => {
        // Double-check inside updater (fresh state) to prevent race conditions
        const alreadyExists = current.find(
          (e) =>
            e.patientId === patientId &&
            e.encounterDate === encounterDate &&
            e.appointmentType.toLowerCase() === appointmentType.toLowerCase(),
        );
        if (alreadyExists) {
          existingId = alreadyExists.id;
          return current; // no mutation
        }
        return [newRecord, ...current];
      });
      // Force the debounced commit to run NOW so the encounter is
      // durable in localStorage before the caller navigates / writes
      // drafts. We previously tried to bypass updateRecords entirely
      // and read straight from localStorage, but that read returned
      // the pruned 90-day subset — encounters that were only in
      // React state (loaded from the cloud table) were missing from
      // it, and saving the truncated list back made the cloud diff
      // mark them as deletes. That WIPED real encounters from the
      // cloud table. Reverting that path and instead just flushing
      // the pending debounce keeps React state as the source of
      // truth (which always includes the cloud-loaded ones).
      flushPendingNow();
      logActivity({
        category: "notes",
        action: "note.created",
        summary: `Created ${appointmentType} note for ${encounterDate}`,
        patientId,
        patientName,
        details: { encounterId: newId },
      });
      if (!existingId) {
        checkInLinkedAppointment({
          id: newId,
          patientId,
          patientName,
          encounterDate,
          appointmentType,
          appointmentId: draft.appointmentId?.trim() || undefined,
        });
      }
      return existingId ?? newId;
    },
    [updateRecords, flushPendingNow],
  );

  const updateEncounter = useCallback(
    (encounterId: string, patch: UpdateEncounterPatch) => {
      const existing = encountersForLogRef.current.find((e) => e.id === encounterId);
      if (existing && !isNoteSoapHydrated(existing)) {
        const stamp = nowIso();
        updateRecords((current) =>
          current.map((entry) =>
            entry.id === encounterId ? { ...entry, ...patch, updatedAt: stamp } : entry,
          ),
        );
        const colPatch: {
          provider?: string;
          appointment_type?: string;
          encounter_date?: string;
          patient_name?: string;
          updated_at_record: string;
        } = { updated_at_record: stamp };
        if (patch.provider !== undefined) colPatch.provider = patch.provider;
        if (patch.appointmentType !== undefined) colPatch.appointment_type = patch.appointmentType;
        if (patch.encounterDate !== undefined) colPatch.encounter_date = patch.encounterDate;
        if (patch.patientName !== undefined) colPatch.patient_name = patch.patientName;
        void import("@/lib/encounter-notes-cloud").then(({ updateEncounterMetadataInTable }) =>
          updateEncounterMetadataInTable(encounterId, colPatch).catch((err) => {
            console.error(`[use-encounter-notes] cloud metadata update(${encounterId}) failed:`, err);
          }),
        );
        return;
      }
      upsertEncounter(encounterId, (current) => ({
        ...current,
        ...patch,
      }));
    },
    [updateRecords, upsertEncounter],
  );

  /**
   * An appointment's type was just changed: make its note follow, so the
   * note never keeps the old type ("Office Visit" note under a "New Patient"
   * appointment). Finds the note by saved appointmentId, else same patient +
   * date + the OLD type, never guessing between several. A note that isn't in
   * this page's (pruned) list is fetched from the cloud first, then saved
   * with the new type like any other edit. Returns true if a note was updated.
   */
  const syncEncounterTypeForAppointment = useCallback(
    async (
      appointment: { id: string; patientId: string; date: string },
      beforeType: string,
      afterType: string,
    ): Promise<boolean> => {
      const nextType = afterType.trim();
      if (!nextType || nextType.toLowerCase() === beforeType.trim().toLowerCase()) return false;
      const inMemory = findNoteForTypeChange(
        encountersForLogRef.current.filter((n) => n.patientId === appointment.patientId),
        appointment,
        beforeType,
      );
      if (inMemory) {
        if (!isNoteSoapHydrated(inMemory)) {
          const stamp = nowIso();
          updateRecords((current) =>
            current.map((e) =>
              e.id === inMemory.id ? { ...e, appointmentType: nextType, updatedAt: stamp } : e,
            ),
          );
          try {
            const { updateEncounterMetadataInTable } = await import("@/lib/encounter-notes-cloud");
            await updateEncounterMetadataInTable(inMemory.id, {
              appointment_type: nextType,
              updated_at_record: stamp,
            });
          } catch {
            // Best-effort; local state updated.
          }
          return true;
        }
        upsertEncounter(inMemory.id, (current) => ({ ...current, appointmentType: nextType }));
        return true;
      }
      try {
        const { fetchEncounterNotesForPatient } = await import("@/lib/encounter-notes-cloud");
        const rows = await fetchEncounterNotesForPatient(appointment.patientId);
        if (!rows) return false;
        const found = findNoteForTypeChange(
          rows.filter((n) => !isEncounterDeleted(n.id)),
          appointment,
          beforeType,
        );
        if (!found) return false;
        markEncounterNoteLoaded(found.id);
        const stamped = { ...found, appointmentType: nextType, updatedAt: nowIso() };
        updateRecords((current) =>
          current.some((e) => e.id === found.id)
            ? current.map((e) => (e.id === found.id ? { ...e, appointmentType: nextType, updatedAt: stamped.updatedAt } : e))
            : [...current, stamped],
        );
        return true;
      } catch {
        return false;
      }
    },
    [updateRecords, upsertEncounter],
  );

  /**
   * Apply the macro-prune grace check to a given encounter state for
   * a specific section and the HTML value of that section. Pure-ish
   * helper: returns the next encounter state with runs/charges
   * pruned and tracks newly-missing runs in the module-level grace
   * map. Used both by setSoapSection (on every typing event) AND by
   * the delayed recheck timer (to fire the prune even when the
   * user has stopped typing).
   *
   * Returns whether ANY run for this section is currently marked as
   * "newly missing" so the caller can schedule a recheck.
   */
  const applyMacroPruneCheck = useCallback(
    (current: EncounterNoteRecord, section: EncounterSection, sectionHtml: string) => {
      const reconciled = reconcileMacroRuns({
        runs: current.macroRuns,
        encounterId: current.id,
        section,
        sectionHtml,
        presence: macroRunPresence,
        now: Date.now(),
      });
      let nextCharges = current.charges;
      if (reconciled.runs.length !== current.macroRuns.length) {
        const liveRunIds = new Set(reconciled.runs.map((run) => run.id));
        nextCharges = current.charges.filter((charge) =>
          charge.linkedMacroRunId ? liveRunIds.has(charge.linkedMacroRunId) : true,
        );
      }
      return { nextRuns: reconciled.runs, nextCharges, anyMissing: reconciled.anyMissing };
    },
    [],
  );

  const setSoapSection = useCallback(
    (encounterId: string, section: EncounterSection, value: string) => {
      const sectionValue = collapseMirroredHtml(value);
      upsertEncounter(encounterId, (current) => {
        // MacroRun pruning with grace period.
        //
        // When a macroRun's data-macro-run-id span is no longer in the
        // HTML we want to prune it (so the linked CPT charge gets
        // removed too) — BUT not instantly. CMD X + CMD V (cut then
        // paste to reorder a pill) temporarily removes the span from
        // the DOM for a few hundred ms before it returns. Eager
        // pruning on the cut keystroke killed the run before the
        // paste arrived; then the pasted pill landed back in the HTML
        // but the run was gone, so the charge didn't come back and
        // clicking the pill no longer opened the picker.
        //
        // Grace window: we keep the run in state for up to
        // PRUNE_GRACE_MS even when its id isn't in the current HTML.
        // Each call either sets a "first missing at" timestamp, clears
        // it when the id reappears, or commits the prune once the
        // window elapses. The timestamp lives in a module-level Map
        // so it survives individual setSoapSection invocations.
        const { nextRuns, nextCharges, anyMissing } = applyMacroPruneCheck(
          current,
          section,
          sectionValue,
        );

        // Schedule a delayed recheck when any run is currently inside
        // its grace window. Without this, "select all + delete and
        // walk away" never gets re-evaluated — the user comes back
        // hours later and the charges are still there because no
        // subsequent typing triggered the prune. The recheck fires
        // shortly after grace expires, re-runs the same prune logic
        // against the CURRENT state, and drops the runs/charges.
        if (anyMissing) {
          const existingTimer = macroRunPruneRecheckTimers.get(current.id);
          if (existingTimer) clearTimeout(existingTimer);
          const encounterId = current.id;
          const timer = setTimeout(() => {
            macroRunPruneRecheckTimers.delete(encounterId);
            upsertEncounter(encounterId, (latest) => {
              const sectionHtml = latest.soap[section] ?? "";
              const recheck = applyMacroPruneCheck(latest, section, sectionHtml);
              if (
                recheck.nextRuns.length === latest.macroRuns.length &&
                recheck.nextCharges.length === latest.charges.length
              ) {
                // No-op recheck — nothing to prune, don't churn state.
                return latest;
              }
              return {
                ...latest,
                macroRuns: recheck.nextRuns,
                charges: recheck.nextCharges,
              };
            });
          }, MACRO_RUN_PRUNE_GRACE_MS + 250);
          macroRunPruneRecheckTimers.set(current.id, timer);
        }

        return {
          ...current,
          soap: {
            ...current.soap,
            [section]: sectionValue,
          },
          macroRuns: nextRuns,
          charges: nextCharges,
        };
      });
    },
    [upsertEncounter, applyMacroPruneCheck],
  );

  const addMacroRun = useCallback(
    (
      encounterId: string,
      input: Omit<EncounterMacroRunRecord, "id" | "createdAt" | "updatedAt"> & { id?: string },
    ) => {
      let createdId: string | null = null;
      upsertEncounter(encounterId, (current) => {
        const timestamp = nowIso();
        createdId = input.id ?? createEncounterMacroRunId();
        if (!createdId) return current;
        if (current.macroRuns.some((run) => run.id === createdId)) return current;
        // The section HTML is updated in the same turn, before this add.
        // An extra call whose id never landed in the note must not become a chip.
        const sectionHtml = current.soap[input.section] ?? "";
        if (!macroRunIdInHtml(sectionHtml, createdId)) return current;
        markMacroRunSeen(macroRunPresence, current.id, createdId);
        return {
          ...current,
          macroRuns: [
            ...current.macroRuns,
            {
              id: createdId,
              section: input.section,
              macroId: input.macroId,
              macroName: input.macroName,
              body: input.body,
              answers: { ...input.answers },
              generatedText: input.generatedText,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
        };
      });
      return createdId;
    },
    [upsertEncounter],
  );

  const updateMacroRun = useCallback(
    (
      encounterId: string,
      macroRunId: string,
      patch: Partial<Pick<EncounterMacroRunRecord, "answers" | "generatedText">>,
    ) => {
      upsertEncounter(encounterId, (current) => ({
        ...current,
        macroRuns: current.macroRuns.map((entry) => {
          if (entry.id !== macroRunId) {
            return entry;
          }
          return {
            ...entry,
            answers: patch.answers ? { ...patch.answers } : entry.answers,
            generatedText: patch.generatedText ?? entry.generatedText,
            updatedAt: nowIso(),
          };
        }),
      }));
    },
    [upsertEncounter],
  );

  const removeMacroRun = useCallback(
    (encounterId: string, macroRunId: string) => {
      upsertEncounter(encounterId, (current) => ({
        ...current,
        macroRuns: current.macroRuns.filter((entry) => entry.id !== macroRunId),
      }));
    },
    [upsertEncounter],
  );

  const appendSoapSection = useCallback(
    (encounterId: string, section: EncounterSection, snippet: string, options?: { inlineWithPrevious?: boolean; secondRegionDecompression?: boolean }) => {
      const trimmedSnippet = normalizeEditorBlocks(snippet);
      if (!trimmedSnippet) {
        return;
      }
      upsertEncounter(encounterId, (current) => {
        const existing = normalizeEditorBlocks(current.soap[section]);
        // Append the snippet directly after existing content — NO blank
        // separator paragraph. Both sides are normalized into block
        // elements, so the block boundary already gives a single clean
        // line break; adding <p><br></p> was inserting an unwanted empty
        // "enter" paragraph before every stacked macro.
        // `inlineWithPrevious` (chained decompression regions) continues the last
        // paragraph one space after its text instead of starting a new line.
        const chained = existing && options?.inlineWithPrevious ? appendInlineToLastBlock(existing, trimmedSnippet, { unwrapBlockquotes: options?.secondRegionDecompression }) : null;
        const composed = chained ?? (existing ? `${existing}${trimmedSnippet}` : trimmedSnippet);
        const nextText = collapseMirroredHtml(normalizeEditorBlocks(composed));
        return {
          ...current,
          soap: {
            ...current.soap,
            [section]:
              section === "objective" ? normalizeObjectiveExamHeadingSpacing(nextText) : nextText,
          },
        };
      });
    },
    [upsertEncounter],
  );

  const addDiagnosis = useCallback(
    (encounterId: string, input: Omit<EncounterDiagnosisEntry, "id">) => {
      const code = input.code.trim().toUpperCase();
      const description = input.description.trim();
      const source = input.source.trim() || "Manual";
      if (!code || !description) {
        return false;
      }
      let added = false;
      upsertEncounter(encounterId, (current) => {
        const duplicate = current.diagnoses.some(
          (entry) =>
            entry.code.toLowerCase() === code.toLowerCase() &&
            entry.description.toLowerCase() === description.toLowerCase(),
        );
        if (duplicate) {
          return current;
        }
        added = true;
        return {
          ...current,
          diagnoses: [
            ...current.diagnoses,
            {
              id: createEncounterDiagnosisId(),
              code,
              description,
              source,
            },
          ],
        };
      });
      return added;
    },
    [upsertEncounter],
  );

  const addDiagnosesBulk = useCallback(
    (encounterId: string, items: Array<Omit<EncounterDiagnosisEntry, "id">>) => {
      if (!items.length) {
        return 0;
      }
      let addedCount = 0;
      upsertEncounter(encounterId, (current) => {
        const nextDiagnoses = [...current.diagnoses];
        items.forEach((item) => {
          const code = item.code.trim().toUpperCase();
          const description = item.description.trim();
          const source = item.source.trim() || "Bundle";
          if (!code || !description) {
            return;
          }
          const duplicate = nextDiagnoses.some(
            (entry) =>
              entry.code.toLowerCase() === code.toLowerCase() &&
              entry.description.toLowerCase() === description.toLowerCase(),
          );
          if (duplicate) {
            return;
          }
          addedCount += 1;
          nextDiagnoses.push({
            id: createEncounterDiagnosisId(),
            code,
            description,
            source,
          });
        });
        return {
          ...current,
          diagnoses: nextDiagnoses,
        };
      });
      return addedCount;
    },
    [upsertEncounter],
  );

  const removeDiagnosis = useCallback(
    (encounterId: string, diagnosisId: string) => {
      upsertEncounter(encounterId, (current) => ({
        ...current,
        diagnoses: current.diagnoses.filter((entry) => entry.id !== diagnosisId),
      }));
    },
    [upsertEncounter],
  );

  /**
   * Add a charge. Returns "added" | "bumped" | "duplicate" | false.
   * - "added": new charge added
   * - "bumped": existing charge found, units increased
   * - "duplicate": existing charge found but caller should confirm
   * - false: invalid input
   *
   * Pass `bumpIfDuplicate: true` to auto-bump units on duplicates.
   */
  const addCharge = useCallback(
    (encounterId: string, input: Omit<EncounterChargeEntry, "id">, options?: { bumpIfDuplicate?: boolean }): "added" | "bumped" | "duplicate" | false => {
      const name = input.name.trim();
      const procedureCode = input.procedureCode.trim().toUpperCase();
      if (!name || !procedureCode) {
        return false;
      }
      let result: "added" | "bumped" | "duplicate" = "added";
      const unitsToAdd = Math.max(1, Math.round(Number(input.units) || 1));
      upsertEncounter(encounterId, (current) => {
        const existing = current.charges.find(
          (c) => c.procedureCode.toUpperCase() === procedureCode,
        );
        if (existing) {
          if (options?.bumpIfDuplicate) {
            result = "bumped";
            return {
              ...current,
              charges: current.charges.map((c) =>
                c.id === existing.id ? { ...c, units: c.units + unitsToAdd } : c,
              ),
            };
          }
          result = "duplicate";
          return current; // no change — let caller decide
        }
        result = "added";
        return {
          ...current,
          charges: [
            ...current.charges,
            {
              id: createEncounterChargeId(),
              treatmentMacroId: input.treatmentMacroId,
              name,
              procedureCode,
              unitPrice: Math.max(0, Number(input.unitPrice) || 0),
              units: unitsToAdd,
            },
          ],
        };
      });
      return result;
    },
    [upsertEncounter],
  );

  /**
   * Add multiple charges in a single atomic state update (no race conditions).
   * Skips any input whose CPT already exists on the encounter so SALT +
   * reconcile can't create duplicate rows.
   */
  const addChargesBulk = useCallback(
    (encounterId: string, inputs: Omit<EncounterChargeEntry, "id">[]) => {
      const valid = inputs
        .map((input) => {
          const name = input.name.trim();
          const procedureCode = input.procedureCode.trim().toUpperCase();
          if (!name || !procedureCode) return null;
          return {
            id: createEncounterChargeId(),
            treatmentMacroId: input.treatmentMacroId,
            name,
            procedureCode,
            unitPrice: Math.max(0, Number(input.unitPrice) || 0),
            units: Math.max(1, Math.round(Number(input.units) || 1)),
          };
        })
        .filter((c): c is NonNullable<typeof c> => c !== null) as EncounterChargeEntry[];
      if (valid.length === 0) return 0;
      let addedCount = 0;
      upsertEncounter(encounterId, (current) => {
        // Build a set of CPTs already on the encounter so we skip duplicates.
        const existingCodes = new Set(
          current.charges.map((c) => c.procedureCode.toUpperCase()),
        );
        const toAdd: EncounterChargeEntry[] = [];
        for (const entry of valid) {
          if (existingCodes.has(entry.procedureCode)) continue;
          existingCodes.add(entry.procedureCode); // also dedup within batch
          toAdd.push(entry);
        }
        addedCount = toAdd.length;
        if (toAdd.length === 0) return current;
        return {
          ...current,
          charges: [...current.charges, ...toAdd],
        };
      });
      return addedCount;
    },
    [upsertEncounter],
  );

  const updateCharge = useCallback(
    (encounterId: string, chargeId: string, patch: Partial<Omit<EncounterChargeEntry, "id">>) => {
      upsertEncounter(encounterId, (current) => ({
        ...current,
        charges: current.charges.map((entry) => {
          if (entry.id !== chargeId) {
            return entry;
          }
          return {
            ...entry,
            ...patch,
            name: patch.name === undefined ? entry.name : patch.name.trim(),
            procedureCode:
              patch.procedureCode === undefined ? entry.procedureCode : patch.procedureCode.trim().toUpperCase(),
            units: patch.units === undefined ? entry.units : Math.max(1, Math.round(Number(patch.units) || 1)),
            unitPrice:
              patch.unitPrice === undefined ? entry.unitPrice : Math.max(0, Number(patch.unitPrice) || 0),
          };
        }),
      }));
    },
    [upsertEncounter],
  );

  /**
   * Remove a charge row. If the charge was auto-added by the option-linked
   * pipeline (has `linkedMacroRunId`), also unpick every matching option
   * across every macro run on this encounter — identified by CPT match.
   *
   * This keeps SOAP and billing in sync: if the user removes "LLLT" from
   * billing, the "Treatments Performed:" question no longer claims LLLT
   * was done, so the next reconciliation won't re-add it.
   *
   * Dedup note: several regions may all pick the same CPT (Head + Cervical
   * both picking LLLT). Since the dedup keeps only one charge row, removing
   * that one row unpicks the option in every region that contributed it.
   * That is intentional — the user is saying "I didn't do this at all."
   *
   * If macroLibraryById isn't provided we fall back to the old behavior
   * (remove charge only, no unpick). Callers that want SOAP/billing sync
   * should pass it.
   */
  const removeCharge = useCallback(
    (
      encounterId: string,
      chargeId: string,
      macroLibraryById?: Map<string, MacroTemplate>,
    ) => {
      upsertEncounter(encounterId, (current) => {
        const target = current.charges.find((c) => c.id === chargeId);
        if (!target) return current;

        const filteredCharges = current.charges.filter((c) => c.id !== chargeId);

        // Fast path: no unpick logic needed.
        if (!target.linkedMacroRunId || !macroLibraryById) {
          return { ...current, charges: filteredCharges };
        }

        const targetCode = target.procedureCode.toUpperCase();
        // Collect the (runId, questionId, newValueStr) tuples we need to
        // rewrite in the SOAP section HTML so the visible prompt span
        // matches the new answer. Without this, the SOAP would keep
        // showing the old pick text until the user re-opens the picker.
        const soapRewrites: Array<{
          runId: string;
          questionId: string;
          newValue: string;
        }> = [];

        const updatedRuns = current.macroRuns.map((run) => {
          const macro = macroLibraryById.get(run.macroId);
          if (!macro) return run;
          let touched = false;
          const nextAnswers: typeof run.answers = { ...run.answers };
          let nextGeneratedText = run.generatedText;
          for (const question of macro.questions) {
            if (!question.linksCharges || !question.optionCharges) continue;
            const answer = run.answers[question.id];
            if (answer === undefined) continue;
            const isMultiCandidate = Array.isArray(answer);
            const picks = isMultiCandidate ? answer : [answer];
            const nextPicks = picks.filter((pick) => {
              const link = question.optionCharges?.[pick];
              return !link || link.procedureCode.toUpperCase() !== targetCode;
            });
            if (nextPicks.length !== picks.length) {
              touched = true;
              const nextAnswer = isMultiCandidate
                ? nextPicks
                : nextPicks[0] ?? "";
              nextAnswers[question.id] = nextAnswer;
              const newValueStr = formatMacroAnswerValue(nextAnswer);
              // Rewrite the prompt span inside the run's own generatedText
              // so re-salting or prompt-level editing starts from the
              // correct baseline.
              nextGeneratedText = replacePromptSpan(
                nextGeneratedText,
                run.id,
                question.id,
                newValueStr,
              );
              soapRewrites.push({
                runId: run.id,
                questionId: question.id,
                newValue: newValueStr,
              });
            }
          }
          return touched
            ? { ...run, answers: nextAnswers, generatedText: nextGeneratedText }
            : run;
        });

        // Apply the same prompt-span rewrites to every SOAP section so the
        // rendered HTML matches the new picks.
        let nextSoap = current.soap;
        if (soapRewrites.length > 0) {
          nextSoap = { ...current.soap };
          for (const section of encounterSections) {
            let sectionText = nextSoap[section];
            for (const rewrite of soapRewrites) {
              sectionText = replacePromptSpan(
                sectionText,
                rewrite.runId,
                rewrite.questionId,
                rewrite.newValue,
              );
            }
            nextSoap[section] = sectionText;
          }
        }

        return {
          ...current,
          charges: filteredCharges,
          macroRuns: updatedRuns,
          soap: nextSoap,
        };
      });
    },
    [upsertEncounter],
  );

  const moveCharge = useCallback(
    (encounterId: string, chargeId: string, direction: "up" | "down") => {
      upsertEncounter(encounterId, (current) => {
        const charges = [...current.charges];
        const idx = charges.findIndex((e) => e.id === chargeId);
        if (idx < 0) return current;
        const swapIdx = direction === "up" ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= charges.length) return current;
        [charges[idx], charges[swapIdx]] = [charges[swapIdx], charges[idx]];
        return { ...current, charges };
      });
    },
    [upsertEncounter],
  );

  /**
   * Reconcile option-linked encounter charges against the current macro-run
   * answers. Call this after:
   *  - adding or editing a macro run (answers changed)
   *  - removing a macro run
   *  - SALT'ing SOAP macro runs from a prior encounter
   *
   * Logic (runs atomically inside a single upsertEncounter):
   *  1. Build the "expected" set of (procedureCode → MacroLinkedCharge)
   *     from every picked answer in every macro run in this encounter.
   *  2. For each expected code:
   *       - If a charge already exists with that code: adopt it by
   *         setting linkedMacroRunId. Leave name/price/units alone so
   *         any manual edits the user made survive.
   *       - Else: insert a new charge with units=1 and the link flag set.
   *  3. Drop any charge that has linkedMacroRunId set but whose code is
   *     no longer expected — that's a picked-and-then-unpicked option.
   *
   * Charges with NO linkedMacroRunId and NO matching expected code are
   * user-owned; the reconciler never removes them.
   *
   * Returns a summary of what changed so the caller can surface a
   * message in the UI.
   */
  const reconcileLinkedCharges = useCallback(
    (
      encounterId: string,
      macroLibraryById: Map<string, MacroTemplate>,
    ): { added: string[]; removed: string[] } => {
      const changed = { added: [] as string[], removed: [] as string[] };
      upsertEncounter(encounterId, (current) => {
        const expected = new Map<
          string,
          { link: MacroLinkedCharge; firstRunId: string }
        >();
        for (const run of current.macroRuns) {
          const macro = macroLibraryById.get(run.macroId);
          if (!macro) continue;
          for (const question of macro.questions) {
            // Respect the question-level opt-in flag. If the user turned
            // `linksCharges` off, ignore any stale optionCharges data so
            // their encounter charges aren't silently mutated.
            if (!question.linksCharges) continue;
            if (!question.optionCharges) continue;
            const answer = run.answers[question.id];
            const picks = Array.isArray(answer) ? answer : answer ? [answer] : [];
            for (const pick of picks) {
              const link = question.optionCharges[pick];
              if (!link?.procedureCode || !link?.name) continue;
              const code = link.procedureCode.toUpperCase();
              if (!expected.has(code)) {
                expected.set(code, {
                  link: { ...link, procedureCode: code },
                  firstRunId: run.id,
                });
              }
            }
          }
        }

        const nextCharges: EncounterChargeEntry[] = [];
        const adopted = new Set<string>();
        // Track all CPTs already emitted so we never produce duplicate rows.
        // This is the safety net for any code path that inadvertently added
        // the same CPT twice (e.g. addChargesBulk running right after
        // reconcile in the same render cycle).
        const emittedCodes = new Set<string>();
        for (const charge of current.charges) {
          const code = charge.procedureCode.toUpperCase();
          const match = expected.get(code);
          if (match) {
            if (adopted.has(code)) {
              // Duplicate CPT row — drop the extra. This happens when
              // auto-salt charges runs after auto-salt SOAP reconcile added
              // the same CPT in the same render cycle.
              continue;
            }
            adopted.add(code);
            emittedCodes.add(code);
            // Adopt if not already linked. Preserve user-edited name/price/units.
            if (!charge.linkedMacroRunId) {
              nextCharges.push({ ...charge, linkedMacroRunId: match.firstRunId });
            } else {
              nextCharges.push(charge);
            }
            continue;
          }
          if (charge.linkedMacroRunId) {
            // Was previously linked; no longer expected → remove.
            changed.removed.push(charge.name);
            continue;
          }
          // User-owned manual / billing-macro charge — keep untouched,
          // but skip if we already have a row with this CPT.
          if (emittedCodes.has(code)) continue;
          emittedCodes.add(code);
          nextCharges.push(charge);
        }

        // New macro-option charges are priced for THIS visit's date of
        // service when the office has Price Schedules; otherwise the price
        // saved on the macro option is used, exactly as before.
        const priceSchedules = expected.size > 0 ? loadPriceSchedules() : null;
        const priceLibrary = priceSchedules && priceSchedules.schedules.length > 0 ? loadBillingMacroLibrary() : null;
        for (const [code, { link, firstRunId }] of expected) {
          if (adopted.has(code)) continue;
          const linkPrice = Math.max(0, Number(link.unitPrice) || 0);
          nextCharges.push({
            id: createEncounterChargeId(),
            linkedMacroRunId: firstRunId,
            name: link.name,
            procedureCode: code,
            unitPrice:
              priceSchedules && priceLibrary
                ? priceForMacroOptionCharge(code, current.encounterDate, linkPrice, priceLibrary, priceSchedules)
                : linkPrice,
            units: 1,
          });
          changed.added.push(link.name);
        }

        if (changed.added.length === 0 && changed.removed.length === 0) {
          // Check for adoption-only changes (newly tagged linkedMacroRunId).
          const adoptionChanged = nextCharges.some((c, i) => {
            const prev = current.charges[i];
            return prev && c.linkedMacroRunId !== prev.linkedMacroRunId;
          });
          if (!adoptionChanged) return current;
        }

        return { ...current, charges: nextCharges };
      });
      return changed;
    },
    [upsertEncounter],
  );

  const setSigned = useCallback(
    (encounterId: string, signed: boolean) => {
      const note = encountersForLogRef.current.find((entry) => entry.id === encounterId);
      if (note && note.signed !== signed) {
        logActivity({
          category: "notes",
          action: signed ? "note.closed" : "note.reopened",
          summary: `${signed ? "Closed" : "Reopened"} ${note.appointmentType} note for ${note.encounterDate}`,
          patientId: note.patientId,
          patientName: note.patientName,
          details: { encounterId },
        });
      }
      if (note && !isNoteSoapHydrated(note)) {
        const stamp = nowIso();
        const signedAt = signed ? stamp : "";
        updateRecords((current) =>
          current.map((entry) =>
            entry.id === encounterId ? { ...entry, signed, signedAt, updatedAt: stamp } : entry,
          ),
        );
        void import("@/lib/encounter-notes-cloud").then(({ updateEncounterSignedInTable }) =>
          updateEncounterSignedInTable(encounterId, signed, signedAt, stamp).catch((err) => {
            console.error(`[use-encounter-notes] cloud signed update(${encounterId}) failed:`, err);
          }),
        );
      } else {
        upsertEncounter(encounterId, (current) => ({
          ...current,
          signed,
          signedAt: signed ? nowIso() : "",
        }));
      }
      if (!signed) {
        const latest = encountersForLogRef.current.find((entry) => entry.id === encounterId) ?? note;
        if (latest) checkInLinkedAppointment(latest);
      }
    },
    [upsertEncounter],
  );

  /**
   * Close (or reopen) a note AND wait until the cloud really has it.
   * The plain setSigned only updates local state and lets autosave push it
   * later; that's fine for typing but not for "Close + Check Out", which
   * must not check the patient out on a close the cloud never received.
   * Steps: update local state → write this exact version → read it back →
   * re-send once if the cloud still disagrees.
   */
  const setSignedAndConfirm = useCallback(
    async (
      encounterId: string,
      signed: boolean,
      /** A copy to use when this hook hasn't loaded the note (e.g. the patient
       *  page's straight-from-cloud list). */
      fallback?: EncounterNoteRecord,
    ): Promise<{ ok: boolean; error?: string }> => {
      const inState = encountersForLogRef.current.find((entry) => entry.id === encounterId);
      const current = inState ?? (fallback && fallback.id === encounterId ? fallback : undefined);
      if (!current) return { ok: false, error: "That note isn't loaded on this page." };
      if (current.signed !== signed) {
        logActivity({
          category: "notes",
          action: signed ? "note.closed" : "note.reopened",
          summary: `${signed ? "Closed" : "Reopened"} ${current.appointmentType} note for ${current.encounterDate}`,
          patientId: current.patientId,
          patientName: current.patientName,
          details: { encounterId },
        });
      }
      const stamp = nowIso();
      const signedAt = signed ? stamp : "";
      const next: EncounterNoteRecord = { ...current, signed, signedAt, updatedAt: stamp };
      updateRecords((records) =>
        records.some((entry) => entry.id === encounterId)
          ? records.map((entry) =>
              entry.id === encounterId ? { ...entry, signed, signedAt, updatedAt: stamp } : entry,
            )
          : [...records, next],
      );
      const withTimeout = (p: Promise<boolean>) =>
        Promise.race([p, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000))]);
      // On failure, put the note back the way it was (with a newer stamp, so
      // the revert supersedes any retry of the change still queued). The
      // caller then leaves the appointment alone, so note and appointment
      // stay in step instead of drifting apart.
      const revert = () => {
        const revertStamp = nowIso();
        updateRecords((records) =>
          records.map((entry) =>
            entry.id === encounterId
              ? { ...entry, signed: current.signed, signedAt: current.signedAt, updatedAt: revertStamp }
              : entry,
          ),
        );
      };
      // If the note is summary-only (e.g. closing from Appointments page without
      // opening the chart), use a targeted column-only SQL update so we NEVER
      // touch `soap` or `macro_runs` in Postgres.
      const pushSigned = async (target: EncounterNoteRecord): Promise<boolean> => {
        if (isNoteSoapHydrated(target)) {
          return saveEncounterNoteToCloudNow(target);
        }
        try {
          const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
          if (!isCloudEntityEnabled("encounterNotes")) return true;
          const { updateEncounterSignedInTable } = await import("@/lib/encounter-notes-cloud");
          await updateEncounterSignedInTable(target.id, target.signed, target.signedAt, target.updatedAt);
          return true;
        } catch {
          return false;
        }
      };

      // A transient failure (network blip, auth lock) gets two quick retries
      // before we give up; the queue also keeps retrying in the background.
      let saved = false;
      for (let attempt = 0; attempt < 3 && !saved; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1500));
        saved = await withTimeout(pushSigned(next));
      }
      if (!saved) {
        revert();
        return {
          ok: false,
          error: "The cloud didn't confirm the change (check the connection).",
        };
      }
      const mismatched = await findNotesWithUnsavedSignedState([{ id: encounterId, signed }]);
      if (mismatched && mismatched.length > 0) {
        forgetCloudCopy(encounterId);
        const latest = encountersForLogRef.current.find((entry) => entry.id === encounterId);
        const resend: EncounterNoteRecord = { ...(latest ?? next), signed, signedAt, updatedAt: nowIso() };
        const resent = await withTimeout(pushSigned(resend));
        const again = resent ? await findNotesWithUnsavedSignedState([{ id: encounterId, signed }]) : null;
        if (!resent || (again && again.length > 0)) {
          revert();
          return { ok: false, error: "The cloud still shows the old note status after a retry." };
        }
      }
      if (!signed) checkInLinkedAppointment(next);
      return { ok: true };
    },
    [updateRecords],
  );

  /**
   * Re-send notes to the cloud from this page's current copies (used when a
   * read-back shows the cloud is missing a change). Returns how many landed.
   */
  const resaveEncountersToCloud = useCallback(async (encounterIds: string[]): Promise<number> => {
    let ok = 0;
    for (const id of encounterIds) {
      const latest = encountersForLogRef.current.find((entry) => entry.id === id);
      if (!latest) continue;
      forgetCloudCopy(id);
      if (await saveEncounterNoteToCloudNow(latest)) ok++;
    }
    return ok;
  }, []);

  /**
   * Write whole encounter records (replace by id, add if missing) and push
   * each straight to the cloud table. Used by the G.O.A.T. duplicate merge
   * (kept encounter) and its restore (re-creating removed encounters).
   */
  const putEncounterRecords = useCallback(
    (records: EncounterNoteRecord[]) => {
      const at = nowIso();
      const stamped = records.map((r) => ({ ...r, updatedAt: at }));
      const ids = new Set(stamped.map((r) => r.id));
      // A restore intentionally brings back ids that were deleted earlier.
      for (const id of ids) unmarkEncounterDeleted(id);
      updateRecords((current) => [...current.map((e) => stamped.find((r) => r.id === e.id) ?? e), ...stamped.filter((r) => !current.some((e) => e.id === r.id))]);
      for (const r of stamped) {
        forgetCloudCopy(r.id);
        void saveEncounterNoteToCloudNow(r);
      }
      return ids.size;
    },
    [updateRecords],
  );

  const deleteEncounter = useCallback(
    (encounterId: string) => {
      const note = encountersForLogRef.current.find((entry) => entry.id === encounterId);
      if (note) {
        logActivity({
          category: "notes",
          action: "note.deleted",
          summary: `Deleted ${note.signed ? "closed " : ""}${note.appointmentType} note for ${note.encounterDate}${
            note.charges.length ? ` (${note.charges.length} charge${note.charges.length === 1 ? "" : "s"})` : ""
          }`,
          patientId: note.patientId,
          patientName: note.patientName,
          details: { encounterId },
        });
      }
      // Record the delete BEFORE removing it, so other hook instances on this
      // page drop it too (they now keep notes that merely aren't in the
      // local cache) and a stale cloud snapshot can't bring it back.
      markEncounterDeleted(encounterId);
      const remaining = encountersForLogRef.current.filter((entry) => entry.id !== encounterId);
      updateRecords((current) => current.filter((entry) => entry.id !== encounterId));
      if (note) checkInLinkedAppointment(note, remaining);
      // The auto-delete diff inside dualWriteEncounterNotesToCloud was
      // removed because it was wiping rows that were merely missing from
      // a pruned localStorage cache. User-initiated deletes go through
      // this explicit cloud-delete instead so the row actually leaves
      // the encounter_notes table.
      void import("@/lib/encounter-notes-cloud").then(
        ({ deleteEncounterNoteFromTable }) =>
          deleteEncounterNoteFromTable(encounterId).catch((err) => {
            console.error(
              `[use-encounter-notes] cloud delete(${encounterId}) failed:`,
              err,
            );
          }),
      );
    },
    [updateRecords],
  );

  const encountersByNewest = useMemo(
    () =>
      [...encounters].sort((left, right) => {
        const leftUpdated = Date.parse(left.updatedAt);
        const rightUpdated = Date.parse(right.updatedAt);
        return (Number.isFinite(rightUpdated) ? rightUpdated : 0) - (Number.isFinite(leftUpdated) ? leftUpdated : 0);
      }),
    [encounters],
  );

  /** Force-save encounters to localStorage + cloud. If patientId is given, only saves that patient's encounters. */
  const forceSaveAll = useCallback(async (patientId?: string): Promise<{ ok: boolean; count: number; error?: string }> => {
    const toSave = patientId ? encounters.filter((e) => e.patientId === patientId) : encounters;
    return forceSaveAllEncountersToCloud(toSave);
  }, [encounters]);

  return {
    encounters,
    encountersByNewest,
    createEncounter,
    updateEncounter,
    setSoapSection,
    addMacroRun,
    updateMacroRun,
    removeMacroRun,
    appendSoapSection,
    addDiagnosis,
    addDiagnosesBulk,
    removeDiagnosis,
    addCharge,
    addChargesBulk,
    updateCharge,
    removeCharge,
    moveCharge,
    reconcileLinkedCharges,
    setSigned,
    setSignedAndConfirm,
    resaveEncountersToCloud,
    deleteEncounter,
    putEncounterRecords,
    syncEncounterTypeForAppointment,
    forceSaveAll,
    hydratePatientNotes,
  };
}
