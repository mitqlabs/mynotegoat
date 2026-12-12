/**
 * /admin groups logins by OFFICE.
 *
 * An office is one owner login (the person who signed up) plus the team logins that owner
 * created for staff. The link lives in `workspace_members` (workspace_owner_id -> member_user_id),
 * so no database change is needed. Pure helpers only: the page, the preview and the tests share them.
 *
 * Nothing here talks to the database. The API route that feeds it is read-only.
 */
import type { ApprovalStatus } from "@/lib/auth-access";

export interface AccountRow {
  user_id: string;
  email: string;
  approval_status: ApprovalStatus;
  plan_tier: string | null;
  is_admin: boolean;
  created_at: string;
  approved_at: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_status: string | null;
}

/** One workspace_members row, trimmed to what /admin shows. */
export interface TeamLink {
  ownerId: string;
  userId: string;
  email: string;
  /** workspace_members.label: the display name the owner typed. */
  label: string;
  /** Free-text job title, e.g. "Regional Manager". */
  role: string;
  roleTier: "admin" | "manager" | "staff" | "";
  officeAdmin: boolean;
  disabled: boolean;
  createdAt: string;
}

/** Sign-up names (auth user metadata) and the office name (Settings > Office) per owner. */
export interface OfficeDirectory {
  members: TeamLink[];
  /** By user id. Only present for accounts created after the sign-up names existed. */
  names: Record<string, { fullName: string; practiceName: string }>;
  /** By owner user id. Office Name and Doctor Name from the office's own settings. */
  offices: Record<string, { officeName: string; doctorName: string }>;
}

export interface TeamUser {
  userId: string;
  email: string;
  name: string;
  role: string;
  /** "Admin" | "Manager" | "Staff" | "" */
  access: string;
  /** null when this login has no account_profiles row. */
  status: ApprovalStatus | null;
  disabled: boolean;
  createdAt: string;
  approvedAt: string | null;
}

export type OfficeKind = "office" | "unassigned";

export interface OfficeGroup {
  key: string;
  kind: OfficeKind;
  /** The owner login. For "unassigned" this is null and the logins are in `loose`. */
  owner: AccountRow | null;
  officeName: string;
  ownerName: string;
  doctorName: string;
  team: TeamUser[];
  /** Logins we could not place in an office (only for kind "unassigned"). */
  loose: AccountRow[];
}

export interface OfficeGroups {
  siteAdmins: AccountRow[];
  offices: OfficeGroup[];
  /** null when every login was placed. */
  unassigned: OfficeGroup | null;
}

export const OFFICE_NAME_FALLBACK = "Office Name Not Set";

function clean(value: unknown, max = 120): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Read the sign-up names out of an auth user's user_metadata. Missing = "". Works with or without them. */
export function signupNamesFromMetadata(meta: unknown): { fullName: string; practiceName: string } {
  if (!meta || typeof meta !== "object") return { fullName: "", practiceName: "" };
  const row = meta as Record<string, unknown>;
  return { fullName: clean(row.full_name, 80), practiceName: clean(row.practice_name, 80) };
}

/** Turn one raw workspace_members row into a TeamLink. Returns null when it has no usable ids. */
export function teamLinkFromRow(row: Record<string, unknown>): TeamLink | null {
  const ownerId = typeof row.workspace_owner_id === "string" ? row.workspace_owner_id : "";
  const userId = typeof row.member_user_id === "string" ? row.member_user_id : "";
  if (!ownerId || !userId) return null;
  const perms =
    row.permissions && typeof row.permissions === "object" ? (row.permissions as Record<string, unknown>) : {};
  const tier = perms.roleTier;
  return {
    ownerId,
    userId,
    email: clean(row.email, 200).toLowerCase(),
    label: clean(row.label, 120),
    role: clean(perms.role, 80),
    roleTier: tier === "admin" || tier === "manager" || tier === "staff" ? tier : "",
    officeAdmin: perms.officeAdmin === true,
    disabled: perms.disabled === true,
    createdAt: typeof row.created_at === "string" ? row.created_at : "",
  };
}

/** Pick the office name for an owner from their office settings rows (main office first). */
export function pickOfficeSettings(
  rows: { workspace_id: string; officeName: string; doctorName: string }[],
): Record<string, { officeName: string; doctorName: string }> {
  const out: Record<string, { officeName: string; doctorName: string }> = {};
  const rank = (id: string) => (id.endsWith(":main-office") ? 0 : id.includes(":") ? 1 : 2);
  const sorted = [...rows].sort((a, b) => rank(a.workspace_id) - rank(b.workspace_id));
  for (const row of sorted) {
    const ownerId = row.workspace_id.split(":")[0];
    if (!ownerId) continue;
    const officeName = clean(row.officeName, 120);
    const doctorName = clean(row.doctorName, 120);
    if (!officeName && !doctorName) continue;
    const existing = out[ownerId];
    if (!existing) out[ownerId] = { officeName, doctorName };
    else {
      if (!existing.officeName && officeName) existing.officeName = officeName;
      if (!existing.doctorName && doctorName) existing.doctorName = doctorName;
    }
  }
  return out;
}

function accessLabel(link: TeamLink): string {
  if (link.roleTier === "admin" || (!link.roleTier && link.officeAdmin)) return "Admin";
  if (link.roleTier === "manager") return "Manager";
  if (link.roleTier === "staff") return "Staff";
  return "";
}

function teamUserFrom(link: TeamLink, profile: AccountRow | undefined, directory: OfficeDirectory): TeamUser {
  const signup = directory.names[link.userId];
  return {
    userId: link.userId,
    email: profile?.email || link.email,
    name: link.label || signup?.fullName || "",
    role: link.role,
    access: accessLabel(link),
    status: profile ? profile.approval_status : null,
    disabled: link.disabled,
    createdAt: profile?.created_at || link.createdAt,
    approvedAt: profile?.approved_at ?? null,
  };
}

/**
 * Group every login into offices.
 * - is_admin logins are the Site Admin, never an office.
 * - A login that is a team member of someone else's office is nested under that office.
 * - Every other login owns an office (with an empty team if nobody was added).
 * - A team member whose owner login is missing from the list goes to "Unassigned".
 * - Pass `directory = null` when the office details could not be loaded: everything that is not
 *   the Site Admin lands in "Unassigned" rather than being shown as many separate offices.
 */
export function groupAccountsByOffice(accounts: AccountRow[], directory: OfficeDirectory | null): OfficeGroups {
  const siteAdmins = accounts.filter((a) => a.is_admin);
  const rest = accounts.filter((a) => !a.is_admin);

  if (!directory) {
    return {
      siteAdmins,
      offices: [],
      unassigned: rest.length
        ? { key: "unassigned", kind: "unassigned", owner: null, officeName: "Unassigned", ownerName: "", doctorName: "", team: [], loose: rest }
        : null,
    };
  }

  const byId = new Map(accounts.map((a) => [a.user_id, a]));
  const memberIds = new Set(directory.members.map((m) => m.userId));
  const ownerIds = new Set(rest.filter((a) => !memberIds.has(a.user_id)).map((a) => a.user_id));

  const teamByOwner = new Map<string, TeamLink[]>();
  const orphans: TeamLink[] = [];
  for (const link of directory.members) {
    if (link.ownerId === link.userId) continue;
    if (ownerIds.has(link.ownerId)) {
      const list = teamByOwner.get(link.ownerId) ?? [];
      list.push(link);
      teamByOwner.set(link.ownerId, list);
    } else {
      orphans.push(link);
    }
  }

  const offices: OfficeGroup[] = [];
  for (const account of rest) {
    if (!ownerIds.has(account.user_id)) continue;
    const settings = directory.offices[account.user_id];
    const signup = directory.names[account.user_id];
    const links = (teamByOwner.get(account.user_id) ?? [])
      .map((link) => teamUserFrom(link, byId.get(link.userId), directory))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    offices.push({
      key: `office:${account.user_id}`,
      kind: "office",
      owner: account,
      officeName: settings?.officeName || signup?.practiceName || OFFICE_NAME_FALLBACK,
      ownerName: signup?.fullName || "",
      doctorName: settings?.doctorName || "",
      team: links,
      loose: [],
    });
  }
  offices.sort((a, b) => (b.owner?.created_at ?? "").localeCompare(a.owner?.created_at ?? ""));

  // Team members whose owner is not on the list, or who are listed as an owner of nobody we know.
  const loose: AccountRow[] = [];
  for (const link of orphans) {
    const profile = byId.get(link.userId);
    if (profile && !profile.is_admin) loose.push(profile);
  }
  const unassigned: OfficeGroup | null = loose.length
    ? { key: "unassigned", kind: "unassigned", owner: null, officeName: "Unassigned", ownerName: "", doctorName: "", team: [], loose }
    : null;

  return { siteAdmins, offices, unassigned };
}

export type StatusFilter = "all" | ApprovalStatus;

/** An office passes a status filter by its OWNER's status. Unassigned passes when any of its logins does. */
export function officeMatchesStatus(group: OfficeGroup, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (group.owner) return group.owner.approval_status === filter;
  return group.loose.some((a) => a.approval_status === filter);
}

/** Case-insensitive search over office name, owner, doctor and every team user. Empty search matches all. */
export function officeMatchesSearch(group: OfficeGroup, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay: string[] = [group.officeName, group.ownerName, group.doctorName];
  if (group.owner) hay.push(group.owner.email);
  for (const a of group.loose) hay.push(a.email);
  for (const t of group.team) hay.push(t.email, t.name, t.role, t.access);
  return hay.some((h) => h.toLowerCase().includes(q));
}

export function adminMatchesSearch(account: AccountRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || account.email.toLowerCase().includes(q) || "site admin".includes(q);
}

export interface OfficeCounts {
  offices: number;
  teamUsers: number;
  pending: number;
  approved: number;
  rejectedOrSuspended: number;
  siteAdmins: number;
  unassigned: number;
}

/** Counts offices and team users separately. An office counts by its owner's status. */
export function countOffices(groups: OfficeGroups): OfficeCounts {
  const owners = groups.offices.map((o) => o.owner!);
  return {
    offices: groups.offices.length,
    teamUsers: groups.offices.reduce((n, o) => n + o.team.length, 0),
    pending: owners.filter((a) => a.approval_status === "pending").length,
    approved: owners.filter((a) => a.approval_status === "approved").length,
    rejectedOrSuspended: owners.filter((a) => a.approval_status === "rejected" || a.approval_status === "suspended").length,
    siteAdmins: groups.siteAdmins.length,
    unassigned: groups.unassigned ? groups.unassigned.loose.length : 0,
  };
}

/** "past_due" -> "Past Due" */
export function titleCaseStatus(value: string): string {
  return value
    .replace(/_/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Is an office card open on /admin?
 * - Collapsed by default.
 * - A pending office starts open so it gets noticed.
 * - A search match opens its office.
 * - What the admin chose by hand (clicking the row, Expand All / Collapse All) wins over the default,
 *   but a search still opens every matching office.
 */
export function isOfficeCardOpen(
  group: Pick<OfficeGroup, "key" | "owner">,
  choice: Record<string, boolean>,
  searching: boolean,
): boolean {
  if (searching) return true;
  if (group.key in choice) return choice[group.key];
  return group.owner?.approval_status === "pending";
}
