/**
 * Regression (12/17): address and marital status saved on the case page go to
 * the patient folder, while the patients table keeps the old (blank) columns.
 * A realtime reload of the patients table replaced the in-memory list with
 * those blank columns and never repainted the folder values, so the case page
 * showed Address / Marital Status empty and "Missing Info" again.
 * Mock data only.
 * Run: npx tsx scripts/tests/folder-overlay-realtime.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.NEXT_PUBLIC_PATIENT_FOLDERS = "on";

const store = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
(globalThis as Record<string, unknown>).window = globalThis;
(globalThis as Record<string, unknown>).localStorage = localStorage;

async function main() {
  const mock = await import("../../src/lib/mock-data");
  const runtime = await import("../../src/lib/patient-folder-runtime");
  const { missingInfoKeys } = await import("../../src/lib/missing-info");

  const id = "PT-TEST-OVERLAY-1";
  const tableRow = {
    id,
    fullName: "Sample, Jane",
    dob: "1987-01-15",
    sex: "Female",
    phone: "818-555-0100",
    email: "",
    address: "",
    attorney: "Self",
    caseStatus: "Active",
    dateOfLoss: "2026-11-29",
    lastUpdate: "2026-12-17",
    priority: "Normal",
  } as unknown as (typeof mock.patients)[number];

  // Folder record holds what staff saved: address + marital status.
  store.set(
    "casemate.patient-folders.v1",
    JSON.stringify({
      people: {
        [`pf-${id}`]: {
          folderId: `pf-${id}`,
          fullName: "Sample, Jane",
          dob: "1987-01-15",
          sex: "Female",
          phone: "818-555-0100",
          email: "",
          address: "100 Test St., Testville, CA 90000",
          maritalStatus: "Married",
          alerts: [],
          updatedAt: "2026-12-17T17:42:09.000Z",
        },
      },
      notes: [],
      todos: [],
    }),
  );

  const missingFor = (p: { maritalStatus?: string; address?: string }) =>
    missingInfoKeys({ lastName: "Sample", firstName: "Jane", dob: "01/15/1987", phone: "818-555-0100", sex: "Female", maritalStatus: p.maritalStatus, address: p.address });

  // Boot: table rows load, then the overlay paints folder values.
  mock.replacePatientsFromCloud([structuredClone(tableRow)]);
  runtime.installFolderPersonOverlay();
  let p = mock.getPatientById(id)!;
  assert.equal(p.address, "100 Test St., Testville, CA 90000", "boot overlay paints folder address");
  assert.equal(p.maritalStatus, "Married", "boot overlay paints folder marital status");

  // Realtime reload (e.g. after any save touches the patients row): table rows again.
  // The reload itself repaints folder values so the case page never sits on blanks.
  mock.replacePatientsFromCloud([structuredClone(tableRow)]);
  p = mock.getPatientById(id)!;
  assert.equal(p.address, "100 Test St., Testville, CA 90000", "patients reload repaints folder address");
  assert.equal(p.maritalStatus, "Married", "patients reload repaints folder marital status");

  runtime.installFolderPersonOverlay();
  p = mock.getPatientById(id)!;
  assert.equal(p.address, "100 Test St., Testville, CA 90000", "re-overlay restores folder address");
  assert.equal(p.maritalStatus, "Married", "re-overlay restores folder marital status");
  const missing = missingFor(p);
  for (const key of ["maritalStatus", "address1", "city", "state", "zip"]) {
    assert.ok(!missing.includes(key as never), `${key} no longer reported missing`);
  }

  // Both reload paths in the app must re-apply the overlay.
  const realtime = readFileSync("src/components/global-record-realtime.tsx", "utf8");
  const afterReplace = realtime.slice(realtime.indexOf("replacePatientsFromCloud(fresh)"));
  assert.match(afterReplace, /installFolderPersonOverlay\(\)/, "realtime patients reload re-applies the folder overlay");
  const boot = readFileSync("src/lib/cloud-state.ts", "utf8");
  const bootFn = boot.slice(boot.indexOf("async function bootstrapTableBackedEntities"));
  const bootBody = bootFn.slice(0, bootFn.indexOf("\n}\n"));
  const kvIdx = bootBody.indexOf('"casemate.patient-folders.v1"', bootBody.indexOf("Phases 4-8"));
  const lastOverlay = bootBody.lastIndexOf("installFolderPersonOverlay()");
  assert.ok(kvIdx > 0 && lastOverlay > kvIdx, "boot re-applies the folder overlay after the folder data loads");

  console.log("folder-overlay-realtime tests passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
