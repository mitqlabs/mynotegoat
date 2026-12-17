import assert from "node:assert/strict";

// Mock browser storage only.
const store = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as any).Event = class { constructor(public type: string) {} };

async function main() {
const m = await import("../../src/lib/contact-categories");
const dir = await import("../../src/lib/contact-directory");

// Existing office: nothing saved → exactly the five defaults.
assert.deepEqual(m.loadContactTopCategories().map((c: any) => c.label), ["Attorney", "Imaging Center", "Specialist", "Acute Care", "Insurance Agent"]);
assert.equal(m.migrateLegacyCategory("Pain Management").category, "Specialist");
assert.equal(m.migrateLegacyCategory("MRI").category, "Imaging Center");
assert.equal(m.migrateLegacyCategory("Attorney").category, "Attorney");

// Office adds "Chiropractor" and renames Specialist's label to "Specialists".
m.saveContactTopCategories([
  { key: "Attorney", label: "Attorney", builtIn: true },
  { key: "Imaging Center", label: "Imaging Center", builtIn: true },
  { key: "Specialist", label: "Specialists", builtIn: true },
  { key: "Chiropractor", label: "Chiropractor", builtIn: false },
  { key: "Pain Management", label: "Pain Management", builtIn: false },
]);
assert.equal(m.contactCategoryLabel("Specialist"), "Specialists");
assert.equal(m.migrateLegacyCategory("Specialist").category, "Specialist", "built-in key unchanged");
assert.equal(m.migrateLegacyCategory("Specialists").category, "Specialist", "renamed label maps back to key");
assert.equal(m.migrateLegacyCategory("Chiropractor").category, "Chiropractor");
assert.equal(m.migrateLegacyCategory("Pain Management").category, "Pain Management", "office-added category not folded into Specialist");
assert.equal(m.migrateLegacyCategory("Orthopedic").category, "Specialist", "legacy sub labels still fold");

const rows = dir.normalizeContactDirectory([
  { id: "1", name: "Dr. A", phone: "555-010-0001", category: "Chiropractor" },
  { id: "2", name: "Dr. B", phone: "555-010-0002", category: "Specialist", subCategory: "Orthopedic" },
]);
assert.equal(rows[0].category, "Chiropractor");
assert.equal(rows[1].category, "Specialist");

// Sub-categories under an office-added category survive a save/load.
m.saveContactSubCategories({ ...m.loadContactSubCategories(), Chiropractor: ["Sports"] });
assert.deepEqual(m.loadContactSubCategories().Chiropractor, ["Sports"]);
assert.deepEqual(m.loadContactSubCategories().Specialist, ["Pain Management", "Orthopedic", "Neurologist", "Mental Health"]);
console.log("ok");
}
main();
