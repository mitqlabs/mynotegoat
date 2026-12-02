/**
 * The NoteGoat shortcut reads one text per call from the top level of the
 * queue reply (phone, text, id), sends it with the phone straight from Get
 * Dictionary Value, acks only after Send Message, and stops the run (Exit)
 * on a skip or any not-yes reply, so it never loops.
 * Run: npx tsx scripts/tests/shortcut-send-guard.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const built = spawnSync("python3", ["tools/build-shortcuts.py", "notegoat"], { encoding: "utf8" });
assert.equal(built.status, 0, built.stderr || built.stdout);

const parsed = spawnSync("python3", ["-c", `
import json, plistlib
p = plistlib.load(open("public/shortcuts/NoteGoat.unsigned.shortcut", "rb"))
rows = []
for a in p["WFWorkflowActions"]:
    x = a["WFWorkflowActionParameters"]
    inp = ((x.get("WFInput") or {}).get("Value") or {})
    rows.append({
        "n": a["WFWorkflowActionIdentifier"].split(".")[-1],
        "mode": x.get("WFControlFlowMode"),
        "group": x.get("GroupingIdentifier"),
        "uuid": x.get("UUID"),
        "key": x.get("WFDictionaryKey"),
        "inVar": inp.get("VariableName"),
        "url": x.get("WFURL") if isinstance(x.get("WFURL"), str) else None,
        "send": {
            "content": list(x["WFSendMessageContent"]["Value"]["attachmentsByRange"].values())[0],
            "to": x["WFSendMessageActionRecipients"]["Value"],
            "app": x.get("IntentAppDefinition"),
        } if a["WFWorkflowActionIdentifier"].endswith("sendmessage") else None,
    })
print(json.dumps(rows))
`], { encoding: "utf8" });
assert.equal(parsed.status, 0, parsed.stderr);
type Row = { n: string; mode: number | null; group: string | null; uuid: string | null; key: string | null; inVar: string | null; url: string | null; send: { content: { OutputUUID: string; OutputName: string }; to: { OutputUUID: string; OutputName: string }; app: { BundleIdentifier: string } | null } | null };
const rows = JSON.parse(parsed.stdout) as Row[];

assert.ok(!rows.some((r) => r.n === "each"), "no Repeat with Each");
assert.ok(!rows.some((r) => r.inVar === "Repeat Item"), "nothing reads Repeat Item");
const fetch = rows.find((r) => r.url?.includes("/api/reminders/queue"));
assert.ok(fetch?.url?.includes("batch=1"), "one text per call");

const sendAt = rows.findIndex((r) => r.n === "sendmessage");
const send = rows[sendAt].send!;
assert.equal(send.app?.BundleIdentifier, "com.apple.MobileSMS");
const textFrom = rows.find((r) => r.uuid === send.content.OutputUUID)!;
const phoneFrom = rows.find((r) => r.uuid === send.to.OutputUUID)!;
assert.equal(textFrom.key, "text");
assert.equal(textFrom.inVar, "Queue");
assert.equal(send.content.OutputName, "Dictionary Value");
assert.equal(phoneFrom.key, "phone");
assert.equal(phoneFrom.inVar, "Queue");
assert.equal(send.to.OutputName, "Dictionary Value", "phone goes straight to Send Message");

// Guard: Send Message is the first action inside an If that opens right before it.
const guard = rows[sendAt - 1];
assert.equal(guard.n, "conditional");
assert.equal(guard.mode, 0);
const guardElse = rows.findIndex((r, i) => i > sendAt && r.group === guard.group && r.mode === 1);
const guardEnd = rows.findIndex((r, i) => i > sendAt && r.group === guard.group && r.mode === 2);
// Ack sits between Send Message and the guard's Otherwise, so a skip is never acked.
const ackAt = rows.findIndex((r) => r.url?.includes("/api/reminders/ack"));
assert.ok(ackAt > sendAt && ackAt < guardElse, "ack only after Send Message");
// The skip branch ends with Exit.
assert.equal(rows[guardEnd - 1].n, "exit", "a skip stops the run");

// The not-yes branch ends with Exit too.
const yesIf = rows.slice(0, sendAt).reverse().find((r) => r.n === "conditional" && r.mode === 0 && r.group !== guard.group)!;
const yesEnd = rows.findIndex((r) => r.group === yesIf.group && r.mode === 2);
assert.equal(rows[yesEnd - 1].n, "exit", "a not-yes reply stops the run");

console.log("shortcut-send-guard: all checks passed");
