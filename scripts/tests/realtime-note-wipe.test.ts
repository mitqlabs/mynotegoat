/**
 * Regression test for the signed-note wipe: a realtime UPDATE payload that
 * leaves out unchanged large columns (soap / macro_runs) must never turn a
 * note into an empty hydrated note, and the save path must not overwrite a
 * stored note with an empty copy this tab never loaded.
 *
 * Fake data only. No network, no database.
 * Run:  npx tsx scripts/tests/realtime-note-wipe.test.ts
 */
import assert from "node:assert/strict";

const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() {
    return store.size;
  },
  clear: () => store.clear(),
};
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.dispatchEvent = () => true;

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cloudMod = await import("../../src/lib/encounter-notes-cloud");
  const notes = await import("../../src/lib/encounter-notes");
  const { mergeIncomingNote } = await import("../../src/lib/encounter-merge");
  type Rec = import("../../src/lib/encounter-notes").EncounterNoteRecord;

  const fullRow = {
    id: "enc-fake-1",
    workspace_id: "ws",
    patient_id: "p-fake",
    patient_name: "Fake Patient",
    provider: "Dr. Fake",
    appointment_type: "Initial Exam",
    encounter_date: "07/20/2026",
    start_time: "",
    soap: { subjective: "<p>S text</p>", objective: "<p>O text</p>", assessment: "<p>A</p>", plan: "<p>P</p>" },
    macro_runs: [{ id: "run-1", macroId: "m", answers: {} }],
    diagnoses: [{ id: "dx-1" }],
    charges: [{ id: "ch-1" }],
    signed: true,
    signed_at: "2026-12-29T07:00:00.000Z",
    created_at_record: "2026-07-20T10:00:00.000Z",
    updated_at_record: "2026-12-29T07:00:00.000Z",
  };

  // What Supabase Realtime sends for "re-sign": soap + macro_runs left out.
  const partialResign: Record<string, unknown> = { ...fullRow, signed: true, updated_at_record: "2026-12-29T07:12:00.000Z" };
  delete partialResign.soap;
  delete partialResign.macro_runs;

  const summaryLocal: Rec = {
    ...cloudMod.rowToNote(fullRow as never),
    soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macroRuns: [],
    soapHydrated: false,
  };
  const hydratedLocal: Rec = cloudMod.rowToNote(fullRow as never);

  // 1) Old behavior reproduced: missing soap became an empty hydrated note.
  const naive = cloudMod.realtimePayloadToNote(partialResign)!;
  assert.equal(naive.soap.subjective, "");
  assert.equal(naive.soapHydrated, true);
  const oldWinner = mergeIncomingNote(summaryLocal, naive);
  assert.equal(oldWinner.soapHydrated, true, "old code upgraded the summary to an EMPTY hydrated note");
  console.log("REPRO old behavior: partial payload -> empty hydrated note over a summary-only copy");

  // 2) Summary-only local copy + partial payload: stays summary-only, signed state applied.
  const u1 = cloudMod.realtimePayloadToNoteUpdate(partialResign)!;
  assert.equal(u1.partial, true);
  const m1 = cloudMod.mergeRealtimeNoteUpdate(summaryLocal, u1)!;
  const w1 = mergeIncomingNote(summaryLocal, m1);
  assert.equal(w1.soapHydrated, false, "summary stays summary");
  assert.equal(w1.updatedAt, "2026-12-29T07:12:00.000Z");
  console.log("PASS  partial payload keeps a summary-only note summary-only");

  // 3) Hydrated local copy + partial payload: text and macros kept, signed state applied.
  const reopen: Record<string, unknown> = { ...partialResign, signed: false, signed_at: "" };
  const m2 = cloudMod.mergeRealtimeNoteUpdate(hydratedLocal, cloudMod.realtimePayloadToNoteUpdate(reopen)!)!;
  const w2 = mergeIncomingNote(hydratedLocal, m2);
  assert.equal(w2.soap.objective, "<p>O text</p>");
  assert.equal(w2.macroRuns.length, 1);
  assert.equal(w2.signed, false);
  assert.equal(w2.diagnoses.length, 1);
  assert.equal(w2.charges.length, 1);
  console.log("PASS  partial payload keeps hydrated SOAP and macro runs");

  // 4) Partial payload with soap present but macro_runs missing.
  const noRuns: Record<string, unknown> = { ...fullRow, updated_at_record: "2026-12-29T07:13:00.000Z" };
  delete noRuns.macro_runs;
  const m3 = cloudMod.mergeRealtimeNoteUpdate(hydratedLocal, cloudMod.realtimePayloadToNoteUpdate(noRuns)!)!;
  assert.equal(m3.macroRuns.length, 1, "macro runs kept");
  const m3s = cloudMod.mergeRealtimeNoteUpdate(summaryLocal, cloudMod.realtimePayloadToNoteUpdate(noRuns)!)!;
  assert.equal(m3s.soapHydrated, false, "summary stays summary when macro_runs missing");
  console.log("PASS  missing macro_runs alone is not read as empty macro runs");

  // 5) diagnoses / charges missing: keep local ones.
  const noDx: Record<string, unknown> = { ...fullRow, updated_at_record: "2026-12-29T07:14:00.000Z" };
  delete noDx.diagnoses;
  delete noDx.charges;
  const m4 = cloudMod.mergeRealtimeNoteUpdate(hydratedLocal, cloudMod.realtimePayloadToNoteUpdate(noDx)!)!;
  assert.equal(m4.diagnoses.length, 1);
  assert.equal(m4.charges.length, 1);
  console.log("PASS  missing diagnoses/charges keep the local ones");

  // 6) Unknown note + partial payload: stored as summary-only.
  const m5 = cloudMod.mergeRealtimeNoteUpdate(undefined, u1)!;
  assert.equal(m5.soapHydrated, false);
  console.log("PASS  unknown note from a partial payload is summary-only");

  // 7) Full payload still hydrates a summary.
  const full = cloudMod.realtimePayloadToNoteUpdate({ ...fullRow, updated_at_record: "2026-12-29T07:15:00.000Z" })!;
  assert.equal(full.partial, false);
  const m6 = mergeIncomingNote(summaryLocal, cloudMod.mergeRealtimeNoteUpdate(summaryLocal, full)!);
  assert.equal(m6.soapHydrated, true);
  assert.equal(m6.soap.objective, "<p>O text</p>");
  console.log("PASS  full payload still upgrades a summary to hydrated");

  // 8) null soap (some payloads send null for unchanged toast) is partial too.
  const nullSoap = cloudMod.realtimePayloadToNoteUpdate({ ...fullRow, soap: null })!;
  assert.equal(nullSoap.partial, true);
  console.log("PASS  null soap treated as missing");

  // ── Save-time defense ──
  const cloud = new Map<string, Rec>();
  const writes: string[] = [];
  let cloudDown = false;
  notes.__setEncounterCloudWriteDepsForTest({
    upsertEncounterNoteToTable: async (note) => {
      cloud.set(note.id, JSON.parse(JSON.stringify(note)));
      writes.push(note.id);
    },
    fetchByIds: async (ids) => (cloudDown ? null : ids.map((id) => cloud.get(id)).filter((n): n is Rec => Boolean(n))),
    reportCloudWriteStart: () => {},
    reportCloudWriteSuccess: () => {},
    reportCloudWriteError: () => {},
  });

  const stored: Rec = { ...hydratedLocal };
  cloud.set(stored.id, stored);
  const emptyCopy = (id: string, updatedAt: string): Rec => ({
    ...stored,
    id,
    soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macroRuns: [],
    soapHydrated: true,
    updatedAt,
  });

  // Baseline: tab booted with summaries only.
  notes.replaceEncounterNotesFromCloud([summaryLocal]);
  notes.__resetLoadedNoteIdsForTest();

  // 9) Empty copy of a note this tab never loaded -> blocked, stored note kept.
  const okEmpty = await notes.saveEncounterNoteToCloudNow(emptyCopy(stored.id, "2026-12-29T07:20:00.000Z"));
  await tick(50);
  assert.equal(cloud.get(stored.id)?.soap.objective, "<p>O text</p>", "stored note not wiped");
  assert.equal(writes.length, 0);
  void okEmpty;
  console.log("PASS  empty copy of a never-loaded note is not written over the stored note");

  // 10) Cloud unreachable while checking -> not written.
  cloudDown = true;
  await notes.saveEncounterNoteToCloudNow(emptyCopy(stored.id, "2026-12-29T07:21:00.000Z"));
  await tick(50);
  cloudDown = false;
  assert.equal(writes.length, 0, "no write while the stored copy can't be checked");
  assert.equal(cloud.get(stored.id)?.soap.objective, "<p>O text</p>");
  console.log("PASS  empty never-loaded copy is not written when the cloud can't be checked");

  // 11) Autosave path (saveEncounterNoteRecords) with the empty copy.
  notes.saveEncounterNoteRecords([emptyCopy(stored.id, "2026-12-29T07:22:00.000Z")]);
  await tick(80);
  assert.equal(cloud.get(stored.id)?.soap.objective, "<p>O text</p>", "autosave did not wipe");
  console.log("PASS  autosave does not write an empty never-loaded copy");

  // 12) Legitimate clearing of a note this tab loaded still saves.
  notes.mergeHydratedEncounterNotesIntoCache([{ ...stored }], stored.patientId);
  assert.equal(notes.isEncounterNoteLoaded(stored.id), true);
  notes.forgetCloudCopy(stored.id);
  await notes.saveEncounterNoteToCloudNow(emptyCopy(stored.id, "2026-12-29T07:23:00.000Z"));
  await tick(50);
  assert.equal(cloud.get(stored.id)?.soap.objective, "", "loaded note cleared by the user is saved");
  console.log("PASS  clearing a note this tab loaded still saves");

  // 13) Empty copy of a note that is empty in the cloud too is fine.
  notes.__resetLoadedNoteIdsForTest();
  const emptyStored = emptyCopy("enc-fake-empty", "2026-12-29T07:00:00.000Z");
  cloud.set(emptyStored.id, emptyStored);
  await notes.saveEncounterNoteToCloudNow({ ...emptyStored, signed: true, updatedAt: "2026-12-29T07:24:00.000Z" });
  await tick(50);
  assert.equal(cloud.get(emptyStored.id)?.signed, true, "empty stored note can still be updated");
  console.log("PASS  empty copy over an empty stored note still saves");

  console.log("ALL PASS");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
