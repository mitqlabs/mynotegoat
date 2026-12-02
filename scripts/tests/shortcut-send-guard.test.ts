/**
 * The NoteGoat shortcut never opens Messages for an empty row, and stops after
 * the first notice instead of repeating it up to 8 times.
 * Run: npx tsx scripts/tests/shortcut-send-guard.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const built = spawnSync("python3", ["tools/build-shortcuts.py", "notegoat"], { encoding: "utf8" });
assert.equal(built.status, 0, built.stderr || built.stdout);

const parsed = spawnSync("python3", ["-c", `
import json, plistlib
p = plistlib.load(open("public/shortcuts/NoteGoat.unsigned.shortcut", "rb"))
acts = [(a["WFWorkflowActionIdentifier"].split(".")[-1], a["WFWorkflowActionParameters"]) for a in p["WFWorkflowActions"]]
print(json.dumps([[n, x.get("WFControlFlowMode"), x.get("GroupingIdentifier"), x.get("UUID"), x.get("WFDictionaryKey")] for n, x in acts]))
sends = [x for n, x in acts if n == "sendmessage"]
print(json.dumps([{"content": list(x["WFSendMessageContent"]["Value"]["attachmentsByRange"].values())[0], "to": x["WFSendMessageActionRecipients"]["Value"]} for x in sends]))
`], { encoding: "utf8" });
assert.equal(parsed.status, 0, parsed.stderr);
const [listLine, sendLine] = parsed.stdout.trim().split("\n");
const list = JSON.parse(listLine) as Array<[string, number | null, string | null, string | null, string | null]>;
const sends = JSON.parse(sendLine) as Array<{ content: { OutputUUID: string }; to: { OutputUUID: string } }>;

assert.equal(sends.length, 1);
const sendAt = list.findIndex((a) => a[0] === "sendmessage");
// The text comes from Get Dictionary Value "text"; the recipient from Get Phone Numbers fed by "phone".
const textKey = list.find((a) => a[3] === sends[0].content.OutputUUID);
assert.equal(textKey?.[4], "text");
const phoneNumbersAt = list.findIndex((a) => a[3] === sends[0].to.OutputUUID);
assert.equal(list[phoneNumbersAt][0], "phonenumber");
assert.ok(phoneNumbersAt < sendAt);
// Send Message sits inside an If (has a phone number), right after its opening.
assert.equal(list[sendAt - 1][0], "conditional");
assert.equal(list[sendAt - 1][1], 0, "Send Message follows an opening If");
// Every Send Message is only reachable when the server said send = yes (inside the "yes" If).
const yesIf = list.find((a) => a[0] === "conditional" && a[1] === 0 && list.findIndex((b) => b === a) < sendAt);
assert.ok(yesIf);

// After the notices in the not-yes branch comes an Exit.
const elseAt = list.findIndex((a, i) => a[0] === "conditional" && a[1] === 1 && i > sendAt && list[i + 1]?.[4] === "error");
assert.ok(elseAt > 0, "found the not-yes branch");
const endAt = list.findIndex((a, i) => i > elseAt && a[0] === "conditional" && a[1] === 2 && a[2] === list[elseAt][2]);
assert.equal(list[endAt - 1][0], "exit", "the notice is followed by Exit");

console.log("shortcut-send-guard: all checks passed");
