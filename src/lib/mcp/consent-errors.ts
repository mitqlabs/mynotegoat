/**
 * /mcp/consent: tell "this browser isn't signed in (any more)" apart from
 * "this Connect link is really expired".
 *
 * When another browser signed this login out everywhere (the old global
 * sign-out), this browser can still hold an old session, so getSession()
 * looks signed in, but getAuthorizationDetails() answers 403
 * "Session not found". That used to show "This Connect link has expired."
 * even though the link was fine. Now it shows Sign In and comes back here.
 */
export type ConsentLookupError = {
  status?: number;
  code?: string;
  message?: string;
  name?: string;
} | null | undefined;

const SESSION_CODES = new Set([
  "session_not_found",
  "session_expired",
  "bad_jwt",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "no_authorization",
]);

export function consentErrorMeansSignedOut(error: ConsentLookupError): boolean {
  if (!error) return false;
  if (error.code && SESSION_CODES.has(error.code)) return true;
  if (error.status === 401 || error.status === 403) return true;
  if (error.name === "AuthSessionMissingError") return true;
  const msg = (error.message || "").toLowerCase();
  return /session (not found|missing|expired)|auth session missing|jwt expired|invalid jwt|not signed in|invalid claim/.test(msg);
}
