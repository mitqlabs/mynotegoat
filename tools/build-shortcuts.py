#!/usr/bin/env python3
"""Builds the unsigned NoteGoat 'Send Reminders' Apple Shortcuts files.
No token is embedded: the code is asked for when the shortcut is added
(WFWorkflowImportQuestions). Run: python3 tools/build-shortcuts.py"""
import plistlib, uuid, pathlib, sys

ORIGIN = "https://www.mynotegoat.com"
OBJ = "\ufffc"
# One call hands out this many texts. The shortcut asks again until the
# server says send=no, so a killed run only leases one small batch.
BATCH = 5
LOOPS = 8
SETUP_AGAIN = "This Device needs to be set up again: open NoteGoat > Text Reminders > Add to this Device"
# Same length as a real device code (ngr_ + 64 hex). The download route
# swaps this for the office's code so nobody pastes it.
TOKEN_SLOT = "NG" + ("0" * 66)

def U(): return str(uuid.uuid4()).upper()
def act(ident, **p): return {"WFWorkflowActionIdentifier": ident, "WFWorkflowActionParameters": p}
def out(uid, name): return {"Type": "ActionOutput", "OutputUUID": uid, "OutputName": name}
def var(name, key=None):
    v = {"Type": "Variable", "VariableName": name}
    if key: v["Aggrandizements"] = [{"Type": "WFDictionaryValueVariableAggrandizement", "DictionaryKey": key}]
    return v
def att(v): return {"Value": v, "WFSerializationType": "WFTextTokenAttachment"}
def tstr(prefix, v=None, suffix=""):
    if v is None: return {"Value": {"string": prefix}, "WFSerializationType": "WFTextTokenString"}
    return {"Value": {"string": prefix + OBJ + suffix,
                      "attachmentsByRange": {"{%d, 1}" % len(prefix): v}},
            "WFSerializationType": "WFTextTokenString"}
def fields(items):
    return {"Value": {"WFDictionaryFieldValueItems": [
        {"WFItemType": 0, "WFKey": tstr(k), "WFValue": v} for k, v in items]},
        "WFSerializationType": "WFDictionaryFieldValue"}

MESSAGES_APP = {
    "BundleIdentifier": "com.apple.MobileSMS",
    "IntentClassName": "INSendMessageIntent",
    "Name": "Messages",
    "TeamIdentifier": "0000000000",
}

def condition_input(value):
    """iOS 26 If input. A bare token attachment imports as a blank Condition."""
    return {
        "Type": "Variable",
        "Variable": {"Value": value, "WFSerializationType": "WFTextTokenAttachment"},
    }

def conditions(value, code, compare=None):
    """One-row WFConditions table, the format iOS 26 shows in the Condition field."""
    row = {"WFCondition": code, "WFInput": condition_input(value)}
    if compare is not None:
        row["WFConditionalActionString"] = compare
    return {
        "Value": {
            "WFActionParameterFilterPrefix": 1,
            "WFContentPredicateBoundedDate": False,
            "WFActionParameterFilterTemplates": [row],
        },
        "WFSerializationType": "WFContentPredicateTableTemplate",
    }

def if_open(group, value, code, compare=None):
    return act(
        "is.workflow.actions.conditional",
        GroupingIdentifier=group,
        WFControlFlowMode=0,
        WFConditions=conditions(value, code, compare),
    )

def failed_fetch_notice():
    """send is not yes, or the queue call failed. Always show a notification."""
    err_if, msg_if = U(), U()
    d_err = U()
    return [
        act("is.workflow.actions.getvalueforkey", UUID=d_err, WFDictionaryKey="error",
            WFInput=att(var("Queue"))),
        if_open(err_if, out(d_err, "Dictionary Value"), 100),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat",
            WFNotificationActionBody=tstr("", out(d_err, "Dictionary Value"))),
        act("is.workflow.actions.conditional", GroupingIdentifier=err_if, WFControlFlowMode=1),
        if_open(msg_if, var("Message"), 100),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat",
            WFNotificationActionBody=tstr("", var("Message"))),
        act("is.workflow.actions.conditional", GroupingIdentifier=msg_if, WFControlFlowMode=1),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat",
            WFNotificationActionBody=tstr(SETUP_AGAIN)),
        act("is.workflow.actions.conditional", GroupingIdentifier=msg_if, WFControlFlowMode=2),
        act("is.workflow.actions.conditional", GroupingIdentifier=err_if, WFControlFlowMode=2),
        # One notice is enough. Without this the loop asks again and shows the
        # same quiet-hours notice up to 8 times.
        act("is.workflow.actions.exit"),
    ]


def build(name, query, notify_on_stop=False):
    """Fetch a small batch, text it, ack each one, then ask again.

    Stops as soon as the server says send=no. Send Message has Show When Run
    off so the automation does not sit on a Messages prompt. NoteGoat shows
    the error or message instead of exiting with nothing on screen.
    """
    auth = [("Authorization", tstr("Bearer ", var("Token")))]
    loop, iff, rep, guard = U(), U(), U(), U()
    tk, q, d_visit, d_msg, d_send, d_items, txt, ph, send_id, phnum_id = (U() for _ in range(10))
    acts = [
        act("is.workflow.actions.gettext", UUID=tk, WFTextActionText=""),  # index 0 = import question
        act("is.workflow.actions.setvariable", WFVariableName="Token",
            WFInput=att(out(tk, "Text"))),
        act("is.workflow.actions.repeat.count", GroupingIdentifier=loop, WFControlFlowMode=0, WFRepeatCount=LOOPS),
        act("is.workflow.actions.downloadurl", UUID=q, WFURL=f"{ORIGIN}/api/reminders/queue?{query}",
            WFHTTPMethod="GET", ShowHeaders=True, WFHTTPHeaders=fields(auth)),
        act("is.workflow.actions.setvariable", WFVariableName="Queue",
            WFInput=att(out(q, "Contents of URL"))),
        act("is.workflow.actions.getvalueforkey", UUID=d_visit, WFDictionaryKey="visitDate",
            WFInput=att(var("Queue"))),
        act("is.workflow.actions.setvariable", WFVariableName="VisitDate",
            WFInput=att(out(d_visit, "Dictionary Value"))),
        act("is.workflow.actions.getvalueforkey", UUID=d_msg, WFDictionaryKey="message",
            WFInput=att(var("Queue"))),
        act("is.workflow.actions.setvariable", WFVariableName="Message",
            WFInput=att(out(d_msg, "Dictionary Value"))),
        act("is.workflow.actions.getvalueforkey", UUID=d_send, WFDictionaryKey="send",
            WFInput=att(var("Queue"))),
        # Same shape as "Reply is STOP TEST". A raw Dictionary Value makes iOS 26
        # drop the comparison, so the screen says "If Dictionary Value is [blank]".
        act("is.workflow.actions.gettext", UUID=send_id,
            WFTextActionText=tstr("", out(d_send, "Dictionary Value"))),
        act("is.workflow.actions.setvariable", WFVariableName="Send",
            WFInput=att(out(send_id, "Text"))),
        if_open(iff, var("Send"), 4, "yes"),
        act("is.workflow.actions.getvalueforkey", UUID=d_items, WFDictionaryKey="items",
            WFInput=att(var("Queue"))),
        act("is.workflow.actions.repeat.each", GroupingIdentifier=rep, WFControlFlowMode=0,
            WFInput=att(out(d_items, "Dictionary Value"))),
        act("is.workflow.actions.getvalueforkey", UUID=txt, WFDictionaryKey="text",
            WFInput=att(var("Repeat Item"))),
        act("is.workflow.actions.getvalueforkey", UUID=ph, WFDictionaryKey="phone",
            WFInput=att(var("Repeat Item"))),
        # Same as the manual steps that worked: Get Dictionary Value text and
        # phone from Repeat Item, then hand those straight to Send Message. The
        # phone goes through Get Phone Numbers so Send Message gets a real
        # Phone Number, not plain Text.
        act("is.workflow.actions.detect.phonenumber", UUID=phnum_id,
            WFInput=att(out(ph, "Dictionary Value"))),
        # Apple's own exports name the Messages app on Send Message
        # (IntentAppDefinition) and point Recipients and Message straight at the
        # action outputs. Without them iOS 26 opens a blank compose sheet. Never
        # open Messages for a row that has no phone number.
        if_open(guard, out(phnum_id, "Phone Numbers"), 100),
        act("is.workflow.actions.sendmessage", ShowWhenRun=False,
            IntentAppDefinition=MESSAGES_APP,
            WFSendMessageContent=tstr("", out(txt, "Dictionary Value")),
            WFSendMessageActionRecipients=att(out(phnum_id, "Phone Numbers"))),
        act("is.workflow.actions.conditional", GroupingIdentifier=guard, WFControlFlowMode=1),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat",
            WFNotificationActionBody=tstr("A text had no phone number, so it was skipped.")),
        act("is.workflow.actions.conditional", GroupingIdentifier=guard, WFControlFlowMode=2),
        act("is.workflow.actions.downloadurl", UUID=U(), WFURL=f"{ORIGIN}/api/reminders/ack",
            WFHTTPMethod="POST", ShowHeaders=True, WFHTTPHeaders=fields(auth), WFHTTPBodyType="JSON",
            WFJSONValues=fields([("visitDate", tstr("", var("VisitDate"))),
                                 ("id", tstr("", var("Repeat Item", "id"))),
                                 ("status", tstr("sent"))])),
        act("is.workflow.actions.delay", WFDelayTime=2),
        act("is.workflow.actions.repeat.each", GroupingIdentifier=rep, WFControlFlowMode=2, UUID=U()),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat",
            WFNotificationActionBody=tstr("", var("Message"))),
        act("is.workflow.actions.conditional", GroupingIdentifier=iff, WFControlFlowMode=1),
        *(failed_fetch_notice() if notify_on_stop else [act("is.workflow.actions.exit")]),
        act("is.workflow.actions.conditional", GroupingIdentifier=iff, WFControlFlowMode=2),
        act("is.workflow.actions.repeat.count", GroupingIdentifier=loop, WFControlFlowMode=2, UUID=U()),
    ]
    wf = {
        "WFWorkflowName": name,
        "WFWorkflowClientVersion": "2302.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4292093695, "WFWorkflowIconGlyphNumber": 59511},
        "WFWorkflowTypes": [], "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowImportQuestions": [{"ActionIndex": 0, "Category": "Parameter", "DefaultValue": "",
            "ParameterKey": "WFTextActionText",
            "Text": "Paste your NoteGoat device code (starts with ngr_). Get it in NoteGoat › Settings › Text Reminders."}],
        "WFWorkflowActions": acts,
    }
    return wf

def post_inbound(auth, from_value, text_value):
    return act(
        "is.workflow.actions.downloadurl",
        UUID=U(),
        WFURL=f"{ORIGIN}/api/reminders/inbound",
        WFHTTPMethod="POST",
        ShowHeaders=True,
        WFHTTPHeaders=fields(auth),
        WFHTTPBodyType="JSON",
        WFJSONValues=fields([("from", from_value), ("text", text_value)]),
    )


def build_notegoat():
    """One shortcut for every office. The device code is an Import Question,
    so the signed file never contains a code and can be shared as-is."""
    auth = [("Authorization", tstr("Bearer ", var("Token")))]
    outer, inner = U(), U()
    tk, body, sender = U(), U(), U()
    shortcut_in = {"Type": "ExtensionInput"}
    # Reuse the send shortcut's actions, minus its own code question.
    send = build("NoteGoat", f"format=shortcut&force=1&batch={BATCH}", notify_on_stop=True)
    send_acts = send["WFWorkflowActions"][2:]
    acts = [
        act("is.workflow.actions.gettext", UUID=tk, WFTextActionText=""),
        act("is.workflow.actions.setvariable", WFVariableName="Token", WFInput=att(out(tk, "Text"))),
        # No message: send texts. A message (or the test words): report it.
        if_open(outer, shortcut_in, 100),
        act("is.workflow.actions.gettext", UUID=body, WFTextActionText=tstr("", shortcut_in)),
        act("is.workflow.actions.setvariable", WFVariableName="Reply", WFInput=att(out(body, "Text"))),
        if_open(inner, var("Reply"), 4, "STOP TEST"),
        post_inbound(auth, tstr("test"), tstr("STOP TEST")),
        act("is.workflow.actions.notification", WFNotificationActionTitle="NoteGoat", WFNotificationActionBody=tstr("Test received")),
        act("is.workflow.actions.conditional", GroupingIdentifier=inner, WFControlFlowMode=1),
        act(
            "is.workflow.actions.gettext",
            UUID=sender,
            WFTextActionText=tstr("", dict(shortcut_in, Aggrandizements=[
                {"Type": "WFPropertyVariableAggrandizement", "PropertyName": "Sender"},
            ])),
        ),
        post_inbound(auth, tstr("", out(sender, "Text")), tstr("", var("Reply"))),
        act("is.workflow.actions.conditional", GroupingIdentifier=inner, WFControlFlowMode=2),
        act("is.workflow.actions.conditional", GroupingIdentifier=outer, WFControlFlowMode=1),
        *send_acts,
        act("is.workflow.actions.conditional", GroupingIdentifier=outer, WFControlFlowMode=2),
    ]
    return {
        "WFWorkflowName": "NoteGoat",
        "WFWorkflowClientVersion": "2302.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4292093695, "WFWorkflowIconGlyphNumber": 59511},
        "WFWorkflowTypes": ["WFWorkflowTypeShowInShareSheet"],
        "WFWorkflowInputContentItemClasses": ["WFStringContentItem", "WFGenericFileContentItem"],
        "WFWorkflowNoInputBehavior": {"Name": "WFWorkflowNoInputBehaviorContinue"},
        "WFWorkflowImportQuestions": [{
            "ActionIndex": 0,
            "Category": "Parameter",
            "DefaultValue": "",
            "ParameterKey": "WFTextActionText",
            "Text": "Paste the NoteGoat device code.",
        }],
        "WFWorkflowActions": acts,
    }


def build_opt_out():
    """Run by a Message automation ("Message contains STOP", Run Immediately)
    with Shortcut Input = the message. POSTs {from: Sender, text: message} to
    /api/reminders/inbound. Never replies to the patient."""
    tk, sender, body = U(), U(), U()
    auth = [("Authorization", tstr("Bearer ", var("Token")))]
    inp = {"Type": "ExtensionInput"}
    acts = [
        act("is.workflow.actions.gettext", UUID=tk, WFTextActionText=""),  # index 0 = import question
        act("is.workflow.actions.setvariable", WFVariableName="Token", WFInput=att(out(tk, "Text"))),
        act("is.workflow.actions.gettext", UUID=sender, WFTextActionText=tstr("", dict(inp, Aggrandizements=[
            {"Type": "WFPropertyVariableAggrandizement", "PropertyName": "Sender"}]))),
        act("is.workflow.actions.gettext", UUID=body, WFTextActionText=tstr("", inp)),
        act("is.workflow.actions.downloadurl", UUID=U(), WFURL=f"{ORIGIN}/api/reminders/inbound",
            WFHTTPMethod="POST", ShowHeaders=True, WFHTTPHeaders=fields(auth), WFHTTPBodyType="JSON",
            WFJSONValues=fields([("from", tstr("", out(sender, "Text"))),
                                 ("text", tstr("", out(body, "Text")))])),
    ]
    return {
        "WFWorkflowName": "NoteGoat Opt-Out",
        "WFWorkflowClientVersion": "2302.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4282601983, "WFWorkflowIconGlyphNumber": 59511},
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": ["WFStringContentItem", "WFGenericFileContentItem"],
        "WFWorkflowImportQuestions": [{"ActionIndex": 0, "Category": "Parameter", "DefaultValue": "",
            "ParameterKey": "WFTextActionText",
            "Text": "Paste your NoteGoat device code (starts with ngr_). Get it in NoteGoat › Settings › Text Reminders."}],
        "WFWorkflowActions": acts,
    }

# Usage: build-shortcuts.py [send|opt-out ...]  (default: all). Rebuilding
# replaces a signed file with an unsigned one, so build only what changed.
only = set(sys.argv[1:]) or {"send", "opt-out", "notegoat"}
d = pathlib.Path(__file__).resolve().parent.parent / "public" / "shortcuts"
d.mkdir(parents=True, exist_ok=True)
for fname, name, query in [("Send-Reminders.shortcut", "Send Reminders", f"format=shortcut&batch={BATCH}"),
                           ("Send-Reminders-Now.shortcut", "Send Reminders Now", f"format=shortcut&force=1&batch={BATCH}")]:
    if "send" not in only: continue
    (d / fname).write_bytes(plistlib.dumps(build(name, query), fmt=plistlib.FMT_BINARY))
    print("wrote", d / fname)
if "opt-out" in only:
    (d / "NoteGoat-Opt-Out.shortcut").write_bytes(plistlib.dumps(build_opt_out(), fmt=plistlib.FMT_BINARY))
    print("wrote", d / "NoteGoat-Opt-Out.shortcut")
if "notegoat" in only:
    folder = pathlib.Path(__file__).resolve().parent.parent / "src" / "lib" / "shortcuts"
    folder.mkdir(parents=True, exist_ok=True)
    raw = plistlib.dumps(build_notegoat(), fmt=plistlib.FMT_BINARY)
    template = folder / "NoteGoat.template.shortcut"
    template.write_bytes(raw)
    public = pathlib.Path(__file__).resolve().parent.parent / "public" / "shortcuts"
    public.mkdir(parents=True, exist_ok=True)
    unsigned = public / "NoteGoat.unsigned.shortcut"
    unsigned.write_bytes(raw)
    print("wrote", template)
    print("wrote", unsigned)
    print("sign on a Mac: shortcuts sign --mode anyone -i public/shortcuts/NoteGoat.unsigned.shortcut -o public/shortcuts/NoteGoat.shortcut")
