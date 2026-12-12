/**
 * G.O.A.T. Connector: who is asking, and what they may see.
 *
 * Repeats the screen rules on the server (the database lets every active
 * member read the office's rows; the screens are what hide Billing etc.):
 *   page access = role grid (Settings → Roles & Permissions), capped by the
 *   office's module switches; owners and Admins get every page the office has
 *   on; hidden patient-page panels come from the member's hiddenSections plus
 *   the office-wide "hide" in Patient Page Sections.
 *
 * Unlike the browser, this FAILS CLOSED: any lookup error means "I can't
 * verify your access" and nothing is read.
 */
import type { PortalFeature } from "@/lib/plan-access";
import { effectiveAccessLevel, normalizePermissions, type AccessLevel, type MemberPermissions } from "@/lib/team-permissions";
import { isAdminTier, mergeStoredAccess, pageAccessFor, roleTierOf, type RoleTier } from "@/lib/admin-access";
import { normalizeModuleVisibility, type ModuleVisibility } from "@/lib/module-visibility";
import { normalizePatientPagePrefs, patientPagePanelKeys } from "@/lib/patient-page-prefs";

export interface McpAccess {
  roleTier: RoleTier;
  access: (feature: PortalFeature) => AccessLevel;
  canView: (feature: PortalFeature) => boolean;
  /** Patient-page panel hidden for this person (member hide or office-wide hide). */
  sectionHidden: (key: string) => boolean;
  /** Admin-only G.O.A.T. boxes (Appointment Check, Quick Biz, Case Review). */
  isAdmin: boolean;
}

export interface AccessInputs {
  /** The workspace_members row, or null when the caller is the owner. */
  member: { permissions: unknown } | null;
  moduleVisibility: unknown;
  /** casemate.admin-access.v1 (only rolePages are read; the delete password is ignored). */
  adminAccessRow: unknown;
  /** casemate.role-settings.v1 */
  roleSettingsRow: unknown;
  /** casemate.patient-page-prefs.v1 (office-wide "hide" per panel). */
  patientPagePrefsRow: unknown;
}

export function buildAccess(input: AccessInputs): McpAccess {
  const isMember = Boolean(input.member);
  const perms: MemberPermissions = isMember ? normalizePermissions(input.member!.permissions) : {};
  const rawPerms = (input.member?.permissions ?? {}) as Record<string, unknown>;
  const roleTier = roleTierOf({ isMember, officeAdmin: rawPerms.officeAdmin === true, permissions: perms });
  const fullAccess = isAdminTier(roleTier);
  const visibility: ModuleVisibility = normalizeModuleVisibility(input.moduleVisibility);
  const settings = mergeStoredAccess(input.adminAccessRow, input.roleSettingsRow);
  const prefs = normalizePatientPagePrefs(input.patientPagePrefsRow);
  const officeHidden = new Set(patientPagePanelKeys.filter((k) => prefs.mode[k] === "hide"));
  const memberHidden = new Set(perms.hiddenSections ?? []);

  // Same as WorkspaceAccessProvider.access (src/lib/workspace-access-context.tsx).
  const access = (feature: PortalFeature): AccessLevel => {
    const cap = effectiveAccessLevel(visibility, perms, true, feature);
    if (cap === "none") return "none";
    if (fullAccess) return cap;
    const byRole = pageAccessFor(roleTier, feature, settings);
    return cap === "view" && byRole === "edit" ? "view" : byRole;
  };
  return {
    roleTier,
    access,
    canView: (f) => access(f) !== "none",
    sectionHidden: (key) => officeHidden.has(key as never) || (!fullAccess && memberHidden.has(key)),
    isAdmin: fullAccess,
  };
}

/** Plain-words role name. */
export function roleLabel(tier: RoleTier): string {
  return tier === "owner" ? "Owner" : tier === "admin" ? "Admin" : tier === "manager" ? "Manager" : "Staff";
}

/** The pages the AI may describe, in nav order, with plain labels. */
export const MCP_AREAS: { feature: PortalFeature; label: string }[] = [
  { feature: "patients", label: "Patient List" },
  { feature: "appointments", label: "Schedule" },
  { feature: "encounters", label: "Encounters" },
  { feature: "billing", label: "Billing" },
  { feature: "contacts", label: "Contacts" },
  { feature: "keyDates", label: "Key Dates" },
  { feature: "myFiles", label: "My Files" },
  { feature: "messages", label: "Messages" },
  { feature: "statistics", label: "Statistics" },
  { feature: "settings", label: "Settings" },
];
