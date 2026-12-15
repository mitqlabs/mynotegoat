"use client";

/**
 * Cloud-backed Auto-Notes: the rules (workspace_kv casemate.auto-notes.v1,
 * namespace "tasks") and fireAutoNote(), which writes the notes through the
 * same Notes log save path as a typed note (casemate.case-note-entries.v1,
 * merged with the cloud copy first). localStorage is only the cache.
 */
import {
  AUTO_NOTE_AUTHOR,
  AUTO_NOTES_KEY,
  buildAutoNote,
  getDefaultAutoNoteSettings,
  isAutoNoteOn,
  normalizeAutoNoteSettings,
  type AutoNoteEventInput,
  type AutoNoteSettings,
} from "@/lib/auto-notes";
import {
  CASE_NOTE_ENTRIES_KEY,
  addEntry,
  loadCaseNoteEntries,
  makeEntry,
  mergeEntries,
  saveCaseNoteEntries,
  todayIso,
} from "@/lib/case-note-entries";
import { notifyChange } from "@/lib/local-sync";
import { getCurrentMembershipSync } from "@/lib/workspace-membership";
import { loadOfficeSettings } from "@/lib/office-settings";
import { logActivity } from "@/lib/activity-log";

export { AUTO_NOTE_AUTHOR };

export function loadAutoNoteSettings(): AutoNoteSettings {
  if (typeof window === "undefined") return getDefaultAutoNoteSettings();
  try {
    const raw = window.localStorage.getItem(AUTO_NOTES_KEY);
    return raw ? normalizeAutoNoteSettings(JSON.parse(raw)) : getDefaultAutoNoteSettings();
  } catch {
    return getDefaultAutoNoteSettings();
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function saveAutoNoteSettings(settings: AutoNoteSettings) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_NOTES_KEY, JSON.stringify(settings));
  } catch (error) {
    console.warn("[auto-notes] local cache write failed:", error);
  }
  notifyChange(AUTO_NOTES_KEY);
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void import("@/lib/kv-cloud").then((m) => m.dualWriteKv(AUTO_NOTES_KEY, "tasks", settings));
  }, 400);
}

const inFlight = new Set<string>();

/**
 * A person just did something on a case. Writes that event's Auto-Note when
 * its row is On, once per event + case + date, dated with the event's date.
 * Safe to call from any click / blur / save handler: never throws, and does
 * nothing (no network) when the row is Off.
 */
export async function fireAutoNote(input: Omit<AutoNoteEventInput, "today" | "officeName" | "date"> & { date?: string }): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const settings = loadAutoNoteSettings();
    if (!isAutoNoteOn(settings, input.event)) return false;
    const today = todayIso();
    // No date given (Send Update click): the event happened today.
    const event: AutoNoteEventInput = { ...input, date: input.date || today, today, officeName: loadOfficeSettings().officeName };

    // Check the cloud copy too, so another computer's Auto-Note isn't written twice.
    let all = loadCaseNoteEntries();
    try {
      const kv = await import("@/lib/kv-cloud");
      all = mergeEntries(all, await kv.fetchKvValue<unknown>(CASE_NOTE_ENTRIES_KEY));
    } catch {
      /* offline: the local list is checked; saveCaseNoteEntries merges again */
    }
    const note = buildAutoNote(settings, event, all);
    if (!note || inFlight.has(note.autoKey)) return false;
    inFlight.add(note.autoKey);
    try {
      const userId = getCurrentMembershipSync()?.userId ?? "";
      const entry = makeEntry({ patientId: event.patient.id, text: note.text, author: AUTO_NOTE_AUTHOR, authorUserId: userId });
      if (!entry) return false;
      // The note is dated with the event's own date, not the day it was entered.
      await saveCaseNoteEntries(addEntry(all, { ...entry, date: note.date, autoKey: note.autoKey }));
      notifyChange(CASE_NOTE_ENTRIES_KEY);
      logActivity({
        category: "notes",
        action: "case_note.auto_added",
        summary: "Auto-Note added to Notes",
        patientId: event.patient.id,
        patientName: event.patient.fullName,
        details: { text: note.text, event: note.event, date: note.date },
      });
      return true;
    } finally {
      inFlight.delete(note.autoKey);
    }
  } catch (error) {
    console.error("[auto-notes] could not write the Auto-Note:", error);
    return false;
  }
}
