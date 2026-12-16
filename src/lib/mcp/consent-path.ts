/**
 * The only connector page the sign-in screen may send someone back to:
 * /mcp/consent with a well-formed authorization_id. Anything else is refused
 * (no open redirects).
 */
export const CONSENT_PATH = "/mcp/consent";

const ID = /^[A-Za-z0-9_-]{8,200}$/;

export function consentPathFor(authorizationId: string): string {
  return `${CONSENT_PATH}?authorization_id=${encodeURIComponent(authorizationId)}`;
}

export function safeConsentPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim();
  const m = /^\/mcp\/consent\?authorization_id=([^&#\s]+)$/.exec(v);
  if (!m || !ID.test(m[1])) return null;
  return consentPathFor(m[1]);
}

export function isConsentPath(path: string | null | undefined): boolean {
  return Boolean(path && safeConsentPath(path));
}
