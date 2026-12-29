/* eslint-disable @typescript-eslint/no-explicit-any -- dynamic in-memory database used only by this test */
/**
 * Follow-up regression test for the signed-note wipe: a realtime UPDATE payload that
 * leaves out unchanged large columns (soap / macro_runs) must never turn a
 * note into an empty hydrated note, and the save path must not overwrite a
 * stored note with an empty copy this tab never loaded.
 *
 * Fake data only. No network, no database.
 * Run:  npx tsx scripts/tests/realtime-note-wipe-followup.test.ts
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

type AnyRow = Record<string, any>;

async function main() {
  const cloudMod = await import("../../src/lib/encounter-notes-cloud");
  const notes = await import("../../src/lib/encounter-notes");
  const merge = await import("../../src/lib/encounter-merge");
  const loadState = await import("../../src/lib/encounter-note-load-state");
  const { supabaseEncounterWriter } = await import("../../src/lib/mcp/encounter-writer");
  type Rec = import("../../src/lib/encounter-notes").EncounterNoteRecord;

  const row = (id: string, extra: AnyRow = {}): AnyRow => ({
    id, workspace_id: "ws", patient_id: "p-" + id, patient_name: "Fake Patient",
    provider: "Dr. Fake", appointment_type: "Initial Exam", encounter_date: "12/28/2026", start_time: "",
    soap: { subjective: "<p>S</p>", objective: "<p>O</p>", assessment: "<p>A</p>", plan: "<p>P</p>" },
    macro_runs: [{ id: "run-1", macroId: "m", macroName: "M", section: "subjective", body: "S", generatedText: "S", answers: {} }],
    diagnoses: [], charges: [], signed: false, signed_at: "",
    created_at_record: "2026-12-28T10:00:00.000Z",
    updated_at_record: "2026-12-28T10:00:00.000Z",
    updated_at: "2026-12-28T10:00:00.000Z",
    ...extra,
  });
  const full = (r: AnyRow) => cloudMod.rowToNote(r as never);
  const summary = (r: AnyRow) => notes.dehydrateNoteToSummary(full(r));
  const empty = (n: Rec, updatedAt = n.updatedAt): Rec => ({
    ...n, soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macroRuns: [], soapHydrated: true, updatedAt,
  });
  const omit = (r: AnyRow, ...cols: string[]) => {
    const c = { ...r };
    for (const k of cols) delete c[k];
    return c;
  };
  const apply = (existing: Rec, payload: AnyRow) =>
    cloudMod.applyRealtimeNoteUpdate(existing, cloudMod.realtimePayloadToNoteUpdate(payload)!);

  const r = row("one");
  const changed = row("one", {
    signed: true, signed_at: "2026-12-28T10:01:00.000Z",
    updated_at_record: "2026-12-28T10:01:00.000Z",
    soap: { subjective: "<p>New S</p>", objective: "", assessment: "", plan: "" },
  });
  const partial = apply(summary(r), omit(changed, "macro_runs"));
  assert.equal(partial.soapHydrated, false);
  assert.equal(partial.signed, true);
  assert.equal(partial.soap.subjective, "");
  assert.equal(notes.isEncounterNoteLoaded("one"), false);

  // Even if the local summary has a newer metadata timestamp, a fresh read loads text.
  const newerSummary = { ...partial, updatedAt: "2026-12-28T10:02:00.000Z", provider: "Dr. Other" };
  const opened = merge.mergeFreshPatientCloudNotes([newerSummary], [full(changed)], changed.patient_id)[0];
  assert.equal(opened.soapHydrated, true);
  assert.equal(opened.soap.subjective, "<p>New S</p>");
  assert.equal(opened.provider, "Dr. Other");
  console.log("PASS  partial content update to a summary stays unloaded until the stored text is read");

  const both = apply(summary(r), omit(changed, "diagnoses", "charges"));
  assert.equal(both.soapHydrated, true);
  assert.equal(both.soap.subjective, "<p>New S</p>");
  console.log("PASS  payload with SOAP and macros hydrates when only other JSON columns are omitted");

  const reassigned = apply(full(r), omit({ ...r, patient_id: "p-winner", signed: true }, "soap", "macro_runs"));
  assert.equal(reassigned.patientId, "p-winner");
  assert.equal(reassigned.signed, true);
  assert.deepEqual(reassigned.soap, full(r).soap);
  assert.equal(reassigned.soapHydrated, true);

  const localNewer = { ...full(r), updatedAt: "2026-12-28T10:05:00.000Z" };
  assert.equal(apply(localNewer, omit(changed, "soap", "macro_runs")), localNewer, "older event keeps newer local edit");

  const blankIncoming = row("one", {
    soap: { subjective: "", objective: "", assessment: "", plan: "" }, macro_runs: [],
    signed: true, updated_at_record: "2026-12-28T10:03:00.000Z",
  });
  const kept = apply(full(r), blankIncoming);
  assert.equal(kept.soap.subjective, "<p>S</p>");
  assert.equal(kept.signed, true);
  console.log("PASS  realtime merge applies signed and metadata changes without losing text or newer edits");

  const leftover = empty(full(r), "2026-12-28T10:09:00.000Z");
  const recovered = apply(leftover, omit(changed, "soap"));
  assert.equal(recovered.soapHydrated, false, "leftover empty copy is not combined with partial macro data");
  assert.equal(recovered.macroRuns.length, 0);

  const cloud = new Map<string, Rec>();
  const writes: Rec[] = [];
  notes.__setEncounterCloudWriteDepsForTest({
    upsertEncounterNoteToTable: async (n) => { cloud.set(n.id, structuredClone(n)); writes.push(n); },
    fetchByIds: async (ids) => ids.map((id) => cloud.get(id)).filter((n): n is Rec => Boolean(n)),
    reportCloudWriteStart: () => {},
    reportCloudWriteSuccess: () => {},
    reportCloudWriteError: () => {},
  });
  cloud.set("one", full(r));

  store.set("casemate.encounter-notes.v1", JSON.stringify([leftover]));
  notes.loadEncounterNoteRecords();
  notes.replaceEncounterNotesFromCloud([summary(r)]);
  assert.equal(notes.isEncounterNoteLoaded("one"), false);
  // Delta boot can pass a cached local copy back as a stand-in for the cloud.
  notes.replaceEncounterNotesFromCloud([leftover]);
  assert.equal(notes.isEncounterNoteLoaded("one"), false);
  notes.saveEncounterNoteRecords([leftover]);
  await tick(80);
  assert.equal(notes.isEncounterNoteLoaded("one"), false);
  assert.equal(cloud.get("one")?.soap.subjective, "<p>S</p>");
  assert.equal(writes.length, 0);
  console.log("PASS  cached, restored, or locally saved empty copy is not marked loaded and cannot overwrite");

  notes.mergeHydratedEncounterNotesIntoCache([full(r)], "p-one");
  assert.equal(notes.isEncounterNoteLoaded("one"), true);
  assert.equal(notes.loadEncounterNoteRecords().find((n) => n.id === "one")?.soap.subjective, "<p>S</p>");
  console.log("PASS  full patient read replaces a leftover empty cache copy and marks the note loaded");

  const reallyEmpty = row("two", {
    soap: { subjective: "", objective: "", assessment: "", plan: "" }, macro_runs: [],
  });
  const direct = loadState.markDirectCloudNote(full(reallyEmpty));
  store.set("casemate.encounter-notes.v1", JSON.stringify([]));
  notes.replaceEncounterNotesFromCloud([direct]);
  assert.equal(notes.isEncounterNoteLoaded("two"), true);
  console.log("PASS  genuinely empty full row read from cloud is marked loaded");

  // MCP writes preserve stored values exactly, including unexpected legacy shapes.
  const legacy = row("legacy", {
    soap: { subjective: "S", extra: "preserve me" },
    macro_runs: { legacy: true },
    diagnoses: "legacy diagnosis",
    charges: { legacy: [1, 2] },
  });
  let dbRow = structuredClone(legacy);
  let lastPatch: AnyRow = {};
  const db: any = {
    from(table: string) {
      assert.equal(table, "encounter_notes");
      let mode = "select";
      let cols = "*";
      const filters: Array<[string, unknown]> = [];
      const run = () => {
        const ok = filters.every(([k, v]) => dbRow[k] === v);
        if (!ok) return null;
        if (mode === "update") {
          dbRow = { ...dbRow, ...lastPatch };
          return [{ id: dbRow.id }];
        }
        return Object.fromEntries(cols.split(",").map((c) => [c, dbRow[c]]));
      };
      const q: any = {
        select(c: string) { if (mode === "select") cols = c; return q; },
        update(p: AnyRow) { mode = "update"; lastPatch = structuredClone(p); return q; },
        eq(k: string, v: unknown) { filters.push([k, v]); return q; },
        limit() { return q; },
        async maybeSingle() { return { data: run(), error: null }; },
        then(resolve: any, reject: any) {
          try { const d = run(); return Promise.resolve({ data: d ?? [], error: null }).then(resolve, reject); }
          catch (e) { return Promise.reject(e).then(resolve, reject); }
        },
      };
      return q;
    },
  };
  const writer = supabaseEncounterWriter(db);
  const version = legacy.updated_at;
  assert.equal((await writer.closeEncounter!("ws", "legacy", version, "2026-12-28T11:00:00Z")).ok, true);
  for (const c of ["soap", "macro_runs", "diagnoses", "charges"]) assert.deepEqual(dbRow[c], legacy[c]);

  dbRow = structuredClone(legacy);
  assert.equal((await writer.updateEncounter("ws", "legacy", version, {
    soap: { subjective: "new", objective: "", assessment: "", plan: "" },
    macro_runs: [], updated_at_record: "2026-12-28T11:01:00Z",
  })).ok, true);
  assert.equal(dbRow.soap.subjective, "new");
  assert.deepEqual(dbRow.macro_runs, []);
  assert.deepEqual(dbRow.diagnoses, legacy.diagnoses);
  assert.deepEqual(dbRow.charges, legacy.charges);

  dbRow = structuredClone(legacy);
  const missing = structuredClone(legacy);
  delete missing.charges;
  dbRow = missing;
  const failedWrite = await writer.closeEncounter!("ws", "legacy", version, "2026-12-28T11:02:00Z");
  assert.equal(failedWrite.ok, false, "missing selected column aborts the write");
  assert.equal(dbRow.signed, false);
  console.log("PASS  G.O.A.T.+ writes stored JSON back verbatim and includes all JSON columns");

  console.log("ALL PASS");
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
