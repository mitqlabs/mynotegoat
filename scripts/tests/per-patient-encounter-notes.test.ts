/**
 * Per-patient SOAP note loading, summary-only boot sync, ironclad data-loss
 * guards, 10-patient LRU eviction, and logout cache wipe.
 *
 * Run: npx tsx scripts/tests/per-patient-encounter-notes.test.ts
 */
import assert from "node:assert/strict";

// Minimal browser shims (localStorage + window events).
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
if (typeof g.CustomEvent === "undefined") {
  g.CustomEvent = class<T> extends Event {
    detail: T;
    constructor(type: string, init?: { detail?: T }) {
      super(type);
      this.detail = init?.detail as T;
    }
  };
}

async function main() {
  const {
    ENCOUNTER_NOTE_SUMMARY_COLUMNS,
    bulkUpsertEncounterNotesToTable,
    noteToRow,
    rowToNote,
    summaryRowToNote,
    upsertEncounterNoteToTable,
  } = await import("../../src/lib/encounter-notes-cloud");
  const {
    MAX_HYDRATED_PATIENTS,
    __setEncounterCloudWriteDepsForTest,
    clearEncounterNotesMemoryCaches,
    dehydrateNoteToSummary,
    evictHydratedPatientsLru,
    getHydratedPatientLruIds,
    isNoteSoapHydrated,
    loadEncounterNoteRecords,
    mergeHydratedEncounterNotesIntoCache,
    replaceEncounterNotesFromCloud,
    saveEncounterNoteRecords,
    saveEncounterNoteToCloudNow,
  } = await import("../../src/lib/encounter-notes");
  const {
    __resetDeletedEncounterIdsForTest,
    mergeIncomingNote,
    mergeNewerById,
    mergePatientCloudNotes,
  } = await import("../../src/lib/encounter-merge");
  const { clearAllWorkspaceCaches } = await import("../../src/lib/workspace-storage");
  type Note = import("../../src/lib/encounter-notes").EncounterNoteRecord;

  const makeFull = (id: string, over: Partial<Note> = {}): Note => ({
    id,
    patientId: "pt-1",
    patientName: "Doe, Jane",
    provider: "Dr. Mock",
    appointmentType: "Office Visit",
    encounterDate: "12/15/2026",
    startTime: "10:00 AM",
    soap: {
      subjective: "<p>Left shoulder pain 6/10.</p>",
      objective: "<p>Tenderness over supraspinatus.</p>",
      assessment: "<p>Rotator cuff strain.</p>",
      plan: "<p>Chiropractic adjustment and rehab.</p>",
    },
    macroRuns: [
      {
        id: "mr-1",
        section: "subjective",
        macroId: "m-1",
        macroName: "Shoulder",
        body: "Pain",
        answers: {},
        generatedText: "Left shoulder pain 6/10.",
        createdAt: "2026-12-15T18:00:00.000Z",
        updatedAt: "2026-12-15T18:00:00.000Z",
      },
    ],
    diagnoses: [{ id: "dx-1", code: "M25.512", description: "Pain in left shoulder", source: "Manual" }],
    charges: [{ id: "ch-1", name: "98941", procedureCode: "98941", unitPrice: 85, units: 1 }],
    signed: false,
    signedAt: "",
    createdAt: "2026-12-15T17:00:00.000Z",
    updatedAt: "2026-12-15T18:00:00.000Z",
    soapHydrated: true,
    ...over,
  });

  const makeSummary = (id: string, over: Partial<Note> = {}): Note =>
    summaryRowToNote({
      id,
      workspace_id: "ws-mock",
      patient_id: over.patientId ?? "pt-1",
      patient_name: over.patientName ?? "Doe, Jane",
      provider: over.provider ?? "Dr. Mock",
      appointment_type: over.appointmentType ?? "Office Visit",
      encounter_date: over.encounterDate ?? "12/15/2026",
      start_time: over.startTime ?? "10:00 AM",
      diagnoses: over.diagnoses ?? [{ id: "dx-1", code: "M25.512", description: "Pain in left shoulder", source: "Manual" }],
      charges: over.charges ?? [{ id: "ch-1", name: "98941", procedureCode: "98941", unitPrice: 85, units: 1 }],
      signed: over.signed ?? false,
      signed_at: over.signedAt ?? "",
      created_at_record: over.createdAt ?? "2026-12-15T17:00:00.000Z",
      updated_at_record: over.updatedAt ?? "2026-12-15T18:00:00.000Z",
    });

  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    store.clear();
    clearEncounterNotesMemoryCaches();
    __resetDeletedEncounterIdsForTest();
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  };

  // 1. Summary columns exclude soap & macro_runs
  await check("ENCOUNTER_NOTE_SUMMARY_COLUMNS excludes soap and macro_runs", () => {
    const cols = ENCOUNTER_NOTE_SUMMARY_COLUMNS.split(",").map((c) => c.trim());
    assert.ok(!cols.includes("soap"), "must not select soap");
    assert.ok(!cols.includes("macro_runs"), "must not select macro_runs");
    assert.ok(!cols.includes("*"), "must not select *");
    for (const required of [
      "id",
      "workspace_id",
      "patient_id",
      "patient_name",
      "provider",
      "appointment_type",
      "encounter_date",
      "start_time",
      "diagnoses",
      "charges",
      "signed",
      "signed_at",
      "created_at_record",
      "updated_at_record",
      "created_at",
      "updated_at",
    ]) {
      assert.ok(cols.includes(required), `missing required summary column: ${required}`);
    }
    const summary = makeSummary("enc-sum-1");
    assert.equal(summary.soapHydrated, false);
    assert.equal(isNoteSoapHydrated(summary), false);
    const full = rowToNote(noteToRow(makeFull("enc-full-1"), "ws-mock"));
    assert.equal(full.soapHydrated, true);
    assert.equal(isNoteSoapHydrated(full), true);
  });

  // 2. Merging summary rows over already-hydrated full notes
  await check("merging summary over hydrated preserves SOAP when updatedAt matches", () => {
    const hydrated = makeFull("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    const summarySame = makeSummary("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    const winner = mergeIncomingNote(hydrated, summarySame);
    assert.equal(winner, hydrated);
    assert.equal(isNoteSoapHydrated(winner), true);
    assert.equal(winner.soap.subjective, hydrated.soap.subjective);
    assert.equal(winner.macroRuns.length, 1);

    const listMerged = mergeNewerById([hydrated], [summarySame]);
    assert.equal(listMerged[0].soap.subjective, hydrated.soap.subjective);
    assert.equal(isNoteSoapHydrated(listMerged[0]), true);
  });

  await check("merging newer summary over hydrated invalidates stale SOAP so next open re-fetches", () => {
    const staleHydrated = makeFull("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    const newerSummary = makeSummary("enc-1", {
      updatedAt: "2026-12-15T19:00:00.000Z",
      signed: true,
      signedAt: "2026-12-15T19:00:00.000Z",
    });
    const winner = mergeIncomingNote(staleHydrated, newerSummary);
    assert.equal(winner, newerSummary);
    assert.equal(isNoteSoapHydrated(winner), false);
    assert.equal(winner.signed, true);
  });

  await check("mergePatientCloudNotes upgrades summary-only notes at the same updatedAt", () => {
    const summary = makeSummary("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    const fullFromCloud = makeFull("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    const merged = mergePatientCloudNotes([summary], [fullFromCloud], "pt-1");
    assert.equal(merged.length, 1);
    assert.equal(isNoteSoapHydrated(merged[0]), true);
    assert.equal(merged[0].soap.subjective, fullFromCloud.soap.subjective);
  });

  await check("replaceEncounterNotesFromCloud preserves hydrated SOAP at same stamp without re-uploading", async () => {
    const uploads: string[] = [];
    __setEncounterCloudWriteDepsForTest({
      upsertEncounterNoteToTable: async (n) => {
        uploads.push(n.id);
      },
      reportCloudWriteStart: () => {},
      reportCloudWriteSuccess: () => {},
      reportCloudWriteError: () => {},
    });
    const hydrated = makeFull("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    store.set("casemate.encounter-notes.v1", JSON.stringify([hydrated]));

    const summarySame = makeSummary("enc-1", { updatedAt: "2026-12-15T18:00:00.000Z" });
    replaceEncounterNotesFromCloud([summarySame]);
    await new Promise((r) => setTimeout(r, 30));

    const cached = loadEncounterNoteRecords();
    assert.equal(cached.length, 1);
    assert.equal(isNoteSoapHydrated(cached[0]), true);
    assert.equal(cached[0].soap.subjective, hydrated.soap.subjective);
    assert.deepEqual(uploads, [], "must not re-upload unchanged hydrated note");

    // Now a strictly newer summary arrives -> invalidates stale hydrated SOAP
    const newerSummary = makeSummary("enc-1", { updatedAt: "2026-12-15T19:30:00.000Z", signed: true });
    replaceEncounterNotesFromCloud([newerSummary]);
    const afterNewer = loadEncounterNoteRecords();
    assert.equal(afterNewer.length, 1);
    assert.equal(isNoteSoapHydrated(afterNewer[0]), false);
    assert.equal(afterNewer[0].signed, true);
    __setEncounterCloudWriteDepsForTest(null);
  });

  // 3. Ironclad data-loss protection
  await check("cannot serialize, upsert, bulk-upsert, or saveNow an unhydrated summary note", async () => {
    const summary = makeSummary("enc-guard-1");
    assert.throws(() => noteToRow(summary, "ws-mock"), /Refusing to serialize unhydrated summary note/);
    await assert.rejects(() => upsertEncounterNoteToTable(summary), /Refusing upsert for summary-only note/);

    const bulkRes = await bulkUpsertEncounterNotesToTable([makeFull("enc-ok"), summary]);
    assert.equal(bulkRes.ok, false);
    assert.match(bulkRes.error ?? "", /summary-only/);

    const uploads: string[] = [];
    __setEncounterCloudWriteDepsForTest({
      upsertEncounterNoteToTable: async (n) => {
        uploads.push(n.id);
      },
      reportCloudWriteStart: () => {},
      reportCloudWriteSuccess: () => {},
      reportCloudWriteError: () => {},
    });
    const okNow = await saveEncounterNoteToCloudNow(summary);
    assert.equal(okNow, false);

    // saveEncounterNoteRecords must also skip summary-only notes on cloud dual-write
    saveEncounterNoteRecords([summary]);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(uploads, [], "summary-only note must never reach cloud upsert");
    __setEncounterCloudWriteDepsForTest(null);
  });

  // 4. Bounded 10-patient LRU eviction + dirty protection + keeps cached after Save & Close
  await check("LRU eviction caps hydrated patients at 10 and never evicts pending/unsaved notes", () => {
    assert.equal(MAX_HYDRATED_PATIENTS, 10);
    const notes: Note[] = [];
    const lru: string[] = [];
    for (let i = 1; i <= 11; i++) {
      const pid = `pt-${i}`;
      notes.push(
        makeFull(`enc-${i}`, {
          patientId: pid,
          signed: i === 2, // Save & Close on pt-2 still stays cached until LRU evicts it
          signedAt: i === 2 ? "2026-12-15T18:30:00.000Z" : "",
        }),
      );
      lru.push(pid);
    }

    // Without protected notes: pt-1 (oldest) is dehydrated back to summary-only; pt-2..pt-11 stay hydrated
    const res1 = evictHydratedPatientsLru(notes, lru, MAX_HYDRATED_PATIENTS);
    assert.deepEqual(res1.evictedPatientIds, ["pt-1"]);
    assert.equal(res1.nextRecentPatientIds.length, 10);
    assert.equal(isNoteSoapHydrated(res1.records.find((n) => n.patientId === "pt-1")), false);
    assert.equal(res1.records.find((n) => n.patientId === "pt-1")?.soap.subjective, "");
    assert.equal(res1.records.find((n) => n.patientId === "pt-1")?.charges.length, 1, "summary fields preserved");
    assert.equal(isNoteSoapHydrated(res1.records.find((n) => n.patientId === "pt-2")), true, "closed note stays cached");

    // With pt-1 having a pending/unsaved write: pt-1 is PROTECTED and pt-2 is evicted instead!
    const res2 = evictHydratedPatientsLru(notes, lru, MAX_HYDRATED_PATIENTS, new Set(["enc-1"]));
    assert.deepEqual(res2.evictedPatientIds, ["pt-2"]);
    assert.equal(isNoteSoapHydrated(res2.records.find((n) => n.patientId === "pt-1")), true, "dirty patient protected");
    assert.equal(isNoteSoapHydrated(res2.records.find((n) => n.patientId === "pt-2")), false, "next oldest clean patient evicted");

    // Dehydrate helper is pure and strips soap/macroRuns
    const dehydrated = dehydrateNoteToSummary(notes[0]);
    assert.equal(dehydrated.soapHydrated, false);
    assert.deepEqual(dehydrated.macroRuns, []);
    assert.equal(notes[0].soapHydrated, true, "original note not mutated");
  });

  // 5. Logout clears all in-memory hydration/LRU caches
  await check("clearAllWorkspaceCaches wipes in-memory LRU and encounter caches on logout", () => {
    for (let i = 1; i <= 3; i++) {
      mergeHydratedEncounterNotesIntoCache([makeFull(`enc-${i}`, { patientId: `pt-${i}` })], `pt-${i}`);
    }
    assert.deepEqual(getHydratedPatientLruIds(), ["pt-1", "pt-2", "pt-3"]);

    clearAllWorkspaceCaches();
    assert.deepEqual(getHydratedPatientLruIds(), [], "LRU wiped on logout");
  });

  console.log(`\n${passed} passed, 0 failed (mock data only, 0 DB writes)`);
}

main().catch((err) => {
  console.error("FAIL", err);
  process.exit(1);
});
