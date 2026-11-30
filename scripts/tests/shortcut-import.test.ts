/**
 * iPhone shortcut import links.
 * Run: npx tsx scripts/tests/shortcut-import.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CANONICAL_SHORTCUT_ORIGIN,
  SIGNED_SHORTCUT_CONTENT_TYPE,
  SIGNED_SHORTCUT_PUBLIC_PATH,
  UNSIGNED_SHORTCUT_ERROR,
  buildShortcutLinks,
  genericShortcutLinks,
  icloudShortcutUrl,
  isSignedShortcut,
  shortcutFileHeaders,
  shortcutFileOrigin,
  signedShortcutHeaders,
} from "../../src/lib/shortcut-import";

const template = readFileSync("src/lib/shortcuts/NoteGoat.template.shortcut");
assert.equal(template.subarray(0, 6).toString("utf8"), "bplist");
assert.equal(isSignedShortcut(template), false, "the shipped shortcut is an unsigned plist");
assert.equal(isSignedShortcut(Uint8Array.from([0x41, 0x45, 0x41, 0x31, 0])), true);
assert.equal(isSignedShortcut(Uint8Array.from([0x3c, 0x70, 0x6c, 0x69])), false);

const unsigned = buildShortcutLinks({
  origin: "https://www.mynotegoat.com/",
  ticket: "ticket",
  name: "NoteGoat",
  signed: false,
});
assert.equal(unsigned.importUrl, undefined);
assert.equal(unsigned.error, UNSIGNED_SHORTCUT_ERROR);
assert.equal(unsigned.fileUrl, "https://www.mynotegoat.com/api/reminders/shortcut/NoteGoat.shortcut?t=ticket");

const signed = buildShortcutLinks({
  origin: "https://www.mynotegoat.com",
  ticket: "abc/def",
  name: "NoteGoat",
  signed: true,
  ruleId: "visits",
});
assert.equal(signed.importUrl, signed.fileUrl);
assert.equal(signed.importUrl!.startsWith("https://www.mynotegoat.com/"), true);
assert.equal(signed.importUrl!.includes("shortcuts://"), false);
assert.ok(signed.fileUrl.includes("/NoteGoat.shortcut?"));
assert.ok(signed.fileUrl.includes("rule=visits"));
assert.ok(signed.fileUrl.includes("t=abc%2Fdef"));

const link = "https://www.icloud.com/shortcuts/0123abcdEF";
assert.equal(icloudShortcutUrl(link), link);
assert.equal(icloudShortcutUrl("https://evil.example/shortcuts/0123abcdEF"), "");
assert.equal(icloudShortcutUrl("http://www.icloud.com/shortcuts/0123abcdEF"), "");
assert.equal(icloudShortcutUrl("https://www.icloud.com/shortcuts/api/records/0123abcdEF"), "");
const viaIcloud = buildShortcutLinks({
  origin: "https://www.mynotegoat.com",
  ticket: "ticket",
  name: "NoteGoat",
  signed: false,
  icloudUrl: "https://www.icloud.com/shortcuts/0123abcdEF",
});
assert.equal(viaIcloud.importUrl, "https://www.icloud.com/shortcuts/0123abcdEF");

const unsignedFile = readFileSync("public/shortcuts/NoteGoat.unsigned.shortcut");
assert.equal(isSignedShortcut(unsignedFile), false);
assert.ok(unsignedFile.includes("Paste the NoteGoat device code."));
const generic = genericShortcutLinks("https://www.mynotegoat.com/");
assert.equal(generic.fileUrl, `https://www.mynotegoat.com${SIGNED_SHORTCUT_PUBLIC_PATH}`);
assert.equal(generic.importUrl, generic.fileUrl);
assert.equal(generic.importUrl!.includes("shortcuts://"), false);
assert.equal(generic.error, undefined);
const genericIcloud = genericShortcutLinks("https://www.mynotegoat.com", "https://www.icloud.com/shortcuts/0123abcdEF");
assert.equal(genericIcloud.importUrl, "https://www.icloud.com/shortcuts/0123abcdEF");

assert.equal(shortcutFileOrigin("https://mynotegoat.com"), CANONICAL_SHORTCUT_ORIGIN);
assert.equal(shortcutFileOrigin("https://mynotegoat.com/"), CANONICAL_SHORTCUT_ORIGIN);
assert.equal(shortcutFileOrigin("http://mynotegoat.com"), CANONICAL_SHORTCUT_ORIGIN);
assert.equal(shortcutFileOrigin("http://www.mynotegoat.com/"), CANONICAL_SHORTCUT_ORIGIN);
assert.equal(shortcutFileOrigin("https://www.mynotegoat.com/"), CANONICAL_SHORTCUT_ORIGIN);
assert.equal(shortcutFileOrigin("http://localhost:3000/", "production"), "http://localhost:3000");
assert.equal(shortcutFileOrigin("http://127.0.0.1:3000", "production"), "http://127.0.0.1:3000");
assert.equal(shortcutFileOrigin("http://[::1]:3000", "production"), "http://[::1]:3000");

const previewHost = "https://mynotegoat-git-shortcut-import-link-mitqlabs.vercel.app";
assert.equal(shortcutFileOrigin(previewHost, "preview"), previewHost);
assert.equal(shortcutFileOrigin(previewHost, "production"), CANONICAL_SHORTCUT_ORIGIN);

const apexGeneric = genericShortcutLinks("https://mynotegoat.com/", undefined, "preview");
assert.equal(apexGeneric.fileUrl, `${CANONICAL_SHORTCUT_ORIGIN}${SIGNED_SHORTCUT_PUBLIC_PATH}`);
assert.equal(apexGeneric.importUrl, apexGeneric.fileUrl);
assert.equal(new URL(apexGeneric.fileUrl).hostname, "www.mynotegoat.com");
const previewGeneric = genericShortcutLinks(previewHost, undefined, "preview");
assert.equal(previewGeneric.fileUrl, `${previewHost}${SIGNED_SHORTCUT_PUBLIC_PATH}`);
assert.equal(previewGeneric.importUrl, previewGeneric.fileUrl);

const apexNamed = buildShortcutLinks({
  origin: "http://mynotegoat.com/",
  ticket: "abc/def",
  name: "NoteGoat – Birthdays 9 AM",
  signed: true,
  ruleId: "birthday",
  vercelEnv: "preview",
});
assert.equal(new URL(apexNamed.fileUrl).hostname, "www.mynotegoat.com");
assert.equal(apexNamed.fileUrl.startsWith(`${CANONICAL_SHORTCUT_ORIGIN}/api/reminders/shortcut/`), true);
assert.ok(apexNamed.fileUrl.includes("rule=birthday"));
assert.equal(apexNamed.importUrl, apexNamed.fileUrl);
const previewNamed = buildShortcutLinks({
  origin: previewHost,
  ticket: "ticket",
  name: "NoteGoat",
  signed: true,
  ruleId: "visits",
  vercelEnv: "preview",
});
assert.equal(new URL(previewNamed.fileUrl).origin, previewHost);
const localNamed = buildShortcutLinks({
  origin: "http://localhost:3000/",
  ticket: "ticket",
  name: "NoteGoat",
  signed: true,
  ruleId: "visits",
  vercelEnv: "production",
});
assert.equal(localNamed.fileUrl.startsWith("http://localhost:3000/api/reminders/shortcut/NoteGoat.shortcut?"), true);

const headers = shortcutFileHeaders("NoteGoat.shortcut");
assert.equal(headers["Content-Type"], SIGNED_SHORTCUT_CONTENT_TYPE);
assert.match(headers["Content-Disposition"], /^attachment; filename="NoteGoat\.shortcut"$/);
const signedHeaders = signedShortcutHeaders(25160);
assert.equal(signedHeaders["Content-Type"], SIGNED_SHORTCUT_CONTENT_TYPE);
assert.equal(signedHeaders["Content-Encoding"], "identity");
assert.equal(signedHeaders["Content-Length"], "25160");
assert.match(signedHeaders["Content-Disposition"], /^attachment; filename="NoteGoat\.shortcut"$/);
assert.match(readFileSync("src/app/api/shortcuts/[file]/route.ts", "utf8"), /signedShortcutHeaders/);
assert.doesNotMatch(readFileSync("vercel.json", "utf8"), /no-transform/);

const route = readFileSync("src/app/api/reminders/shortcut/route.ts", "utf8");
assert.match(route, /genericShortcutLinks/);
assert.match(route, /readSignedNoteGoatShortcut/);
assert.doesNotMatch(route, /shortcutForTicket/);
assert.doesNotMatch(route, /shortcuts:\/\/import-shortcut\?url=/);
assert.doesNotMatch(readFileSync("src/lib/shortcut-import.ts", "utf8"), /shortcuts:\/\/import-shortcut/);
const flow = readFileSync("src/components/messaging-setup-flow.tsx", "utf8");
assert.match(flow, /openShortcut\(body\.importUrl/);
assert.match(flow, /APPLE_SHORTCUT_DEVICE_NOTE/);
assert.match(flow, /Copy code/);
assert.match(flow, /Add the shortcut/);
assert.match(flow, /Open NoteGoat in Safari on the iPhone/);
assert.match(flow, /Optional: auto-handle STOP replies/);
assert.doesNotMatch(flow, /A Mac may not have Message/);

console.log("shortcut-import: all checks passed");
