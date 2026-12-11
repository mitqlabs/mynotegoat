/**
 * Logged-out pages (sign in, sign up, pending) always wear NoteGoat Blue
 * Light, even when Dark mode or another theme is saved in the browser.
 * Run: npx tsx scripts/tests/logged-out-light-theme.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { THEME_SCRIPT } from "../../src/lib/theme-script";
import { isLoggedOutPath } from "../../src/components/BrandApplier";

type Attrs = Record<string, string>;
function runBoot(pathname: string, store: Record<string, string>): Attrs {
  const attrs: Attrs = {};
  const root = {
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
    getAttribute: (k: string) => attrs[k] ?? null,
    style: { removeProperty: () => {}, setProperty: () => {} },
  };
  const localStorage = { getItem: (k: string) => (k in store ? store[k] : null) };
  const location = { pathname, search: "" };
  new Function("document", "localStorage", "location", "URLSearchParams", THEME_SCRIPT)(
    { documentElement: root }, localStorage, location, URLSearchParams,
  );
  return attrs;
}

const darkBlue = { "casemate.theme-tone.v1": "dark" };
const darkMine = { "casemate.theme-tone.v1": "dark", "casemate.brand.v1": JSON.stringify({ theme: "sunset" }) };

for (const path of ["/auth", "/auth/login", "/auth/signup", "/auth/pending", "/what-is-notegoat"]) {
  assert.equal(isLoggedOutPath(path), true, `${path} is a logged-out page`);
  for (const store of [darkBlue, darkMine]) {
    const a = runBoot(path, store);
    assert.equal(a["data-tone"], "light", `${path} boots in Light`);
    assert.equal(a["data-brand"], "blue", `${path} boots in NoteGoat Blue`);
  }
}

// Inside the app the saved choice still applies.
for (const path of ["/", "/patients", "/settings", "/authors"]) {
  assert.equal(isLoggedOutPath(path), false, `${path} is inside the app`);
  assert.equal(runBoot(path, darkBlue)["data-tone"], "dark", `${path} keeps Dark`);
}
assert.equal(runBoot("/patients", darkMine)["data-brand"], "sunset", "inside the app keeps the office theme");

// The sign-in card itself is unchanged.
const layout = readFileSync(new URL("../../src/app/auth/layout.tsx", import.meta.url), "utf8");
assert.ok(layout.includes("bg-white/75"), "auth card keeps its light-mode look");

console.log("logged-out-light-theme: ok");
