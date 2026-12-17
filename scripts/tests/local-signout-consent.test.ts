/**
 * Sign-out stays in this browser (scope "local"), so signing out or the idle
 * auto sign-out never disconnects G.O.A.T.+ or other devices (12/17 bug).
 * /mcp/consent asks for Sign In (and comes back) when the browser's sign-in
 * has ended, instead of saying "This Connect link has expired."
 * Made-up inputs only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/local-signout-consent.test.ts
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { consentErrorMeansSignedOut } from "../../src/lib/mcp/consent-errors";
import { consentPathFor, safeConsentPath } from "../../src/lib/mcp/consent-path";

let pass = 0;
function ok(name: string) {
  pass++;
  console.log("PASS", name);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

// a) Every .signOut( call in src/ passes { scope: "local" }.
{
  const calls: { file: string; call: string }[] = [];
  for (const file of walk("src")) {
    // Drop comments so documentation that mentions signOut() is not counted.
    const src = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const re = /\.signOut\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      // Capture the full argument list (balanced parentheses).
      let depth = 1;
      let i = m.index + m[0].length;
      const start = i;
      while (i < src.length && depth > 0) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")") depth--;
        i++;
      }
      calls.push({ file, call: src.slice(start, i - 1).replace(/\s+/g, " ").trim() });
    }
  }
  assert.ok(calls.length >= 5, `expected the known sign-out calls, found ${calls.length}`);
  const bad = calls.filter((c) => !/^\{\s*scope:\s*["']local["']\s*,?\s*\}$/.test(c.call));
  assert.deepEqual(bad, [], "every signOut() must use { scope: \"local\" }: " + JSON.stringify(bad));
  for (const f of ["src/lib/sign-out.ts", "src/app/(portal)/layout.tsx", "src/app/admin/layout.tsx", "src/app/auth/pending/page.tsx"]) {
    assert.ok(calls.some((c) => c.file === f), f + " sign-out call found");
  }
  ok(`all ${calls.length} signOut() calls in src/ use scope local`);
}

// The one shared sign-out path (Sign Out button + idle auto sign-out) is local.
{
  const s = readFileSync("src/lib/sign-out.ts", "utf8");
  assert.match(s, /signOut\(\{ scope: "local" \}\)/);
  ok("shared signOutAndClearBrowser uses scope local");
}

// b) /mcp/consent: signed out / session not found -> Sign In with return path.
{
  assert.equal(consentErrorMeansSignedOut({ status: 403, code: "session_not_found", message: "Session not found" }), true);
  assert.equal(consentErrorMeansSignedOut({ status: 403, message: "Session not found" }), true);
  assert.equal(consentErrorMeansSignedOut({ status: 401, message: "invalid claim: missing sub claim" }), true);
  assert.equal(consentErrorMeansSignedOut({ code: "bad_jwt", message: "invalid JWT" }), true);
  assert.equal(consentErrorMeansSignedOut({ code: "refresh_token_not_found" }), true);
  assert.equal(consentErrorMeansSignedOut({ name: "AuthSessionMissingError", message: "Auth session missing!" }), true);
  assert.equal(consentErrorMeansSignedOut({ message: "Auth session missing!" }), true);
  // A genuinely bad/expired link still shows "expired".
  assert.equal(consentErrorMeansSignedOut(null), false);
  assert.equal(consentErrorMeansSignedOut({ status: 404, message: "authorization not found" }), false);
  assert.equal(consentErrorMeansSignedOut({ status: 400, code: "validation_failed", message: "authorization expired" }), false);
  ok("consent error classifier: session errors -> Sign In, bad links -> expired");

  const client = readFileSync("src/app/mcp/consent/consent-client.tsx", "utf8");
  const signedOutCheck = client.indexOf("if (consentErrorMeansSignedOut(error))");
  const expiredMsg = client.indexOf("This Connect link has expired");
  assert.ok(signedOutCheck > 0 && signedOutCheck < expiredMsg, "session check runs before the expired message");
  assert.match(client.slice(signedOutCheck, expiredMsg), /setView\(\{ state: "signed-out" \}\)/);
  assert.match(client, /if \(!sessionData\.session\) \{\s*if \(alive\) setView\(\{ state: "signed-out" \}\)/);
  assert.match(client, /\/auth\/login\?next=\$\{encodeURIComponent\(consentPathFor\(authorizationId\)\)\}/);
  assert.equal(consentPathFor("mtujzlvs3kt53rhje3smfycrb27ooanu"), "/mcp/consent?authorization_id=mtujzlvs3kt53rhje3smfycrb27ooanu");
  assert.equal(safeConsentPath("/mcp/consent?authorization_id=mtujzlvs3kt53rhje3smfycrb27ooanu"), "/mcp/consent?authorization_id=mtujzlvs3kt53rhje3smfycrb27ooanu");
  ok("/mcp/consent shows Sign In (returning to the same link) when signed out or session not found");
}

console.log(`\n${pass} passed`);
