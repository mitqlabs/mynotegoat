/**
 * Pure merge helpers for encounter notes held in memory by the
 * useEncounterNotes() hook instances on a page. No React, no storage.
 *
 * Why this exists: the local cache only keeps a pruned slice of the notes
 * (recent / small), so a hook instance may legitimately hold notes that the
 * cache does NOT list. Those must never be treated as "deleted". A note is
 * only removed when something explicitly deleted it — recorded here.
 */
import type { EncounterNoteRecord } from "@/lib/encounter-notes";
import { isUnverifiedEmptyNote, noteTextIsEmpty } from "@/lib/encounter-note-load-state";

/** Ids deleted on this page since load (explicit user deletes, realtime
 *  DELETE events). Shared by every hook instance on the page. */
const deletedEncounterIds = new Set<string>();

export function markEncounterDeleted(id: string): void {
  deletedEncounterIds.add(id);
}

/** Call when a note id is intentionally brought back (restore). */
export function unmarkEncounterDeleted(id: string): void {
  deletedEncounterIds.delete(id);
}

export function isEncounterDeleted(id: string): boolean {
  return deletedEncounterIds.has(id);
}

/** Test helper. */
export function __resetDeletedEncounterIdsForTest(): void {
  deletedEncounterIds.clear();
}

const ts = (iso: string) => Date.parse(iso) || 0;
const isHydrated = (n: EncounterNoteRecord) => n.soapHydrated !== false;

/**
 * Merge an incoming copy of a note onto an existing in-memory copy while
 * respecting summary-only (`soapHydrated === false`) vs hydrated copies:
 *  - Summary over hydrated at the SAME `updatedAt` -> keep hydrated SOAP/macroRuns!
 *  - Summary over hydrated when summary is STRICTLY NEWER -> take summary
 *    (`soapHydrated: false`) to invalidate stale local SOAP so next open re-fetches!
 *  - Hydrated over summary when hydrated is AT LEAST AS NEW -> upgrade to hydrated!
 *  - Same hydration kind -> take incoming only when strictly newer.
 */
export function mergeIncomingNote(
  existing: EncounterNoteRecord,
  incoming: EncounterNoteRecord,
): EncounterNoteRecord {
  const curHydrated = isHydrated(existing);
  const incHydrated = isHydrated(incoming);
  const curTime = ts(existing.updatedAt);
  const incTime = ts(incoming.updatedAt);

  if (curHydrated && !incHydrated) {
    // Incoming summary is strictly newer -> invalidate stale local SOAP.
    if (incTime > curTime) return incoming;
    // Equal or older summary -> preserve existing hydrated SOAP & macroRuns.
    return existing;
  }

  if (!curHydrated && incHydrated) {
    // Incoming hydrated copy upgrades a summary at the same or newer timestamp.
    if (incTime >= curTime) return incoming;
    return existing;
  }

  // Both hydrated or both summary-only: strictly newer wins.
  return incTime > curTime ? incoming : existing;
}

/** Keep, per id, whichever copy wins under `mergeIncomingNote`. Records only
 *  in `incoming` are added. Records only in `local` are KEPT — the local cache
 *  is a pruned subset, so absence from it does not mean deleted — except
 *  ids explicitly deleted on this page (`isDeleted`), which are removed. */
export function mergeNewerById(
  local: EncounterNoteRecord[],
  incoming: EncounterNoteRecord[],
  _now = Date.now(),
  isDeleted: (id: string) => boolean = isEncounterDeleted,
): EncounterNoteRecord[] {
  void _now;
  const incomingById = new Map<string, EncounterNoteRecord>();
  for (const inc of incoming) if (!incomingById.has(inc.id)) incomingById.set(inc.id, inc);
  const emitted = new Set<string>();
  const out: EncounterNoteRecord[] = [];
  // Local first (keeps order, so "nothing changed" returns the same array).
  for (const cur of local) {
    if (emitted.has(cur.id) || isDeleted(cur.id)) continue;
    emitted.add(cur.id);
    const inc = incomingById.get(cur.id);
    out.push(inc ? mergeIncomingNote(cur, inc) : cur);
  }
  for (const inc of incomingById.values()) {
    if (emitted.has(inc.id) || isDeleted(inc.id)) continue;
    emitted.add(inc.id);
    out.push(inc);
  }
  if (out.length === local.length && out.every((n, i) => n === local[i])) return local;
  return out;
}

/** Combine a patient's hydrated notes fetched straight from the cloud with the
 *  in-memory list. Upgrades summary-only (`soapHydrated === false`) rows at
 *  the same or newer timestamp, while keeping strictly newer in-memory edits.
 *  Notes deleted on this page never come back from a stale cloud snapshot.
 *  Returns `inMemory` itself (same reference) when the cloud adds nothing. */
export function mergePatientCloudNotes(
  inMemory: EncounterNoteRecord[],
  cloudForPatient: EncounterNoteRecord[],
  patientId: string,
  isDeleted: (id: string) => boolean = isEncounterDeleted,
): EncounterNoteRecord[] {
  if (cloudForPatient.length === 0) return inMemory;
  const memById = new Map(inMemory.map((n) => [n.id, n]));
  const replace = new Map<string, EncounterNoteRecord>();
  const added = new Map<string, EncounterNoteRecord>();
  for (const c of cloudForPatient) {
    if (c.patientId !== patientId || isDeleted(c.id)) continue;
    const mem = memById.get(c.id);
    if (!mem) {
      added.set(c.id, c);
    } else {
      const winner = mergeIncomingNote(mem, c);
      if (winner !== mem) replace.set(c.id, winner);
    }
  }
  if (replace.size === 0 && added.size === 0) return inMemory;
  const merged = inMemory.map((n) => replace.get(n.id) ?? n);
  return [...merged, ...added.values()].sort((l, r) => ts(r.updatedAt) - ts(l.updatedAt));
}

/**
 * Merge full rows that were just read from the cloud for a patient.
 * Unlike a display snapshot, this read is authoritative: a summary-only copy
 * receives the stored text even if its metadata carries a newer local time,
 * and an empty copy this tab never loaded is replaced by the stored note.
 */
export function mergeFreshPatientCloudNotes(
  inMemory: EncounterNoteRecord[],
  cloudForPatient: EncounterNoteRecord[],
  patientId: string,
  isDeleted: (id: string) => boolean = isEncounterDeleted,
  loadedBefore?: ReadonlySet<string>,
): EncounterNoteRecord[] {
  const base = mergePatientCloudNotes(inMemory, cloudForPatient, patientId, isDeleted);
  const cloudById = new Map(
    cloudForPatient
      .filter((c) => c.patientId === patientId && !isDeleted(c.id) && isHydrated(c))
      .map((c) => [c.id, c]),
  );
  let changed = false;
  const next = base.map((n) => {
    const c = cloudById.get(n.id);
    if (!c || n.patientId !== patientId) return n;
    if (!isHydrated(n)) {
      changed = true;
      // The summary is newer: keep its metadata, take the stored text.
      return { ...n, soap: c.soap, macroRuns: c.macroRuns, soapHydrated: true };
    }
    const wasUnverified = loadedBefore
      ? !loadedBefore.has(n.id) && noteTextIsEmpty(n)
      : isUnverifiedEmptyNote(n);
    if (wasUnverified && !noteTextIsEmpty(c)) {
      changed = true;
      return c;
    }
    return n;
  });
  return changed ? next : base;
}
