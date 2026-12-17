/**
 * Activity Log access writes go through the existing helper into audit_log,
 * stay small (ids only) and dedupe. Uses an in-memory fake Supabase client —
 * never the real database. Mock data only.
 * Run:  npx tsx scripts/tests/activity-access-log-write.test.ts
 */
import assert from "node:assert/strict";

type Row = Record<string, unknown>;
const inserts: Row[] = [];

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

const localStorage = memoryStorage();
const sessionStorage = memoryStorage();
const g = globalThis as unknown as Record<string, unknown>;
g.window = { localStorage, sessionStorage };
g.localStorage = localStorage;
g.sessionStorage = sessionStorage;
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://mock.local";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-anon-key";

const fakeClient = {
  auth: {
    getSession: async () => ({
      data: { session: { access_token: "mock-token", user: { id: "user-1", email: "staff@example.com" } } },
    }),
  },
  from: (table: string) => ({
    insert: async (row: Row) => {
      assert.equal(table, "audit_log");
      inserts.push(row);
      return { error: null };
    },
  }),
};

async function main() {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const browserPath = require.resolve("../../src/lib/supabase-browser");
  require.cache[browserPath] = {
    id: browserPath,
    filename: browserPath,
    loaded: true,
    exports: { getSupabaseBrowserClient: () => fakeClient },
  } as unknown as NodeJS.Module;

  localStorage.setItem("casemate.active-workspace-id.v1", "owner-1:office-a");
  const wsModule = await import("../../src/lib/workspace-storage");
  const activeWs = wsModule.getActiveWorkspaceIdSync();

  const { logAccessEvent, logSignOut, markSignInPending, flushPendingSignIn } = await import("../../src/lib/activity-log");

  if (!activeWs) {
    // Workspace key name differs; find it.
    console.log("active workspace not set via casemate key; keys:", Object.keys(wsModule));
  }

  await logAccessEvent("chart.viewed", { patientId: "pf-demo-1" });
  await logAccessEvent("chart.viewed", { patientId: "pf-demo-1" }); // re-render
  await logAccessEvent("chart.viewed", { patientId: "pf-demo-1" }); // tab focus
  await logAccessEvent("chart.viewed", { patientId: "case-demo-2" });
  await logAccessEvent("file.viewed", { patientId: "pf-demo-1", fileId: "file-1" });
  await logAccessEvent("file.viewed", { patientId: "pf-demo-1", fileId: "file-1" });
  await logAccessEvent("file.downloaded", { patientId: "pf-demo-1", fileId: "file-1" });

  if (inserts.length === 0) {
    console.log("No inserts — workspace id key:", activeWs);
  }
  assert.equal(inserts.length, 4, `expected 4 rows, got ${inserts.length}`);
  assert.deepEqual(inserts.map((r) => r.action), ["chart.viewed", "chart.viewed", "file.viewed", "file.downloaded"]);
  const first = inserts[0];
  assert.equal(first.target, "Viewed Chart");
  assert.equal(first.patient_id, "pf-demo-1");
  assert.equal(first.patient_name, "");
  assert.equal(first.actor_user_id, "user-1");
  assert.deepEqual(first.details, {});
  assert.deepEqual(inserts[2].details, { fileId: "file-1" });
  const allowed = new Set([
    "workspace_id", "actor_user_id", "actor_email", "actor_label", "actor_role",
    "category", "action", "target", "patient_id", "patient_name", "details",
  ]);
  for (const r of inserts) for (const k of Object.keys(r)) assert.ok(allowed.has(k), `unexpected column ${k}`);
  console.log("ok - chart/file views write small rows and dedupe repeats");

  // Sign-in is remembered, then written once the workspace is known.
  markSignInPending();
  flushPendingSignIn();
  flushPendingSignIn();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(inserts.filter((r) => r.action === "auth.signed_in").length, 1);
  console.log("ok - sign-in recorded once");

  // Sign-out uses a keepalive request so it survives the page leaving.
  const calls: Array<{ url: string; init: RequestInit }> = [];
  g.fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status: 201 });
  };
  await logSignOut("auth.auto_signed_out");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://mock.local/rest/v1/audit_log");
  assert.equal(calls[0].init.keepalive, true);
  const body = JSON.parse(String(calls[0].init.body)) as Row;
  assert.equal(body.action, "auth.auto_signed_out");
  assert.equal(body.target, "Auto Signed Out");
  assert.equal(body.patient_name, "");
  console.log("ok - auto sign-out written with keepalive");

  console.log("\n3 passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
