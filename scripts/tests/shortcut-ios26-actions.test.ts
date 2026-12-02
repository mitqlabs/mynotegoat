/**
 * Every opening If must carry a WFConditions row. Send Message names the
 * Messages app and takes the Get Dictionary Value text and phone
 * straight from the actions, like the old manual steps that worked.
 * Run: npx tsx scripts/tests/shortcut-ios26-actions.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildNamedShortcut } from "../../src/lib/shortcut-plist";

const built = spawnSync("python3", ["tools/build-shortcuts.py", "notegoat"], { encoding: "utf8" });
assert.equal(built.status, 0, built.stderr || built.stdout);

const named = buildNamedShortcut({
  token: `ngr_${"ab".repeat(32)}`,
  name: "NoteGoat",
  ruleId: "visits",
  origin: "https://www.mynotegoat.com",
});
const dir = mkdtempSync(join(tmpdir(), "notegoat-shortcut-"));
const namedPath = join(dir, "named.shortcut");
writeFileSync(namedPath, named);

const parsed = spawnSync("python3", ["-c", `
import json, plistlib, sys
files = sys.argv[1:]
out = []
for path in files:
    p = plistlib.load(open(path, "rb"))
    ifs = []
    sends = []
    for a in p["WFWorkflowActions"]:
        ident = a["WFWorkflowActionIdentifier"]
        params = a.get("WFWorkflowActionParameters", {})
        if ident == "is.workflow.actions.conditional" and params.get("WFControlFlowMode") == 0:
            conds = params.get("WFConditions") or {}
            value = conds.get("Value") or {}
            rows = value.get("WFActionParameterFilterTemplates") or []
            ifs.append({
                "top": "WFCondition" in params or "WFInput" in params,
                "serial": conds.get("WFSerializationType"),
                "rows": [{
                    "code": row.get("WFCondition"),
                    "compare": row.get("WFConditionalActionString"),
                    "inputType": (row.get("WFInput") or {}).get("Type"),
                    "hasVariable": "Variable" in (row.get("WFInput") or {}),
                    "valueType": (((row.get("WFInput") or {}).get("Variable") or {}).get("Value") or {}).get("Type"),
                    "varName": (((row.get("WFInput") or {}).get("Variable") or {}).get("Value") or {}).get("VariableName"),
                } for row in rows],
            })
        if ident == "is.workflow.actions.sendmessage":
            content = params.get("WFSendMessageContent") or {}
            recipients = params.get("WFSendMessageActionRecipients") or {}
            body = (content.get("Value") or {}).get("attachmentsByRange") or {}
            rec = recipients.get("Value") or {}
            sends.append({
                "contentType": content.get("WFSerializationType"),
                "contentSources": [item.get("OutputName") for item in body.values() if isinstance(item, dict)],
                "recipientType": recipients.get("WFSerializationType"),
                "recipientSource": rec.get("OutputName"),
                "messagesApp": (params.get("IntentAppDefinition") or {}).get("BundleIdentifier"),
            })
    out.append({"name": p.get("WFWorkflowName"), "ifs": ifs, "sends": sends})
print(json.dumps(out))
`, "public/shortcuts/NoteGoat.unsigned.shortcut", namedPath], { encoding: "utf8" });
assert.equal(parsed.status, 0, parsed.stderr);
const files = JSON.parse(parsed.stdout) as Array<{
  name: string;
  ifs: Array<{ top: boolean; serial: string; rows: Array<{ code: number; compare?: string; inputType: string; hasVariable: boolean; valueType?: string; varName?: string }> }>;
  sends: Array<{ contentType: string; contentSources: string[]; recipientType: string; recipientSource: string; messagesApp: string }>;
}>;
assert.equal(files.length, 2);
for (const file of files) {
  assert.equal(file.name, "NoteGoat", "the imported shortcut is named NoteGoat");
  assert.ok(file.ifs.length > 0, "the shortcut has an If");
  for (const item of file.ifs) {
    assert.equal(item.top, false, "do not mix the old top-level condition keys with WFConditions");
    assert.equal(item.serial, "WFContentPredicateTableTemplate");
    assert.equal(item.rows.length, 1);
    const row = item.rows[0];
    assert.equal(typeof row.code, "number");
    assert.ok(row.code === 4 || row.code === 100, `unexpected condition ${row.code}`);
    assert.equal(row.inputType, "Variable");
    assert.equal(row.hasVariable, true);
    if (row.code === 4) {
      assert.equal(typeof row.compare, "string");
      assert.ok(row.compare && row.compare.trim().length > 0, "an is condition needs a comparison");
      assert.equal(row.valueType, "Variable", "is conditions use a named variable, like Reply is STOP TEST");
      assert.ok(row.varName, "named variable");
    }
    if (row.compare === "yes") assert.equal(row.varName, "Send");
    if (row.compare === "STOP TEST") assert.equal(row.varName, "Reply");
  }
  assert.equal(file.sends.length, 1);
  const send = file.sends[0];
  assert.equal(send.contentType, "WFTextTokenString");
  // Same as the old manual steps: the Get Dictionary Value text goes straight in.
  assert.deepEqual(send.contentSources, ["Dictionary Value"]);
  assert.equal(send.recipientType, "WFTextTokenAttachment");
  assert.equal(send.recipientSource, "Dictionary Value", "the phone from Get Dictionary Value goes straight in");
  assert.equal(send.messagesApp, "com.apple.MobileSMS", "Send Message names the Messages app");
}

console.log("shortcut-ios26-actions: all checks passed");
