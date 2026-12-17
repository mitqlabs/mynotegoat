/**
 * Activity Log access events (HIPAA): dedupe, chart path detection, labels, filter.
 * Mock data only.
 * Run:  npx tsx scripts/tests/activity-access-events.test.ts
 */
import assert from "node:assert/strict";
import {
  ACCESS_EVENTS,
  VIEW_DEDUPE_WINDOW_MS,
  accessEventLabel,
  chartPatientIdFromPath,
  dedupeKey,
  matchesAccessFilter,
  shouldLogAccessEvent,
  type DedupeStore,
} from "../../src/lib/activity-access-events";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

const MIN = 60_000;

test("one chart open is one entry across re-renders within 10 minutes", () => {
  const store: DedupeStore = {};
  const key = dedupeKey({ workspaceId: "owner:office", userId: "u1", action: "chart.viewed", patientId: "pf-1" });
  const t0 = 1_000_000;
  assert.equal(shouldLogAccessEvent(store, key, "chart.viewed", t0), true);
  assert.equal(shouldLogAccessEvent(store, key, "chart.viewed", t0 + 5), false); // re-render
  assert.equal(shouldLogAccessEvent(store, key, "chart.viewed", t0 + 2 * MIN), false); // tab focus / reload
  assert.equal(shouldLogAccessEvent(store, key, "chart.viewed", t0 + 9 * MIN), false);
  assert.equal(shouldLogAccessEvent(store, key, "chart.viewed", t0 + VIEW_DEDUPE_WINDOW_MS), true); // 10 min later
});

test("different patient, different user, or different office is a separate entry", () => {
  const store: DedupeStore = {};
  const t0 = 5_000_000;
  const k = (o: Partial<Parameters<typeof dedupeKey>[0]>) =>
    dedupeKey({ workspaceId: "owner:office", userId: "u1", action: "chart.viewed", patientId: "p1", ...o });
  assert.equal(shouldLogAccessEvent(store, k({}), "chart.viewed", t0), true);
  assert.equal(shouldLogAccessEvent(store, k({ patientId: "p2" }), "chart.viewed", t0 + 1), true);
  assert.equal(shouldLogAccessEvent(store, k({ userId: "u2" }), "chart.viewed", t0 + 2), true);
  assert.equal(shouldLogAccessEvent(store, k({ workspaceId: "owner:other" }), "chart.viewed", t0 + 3), true);
  assert.equal(shouldLogAccessEvent(store, k({}), "chart.viewed", t0 + 4), false);
});

test("file views dedupe per file; a download of the same file is its own entry", () => {
  const store: DedupeStore = {};
  const t0 = 9_000_000;
  const view = dedupeKey({ workspaceId: "w", userId: "u1", action: "file.viewed", patientId: "p1", fileId: "f1" });
  const view2 = dedupeKey({ workspaceId: "w", userId: "u1", action: "file.viewed", patientId: "p1", fileId: "f2" });
  const dl = dedupeKey({ workspaceId: "w", userId: "u1", action: "file.downloaded", patientId: "p1", fileId: "f1" });
  assert.equal(shouldLogAccessEvent(store, view, "file.viewed", t0), true);
  assert.equal(shouldLogAccessEvent(store, view, "file.viewed", t0 + MIN), false);
  assert.equal(shouldLogAccessEvent(store, view2, "file.viewed", t0 + MIN), true);
  assert.equal(shouldLogAccessEvent(store, dl, "file.downloaded", t0 + MIN), true);
});

test("downloads and prints only collapse a double click", () => {
  const store: DedupeStore = {};
  const t0 = 3_000_000;
  const dl = dedupeKey({ workspaceId: "w", userId: "u1", action: "file.downloaded", patientId: "p1", fileId: "f1" });
  assert.equal(shouldLogAccessEvent(store, dl, "file.downloaded", t0), true);
  assert.equal(shouldLogAccessEvent(store, dl, "file.downloaded", t0 + 200), false);
  assert.equal(shouldLogAccessEvent(store, dl, "file.downloaded", t0 + 10_000), true);
  const pr = dedupeKey({ workspaceId: "w", userId: "u1", action: "note.printed", patientId: "p1" });
  assert.equal(shouldLogAccessEvent(store, pr, "note.printed", t0), true);
  assert.equal(shouldLogAccessEvent(store, pr, "note.printed", t0 + 60_000), true);
});

test("sign-in and sign-out are never deduplicated", () => {
  const store: DedupeStore = {};
  const t0 = 4_000_000;
  for (const action of ["auth.signed_in", "auth.signed_out", "auth.auto_signed_out"] as const) {
    const key = dedupeKey({ workspaceId: "w", userId: "u1", action });
    assert.equal(shouldLogAccessEvent(store, key, action, t0), true);
    assert.equal(shouldLogAccessEvent(store, key, action, t0 + 1), true);
  }
});

test("dedupe store is pruned so it stays small", () => {
  const store: DedupeStore = {};
  const t0 = 7_000_000;
  for (let i = 0; i < 50; i++) {
    shouldLogAccessEvent(store, `k${i}`, "chart.viewed", t0 + i);
  }
  shouldLogAccessEvent(store, "later", "chart.viewed", t0 + VIEW_DEDUPE_WINDOW_MS + 1000);
  assert.deepEqual(Object.keys(store), ["later"]);
});

test("chart paths: profile pf-<id> and case <id>; not the list", () => {
  assert.equal(chartPatientIdFromPath("/patients/pf-abc123"), "pf-abc123");
  assert.equal(chartPatientIdFromPath("/patients/case-42"), "case-42");
  assert.equal(chartPatientIdFromPath("/patients/case-42/"), "case-42");
  assert.equal(chartPatientIdFromPath("/patients"), null);
  assert.equal(chartPatientIdFromPath("/patients/"), null);
  assert.equal(chartPatientIdFromPath("/encounters"), null);
  assert.equal(chartPatientIdFromPath("/patients/a/b"), null);
  assert.equal(chartPatientIdFromPath(null), null);
});

test("Title Case labels for every new event", () => {
  assert.equal(accessEventLabel("chart.viewed"), "Viewed Chart");
  assert.equal(accessEventLabel("file.viewed"), "Viewed File");
  assert.equal(accessEventLabel("file.downloaded"), "Downloaded File");
  assert.equal(accessEventLabel("note.printed"), "Printed Note");
  assert.equal(accessEventLabel("auth.signed_in"), "Signed In");
  assert.equal(accessEventLabel("auth.signed_out"), "Signed Out");
  assert.equal(accessEventLabel("auth.auto_signed_out"), "Auto Signed Out");
  assert.equal(accessEventLabel("note.created"), null);
  for (const { label } of Object.values(ACCESS_EVENTS)) {
    for (const word of label.split(" ")) assert.equal(word[0], word[0].toUpperCase(), label);
    assert.ok(!/\bGOAT\b/.test(label));
  }
});

test("simple filter separates views, sign-ins and changes", () => {
  assert.equal(matchesAccessFilter("chart.viewed", "views"), true);
  assert.equal(matchesAccessFilter("file.downloaded", "views"), true);
  assert.equal(matchesAccessFilter("auth.signed_in", "views"), false);
  assert.equal(matchesAccessFilter("auth.auto_signed_out", "signins"), true);
  assert.equal(matchesAccessFilter("note.created", "changes"), true);
  assert.equal(matchesAccessFilter("chart.viewed", "changes"), false);
  assert.equal(matchesAccessFilter("auth.signed_out", "all"), true);
});

console.log(`\n${passed} passed`);
