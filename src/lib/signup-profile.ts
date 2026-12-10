/**
 * Name and practice name a new account gives at sign-up. Stored on the auth
 * user's metadata (full_name, practice_name), so no database migration is
 * needed. /admin reads them through /api/admin/account-names.
 * Pure: the sign-up form, the admin API, and the tests share it.
 */

export const SIGNUP_NAME_MAX = 80;

/** Trim, collapse spaces, drop control characters, cap the length. "" when nothing is left. */
export function cleanSignupName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SIGNUP_NAME_MAX);
}

export interface SignupProfile {
  fullName: string;
  practiceName: string;
}

/** Read the names out of an auth user's user_metadata. Missing = "". */
export function signupProfileFromMetadata(meta: unknown): SignupProfile {
  if (!meta || typeof meta !== "object") return { fullName: "", practiceName: "" };
  const row = meta as Record<string, unknown>;
  return { fullName: cleanSignupName(row.full_name), practiceName: cleanSignupName(row.practice_name) };
}

/**
 * Is there an email that tells a new account it was approved? None exists
 * today (approving on /admin only flips account_profiles.approval_status), so
 * the Pending Approval page must not promise one. Flip this only when such an
 * email is actually sent.
 */
export const APPROVAL_EMAIL_EXISTS = false;

export type PendingStatus = "pending" | "rejected" | "suspended";

/** Heading and wording for the Pending Approval page, by status. */
export function pendingCopy(status: string, approvalEmailExists: boolean = APPROVAL_EMAIL_EXISTS): { heading: string; body: string } {
  if (status === "rejected") {
    return {
      heading: "Account Not Approved",
      body: "This account was not approved. If you think this is a mistake, please reach out to us.",
    };
  }
  if (status === "suspended") {
    return {
      heading: "Account Suspended",
      body: "This account is paused for now, so it can't open the app. Please reach out to us to turn it back on.",
    };
  }
  return {
    heading: "Pending Approval",
    body: approvalEmailExists
      ? "Your email is verified. We'll email you once your account is approved."
      : "Your email is verified. An admin will review your account. Tap Refresh Status to check again.",
  };
}
