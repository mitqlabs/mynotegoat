/**
 * /admin grouping by office. Made-up people only (no real accounts).
 * Run:  npx tsx scripts/tests/admin-offices.test.ts
 */
import assert from "node:assert/strict";
import {
  countOffices,
  groupAccountsByOffice,
  isOfficeCardOpen,
  officeMatchesSearch,
  officeMatchesStatus,
  pickOfficeSettings,
  signupNamesFromMetadata,
  teamLinkFromRow,
  OFFICE_NAME_FALLBACK,
  type AccountRow,
  type OfficeDirectory,
} from "../../src/lib/admin-offices";

const acct = (id: string, over: Partial<AccountRow> = {}): AccountRow => ({
  user_id: id, email: `${id}@example.test`, approval_status: "approved", plan_tier: "complete", is_admin: false,
  created_at: "2026-04-10T00:00:00Z", approved_at: "2026-04-10T00:00:00Z", stripe_customer_id: null, stripe_subscription_status: null, ...over,
});
const link = (owner: string, member: string, over: Record<string, unknown> = {}) =>
  teamLinkFromRow({ workspace_owner_id: owner, member_user_id: member, email: `${member}@example.test`, label: member.toUpperCase(), permissions: {}, created_at: "2026-09-08T00:00:00Z", ...over })!;

let passed = 0;
const test = (n: string, f: () => void) => { f(); passed++; console.log(`ok - ${n}`); };

const accounts = [
  acct("site", { is_admin: true }),
  acct("glen"),
  acct("owner", { created_at: "2026-04-11T00:00:00Z" }),
  acct("m1"), acct("m2", { approval_status: "suspended" }), acct("m3"),
  acct("demo", { created_at: "2026-11-23T00:00:00Z" }),
];
const directory: OfficeDirectory = {
  members: [
    link("owner", "m1", { permissions: { role: "Regional Manager", roleTier: "manager" } }),
    link("owner", "m2", { permissions: { officeAdmin: true, disabled: true } }),
    link("owner", "m3"),
  ],
  names: { owner: { fullName: "Dr. Owner", practiceName: "Owner Chiropractic" } },
  offices: { owner: { officeName: "Prime Example", doctorName: "Dr. Owner" }, demo: { officeName: "Demo Office", doctorName: "" } },
};

test("team logins nest under the owner's office; owners without a team still get an office", () => {
  const g = groupAccountsByOffice(accounts, directory);
  assert.equal(g.offices.length, 3);
  const o = g.offices.find((x) => x.owner?.user_id === "owner")!;
  assert.deepEqual(o.team.map((t) => t.userId), ["m1", "m2", "m3"]);
  assert.equal(g.offices.find((x) => x.owner?.user_id === "glen")!.team.length, 0);
  assert.equal(g.unassigned, null);
});
test("team users never appear as their own offices", () => {
  const g = groupAccountsByOffice(accounts, directory);
  for (const id of ["m1", "m2", "m3"]) assert.ok(!g.offices.some((x) => x.owner?.user_id === id));
});
test("the site admin is pinned apart and is not an office", () => {
  const g = groupAccountsByOffice(accounts, directory);
  assert.deepEqual(g.siteAdmins.map((a) => a.user_id), ["site"]);
  assert.ok(!g.offices.some((x) => x.owner?.is_admin));
});
test("office name: settings first, then sign-up practice name, then a clear fallback", () => {
  const g = groupAccountsByOffice(accounts, { ...directory, offices: {} });
  assert.equal(g.offices.find((x) => x.owner?.user_id === "owner")!.officeName, "Owner Chiropractic");
  assert.equal(g.offices.find((x) => x.owner?.user_id === "glen")!.officeName, OFFICE_NAME_FALLBACK);
  assert.equal(groupAccountsByOffice(accounts, directory).offices.find((x) => x.owner?.user_id === "owner")!.officeName, "Prime Example");
});
test("team role, access and deactivated state come through; a custom job title wins", () => {
  const team = groupAccountsByOffice(accounts, directory).offices.find((x) => x.owner?.user_id === "owner")!.team;
  assert.equal(team[0].role, "Regional Manager");
  assert.equal(team[0].access, "Manager");
  assert.equal(team[1].access, "Admin");
  assert.equal(team[1].disabled, true);
  assert.equal(team[1].status, "suspended");
  assert.equal(team[2].access, "");
});
test("a team member whose owner is not on the list goes to Unassigned, not hidden", () => {
  const dir = { ...directory, members: [...directory.members, link("ghost", "m4")] };
  const g = groupAccountsByOffice([...accounts, acct("m4")], dir);
  assert.deepEqual(g.unassigned?.loose.map((a) => a.user_id), ["m4"]);
});
test("if office details could not load, every non-admin login is Unassigned (no fake separate offices)", () => {
  const g = groupAccountsByOffice(accounts, null);
  assert.equal(g.offices.length, 0);
  assert.equal(g.unassigned?.loose.length, 6);
  assert.equal(g.siteAdmins.length, 1);
});
test("works with or without the sign-up names", () => {
  assert.deepEqual(signupNamesFromMetadata(undefined), { fullName: "", practiceName: "" });
  assert.deepEqual(signupNamesFromMetadata({ full_name: "  Dr.  A\u0000 B ", practice_name: 5 }), { fullName: "Dr. A B", practiceName: "" });
  const g = groupAccountsByOffice(accounts, { members: directory.members, names: {}, offices: {} });
  assert.equal(g.offices.find((x) => x.owner?.user_id === "owner")!.ownerName, "");
});
test("counts separate offices from team users and count an office by its owner", () => {
  const c = countOffices(groupAccountsByOffice(accounts, directory));
  assert.equal(c.offices, 3);
  assert.equal(c.teamUsers, 3);
  assert.equal(c.approved, 3);
  assert.equal(c.siteAdmins, 1);
  const c2 = countOffices(groupAccountsByOffice([...accounts.filter((a) => a.user_id !== "glen"), acct("glen", { approval_status: "pending" })], directory));
  assert.equal(c2.pending, 1);
});
test("status filter uses the owner's status, not a team member's", () => {
  const o = groupAccountsByOffice(accounts, directory).offices.find((x) => x.owner?.user_id === "owner")!;
  assert.equal(officeMatchesStatus(o, "approved"), true);
  assert.equal(officeMatchesStatus(o, "suspended"), false);
});
test("search finds an office by its owner, office name or any team user", () => {
  const o = groupAccountsByOffice(accounts, directory).offices.find((x) => x.owner?.user_id === "owner")!;
  for (const q of ["prime", "OWNER@", "regional manager", "m3@example", ""]) assert.equal(officeMatchesSearch(o, q), true, q);
  assert.equal(officeMatchesSearch(o, "nobody-here"), false);
});
test("main office is preferred when an owner has several office settings rows", () => {
  const picked = pickOfficeSettings([
    { workspace_id: "u1:second", officeName: "Second", doctorName: "" },
    { workspace_id: "u1:main-office", officeName: "Main", doctorName: "Dr. M" },
    { workspace_id: "u2:main-office", officeName: "", doctorName: "" },
  ]);
  assert.deepEqual(picked, { u1: { officeName: "Main", doctorName: "Dr. M" } });
});
test("team link parsing ignores rows without ids and bad permission shapes", () => {
  assert.equal(teamLinkFromRow({ workspace_owner_id: "a" }), null);
  const l = teamLinkFromRow({ workspace_owner_id: "a", member_user_id: "b", permissions: "oops", email: " X@Y.Z " })!;
  assert.equal(l.email, "x@y.z");
  assert.equal(l.roleTier, "");
});

test("office cards: collapsed by default, pending starts open, a hand choice wins, a search opens matches", () => {
  const approved = { key: "office:a", owner: acct("a") };
  const pending = { key: "office:p", owner: acct("p", { approval_status: "pending" }) };
  assert.equal(isOfficeCardOpen(approved, {}, false), false);
  assert.equal(isOfficeCardOpen(pending, {}, false), true);
  assert.equal(isOfficeCardOpen(pending, { "office:p": false }, false), false);
  assert.equal(isOfficeCardOpen(approved, { "office:a": true }, false), true);
  assert.equal(isOfficeCardOpen(approved, { "office:a": false }, true), true);
});

console.log(`${passed} passed`);
