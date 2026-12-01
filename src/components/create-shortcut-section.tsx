"use client";

/**
 * Text Reminders → the shortcut on a template.
 * One button opens the signed shortcut. The saved Device code sits beside it.
 */

import { useEffect, useRef, useState } from "react";
import { CollapsibleSection } from "@/components/collapsible-section";
import { appConfirm } from "@/components/app-dialog";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { generateDeviceToken, hashDeviceToken } from "@/lib/reminder-automation";
import { copyTextNow } from "@/lib/copy-text-now";
import { APPLE_SHORTCUT_DEVICE_NOTE, canImportAppleShortcut, readSetupPlatform } from "@/lib/iphone-setup";
import { automationOnceSteps, HOME_SCREEN_TIP, howItWorksLine, legacyRules, newRuleId, ruleWhen, shortcutName, withRules } from "@/lib/text-rules";
import type { SmsTemplate } from "@/lib/sms-template-core";
import type { SmsReminderSettings, TextRule, TextWhenKind } from "@/lib/sms-reminders";

/** Signed NoteGoat shortcut. Safari on iPhone, Shortcuts on a Mac. */
export const SIGNED_SHORTCUT_HREF = "/api/shortcuts/NoteGoat.shortcut";

/** What a shortcut row shows. The full saved code is only copied, never shown. */
export const MASKED_DEVICE_CODE = "ngr_***";

const addButton =
  "inline-flex items-center rounded-lg bg-[var(--brand-primary)] px-4 py-2 text-base font-semibold text-[var(--on-brand)] disabled:opacity-60";
const quietButton =
  "rounded-lg border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 py-1.5 text-sm font-semibold text-[var(--text-main)]";

type DeviceRef = { id: string; kind: string | null; revoked_at: string | null };

type ShortcutPayload = {
  importUrl?: string;
  deviceCode?: string | null;
  needsCode?: boolean;
  error?: string;
};

function deviceKind(): "mac" | "iphone" {
  if (typeof navigator === "undefined") return "iphone";
  return readSetupPlatform(navigator.userAgent, navigator.maxTouchPoints) === "mac" ? "mac" : "iphone";
}

function activeDevice(devices: DeviceRef[]): DeviceRef | null {
  const kind = deviceKind();
  return devices.find((row) => !row.revoked_at && row.kind === kind) ?? null;
}

async function postShortcut(body: Record<string, string | boolean>): Promise<{
  ok: boolean;
  importUrl: string;
  deviceCode: string;
  needsCode: boolean;
  error: string;
}> {
  const client = getSupabaseBrowserClient();
  if (!client) return { ok: false, importUrl: "", deviceCode: "", needsCode: false, error: "Sign in on this Device first." };
  const { data: session } = await client.auth.getSession();
  const response = await fetch("/api/reminders/shortcut", {
    method: "POST",
    headers: { Authorization: `Bearer ${session.session?.access_token ?? ""}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as ShortcutPayload;
  return {
    ok: response.ok,
    importUrl: payload.importUrl || "",
    deviceCode: typeof payload.deviceCode === "string" ? payload.deviceCode : "",
    needsCode: Boolean(payload.needsCode),
    error: payload.error || "",
  };
}

export function useSavedDeviceCode({
  devices,
  workspaceId,
  savedCode,
  onChanged,
}: {
  devices: DeviceRef[];
  workspaceId: string;
  /** Screenshot harness. A string is a saved code. null means there is no saved code. Omit to load it. */
  savedCode?: string | null;
  onChanged?: () => void;
}) {
  const [deviceCode, setDeviceCode] = useState(savedCode ?? "");
  const [needsCode, setNeedsCode] = useState(savedCode === null);
  const [loaded, setLoaded] = useState(savedCode !== undefined);
  const [importUrl, setImportUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const deviceId = activeDevice(devices)?.id ?? "";
  const frozen = savedCode !== undefined;
  const code = frozen ? (savedCode ?? "") : deviceCode;
  const ready = frozen || loaded || !workspaceId;

  useEffect(() => {
    if (frozen || !deviceId || !workspaceId) return;
    let cancel = false;
    void postShortcut({ deviceId }).then((payload) => {
      if (cancel) return;
      if (payload.deviceCode) setDeviceCode(payload.deviceCode);
      setNeedsCode(payload.needsCode && !payload.deviceCode);
      if (payload.importUrl) setImportUrl(payload.importUrl);
      setLoaded(true);
    });
    return () => {
      cancel = true;
    };
  }, [frozen, deviceId, workspaceId]);

  const openShortcut = () => {
    setNote("");
    if (typeof navigator !== "undefined" && !canImportAppleShortcut(navigator.userAgent, navigator.maxTouchPoints)) {
      setNote(APPLE_SHORTCUT_DEVICE_NOTE);
      return;
    }
    window.location.href = importUrl || SIGNED_SHORTCUT_HREF;
  };

  const showSaved = (payload: { ok: boolean; deviceCode: string; error: string }, replaced: boolean) => {
    if (!payload.ok || !payload.deviceCode) {
      setNote(payload.error || "Couldn't save the code. Try again.");
      return;
    }
    setDeviceCode(payload.deviceCode);
    setNeedsCode(false);
    setNote(replaced ? "Older shortcuts on this Device must be re-added." : "");
  };

  const getNewCode = async () => {
    setNote("");
    const client = getSupabaseBrowserClient();
    if (!client || !workspaceId) {
      setNote("Sign in on this Device first.");
      return;
    }
    setBusy(true);
    const kindName = deviceKind();
    let device = activeDevice(devices);
    if (!device) {
      const posted = generateDeviceToken();
      const tokenHash = await hashDeviceToken(posted);
      const inserted = await client
        .from("reminder_devices")
        .insert({
          workspace_id: workspaceId,
          name: kindName === "mac" ? "Office iMac" : "Office Device",
          kind: kindName,
          is_primary: kindName === "iphone" || !devices.some((row) => !row.revoked_at),
          token_hash: tokenHash,
        })
        .select("id")
        .single();
      if (inserted.error || !inserted.data) {
        setBusy(false);
        setNote("Couldn't add the Device. Try again.");
        return;
      }
      device = { id: inserted.data.id, kind: kindName, revoked_at: null };
      onChanged?.();
      const payload = await postShortcut({ deviceId: device.id, token: posted });
      setBusy(false);
      if (payload.importUrl) setImportUrl(payload.importUrl);
      showSaved(payload, false);
      return;
    }
    const payload = await postShortcut({ deviceId: device.id, replaceCode: true });
    setBusy(false);
    if (payload.importUrl) setImportUrl(payload.importUrl);
    showSaved(payload, true);
  };

  return { code, ready, busy, note, needsCode: frozen ? savedCode === null : needsCode, openShortcut, getNewCode, hasDevice: Boolean(deviceId) };
}

function BoldLine({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        const bold = part.match(/^\*\*([^*]+)\*\*$/);
        return bold ? <b key={index}>{bold[1]}</b> : <span key={index}>{part}</span>;
      })}
    </>
  );
}

export function HowItWorksLine({ settings }: { settings: SmsReminderSettings }) {
  return (
    <p className="text-base font-semibold text-[var(--text-main)]" data-testid="how-it-works">
      {howItWorksLine(settings)}
    </p>
  );
}

export function AutomationOnceSteps({ settings }: { settings: SmsReminderSettings }) {
  return (
    <div className="grid gap-2" data-testid="automation-once">
      <p className="text-lg font-bold text-[var(--text-main)]">Automation: Do These Steps Once!</p>
      <ol className="list-decimal space-y-2 pl-5 text-base font-semibold text-[var(--text-main)]">
        {automationOnceSteps(settings).map((step) => (
          <li key={step}>
            <BoldLine text={step} />
          </li>
        ))}
      </ol>
      <p className="text-base font-semibold text-[var(--text-main)]" data-testid="home-screen-tip">
        <BoldLine text={HOME_SCREEN_TIP} />
      </p>
    </div>
  );
}

export function ShortcutAddRow({
  templateName,
  rule,
  code,
  ready,
  busy,
  onOpen,
  onNewCode,
  onCopy,
  onDelete,
  copyStatus,
}: {
  templateName: string;
  rule: TextRule;
  code: string;
  ready: boolean;
  busy: boolean;
  onOpen: () => void;
  onNewCode: () => void;
  onCopy: () => void;
  onDelete: () => void;
  copyStatus: "idle" | "copied" | "failed";
}) {
  return (
    <div className="grid gap-2 border-b border-[var(--line-soft)] pb-3" data-testid="shortcut-row">
      <p className="text-lg font-bold text-[var(--text-main)]" data-testid="shortcut-template">
        {templateName}
      </p>
      <p className="text-lg font-bold text-[var(--text-main)]">{ruleWhen(rule)}</p>
      <div className="flex flex-wrap items-center gap-3">
      <button className={addButton} data-testid="add-to-device" disabled={busy} onClick={onOpen} type="button">
        Add to iPhone/iMac
      </button>
      {code ? (
        <>
          <code className="font-mono text-sm text-[var(--text-main)]" data-testid="device-code">
            {MASKED_DEVICE_CODE}
          </code>
          <button className={quietButton} data-testid="copy-device-code" onClick={onCopy} type="button">
            {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Couldn't copy" : "Copy Code"}
          </button>
        </>
      ) : ready ? (
        <button className={quietButton} data-testid="get-new-code" disabled={busy} onClick={onNewCode} type="button">
          {busy ? "Saving…" : "Get a new code"}
        </button>
      ) : null}
      <button className="text-base font-semibold text-[var(--text-main)]" onClick={onDelete} type="button">
        Delete
      </button>
      </div>
      {copyStatus === "failed" ? (
        <p className="font-semibold text-[var(--text-main)]" data-testid="copy-device-code-error">
          Couldn't copy the code. Try again.
        </p>
      ) : null}
    </div>
  );
}

const WHEN: { kind: TextWhenKind; label: string }[] = [
  { kind: "day-before", label: "Day before the visit" },
  { kind: "birthday", label: "Birthdays" },
  { kind: "open-day", label: "Days the office is open" },
  { kind: "hours-before", label: "24 hours before the visit" },
];

const HOURS = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

function hourChoice(hour: number): string {
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${shown} ${hour >= 12 ? "PM" : "AM"}`;
}

const choiceButton = "rounded-lg border border-[var(--line-soft)] bg-[var(--bg-panel)] px-4 py-3 text-left text-lg font-bold text-[var(--text-main)]";
const field = "h-[42px] rounded-xl border border-[var(--line-soft)] bg-[var(--field-bg)] px-3 text-base font-semibold text-[var(--text-main)]";

export function ShortcutsSection({
  settings,
  update,
  messages,
  devices = [],
  workspaceId = "",
  onChanged,
  open,
  onToggle,
  savedCode,
  forcedStep,
}: {
  settings: SmsReminderSettings;
  update: (patch: Partial<SmsReminderSettings>) => void;
  messages: SmsTemplate[];
  devices?: { id: string; kind: string | null; revoked_at: string | null }[];
  workspaceId?: string;
  onChanged?: () => void;
  open: boolean;
  onToggle: (next: boolean) => void;
  savedCode?: string | null;
  howOpen?: boolean;
  /** Screenshot harness. */
  forcedStep?: "list" | "template" | "when";
}) {
  const saved = messages.filter((message) => !message.deleted);
  const rules = settings.rules ?? legacyRules(settings);
  const [step, setStep] = useState<"list" | "template" | "when">(forcedStep ?? "list");
  const [templateId, setTemplateId] = useState(forcedStep === "when" ? (saved[0]?.id ?? "") : "");
  const [kind, setKind] = useState<TextWhenKind>("day-before");
  const [hour, setHour] = useState(8);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copiedTimer = useRef<number | null>(null);
  const code = useSavedDeviceCode({ devices, workspaceId, savedCode, onChanged });

  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  const saveRules = (next: TextRule[]) => update(withRules(settings, next));

  const begin = () => {
    if (saved.length === 0) {
      window.dispatchEvent(new Event("notegoat:open-sms-templates"));
      document.getElementById("settings-sms-templates")?.scrollIntoView({ behavior: "smooth", block: "start" });
      // Wait for the SMS / Text Templates section to open and mount before creating a message.
      window.setTimeout(() => window.dispatchEvent(new Event("notegoat:new-text-template")), 100);
      return;
    }
    setTemplateId("");
    setStep("template");
  };

  const create = () => {
    if (!templateId) return;
    const nextRule: TextRule = { id: newRuleId(), templateId, on: true, kind, hour };
    nextRule.shortcutName = shortcutName(nextRule);
    saveRules([...rules, nextRule]);
    setStep("list");
  };

  const remove = async (rule: TextRule) => {
    if (!(await appConfirm("Delete this shortcut?", { confirmLabel: "Delete", danger: true }))) return;
    saveRules(rules.filter((item) => item.id !== rule.id));
  };

  const finishCopy = (ok: boolean) => {
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    if (ok) {
      setCopyStatus("copied");
      copiedTimer.current = window.setTimeout(() => setCopyStatus("idle"), 1500);
    } else {
      setCopyStatus("failed");
      copiedTimer.current = window.setTimeout(() => setCopyStatus("idle"), 2500);
    }
  };

  const copyCode = () => {
    // Copy in this tap. Do not await or fetch first: iOS Safari drops the gesture.
    if (!code.code) {
      finishCopy(false);
      return;
    }
    finishCopy(copyTextNow(code.code));
  };

  const nameOf = (id: string) => saved.find((message) => message.id === id)?.name ?? "Template";

  let body = null;
  if (step === "template") {
    body = (
      <div className="grid gap-3" data-testid="shortcut-choose">
        {saved.map((message) => (
          <button
            className={choiceButton}
            key={message.id}
            onClick={() => {
              setTemplateId(message.id);
              setKind(/birthday/i.test(message.name) ? "birthday" : "day-before");
              setHour(8);
              setStep("when");
            }}
            type="button"
          >
            {message.name}
          </button>
        ))}
        <button className="text-base font-semibold text-[var(--text-main)]" onClick={() => setStep("list")} type="button">
          Back
        </button>
      </div>
    );
  } else if (step === "when") {
    body = (
      <div className="grid gap-3" data-testid="shortcut-when">
        <p className="text-lg font-bold text-[var(--text-main)]">{nameOf(templateId)}</p>
        <select aria-label="Send when" className={field} onChange={(event) => setKind(event.target.value as TextWhenKind)} value={kind}>
          {WHEN.map((choice) => (
            <option key={choice.kind} value={choice.kind}>
              {choice.label}
            </option>
          ))}
        </select>
        <select aria-label="Time" className={field} onChange={(event) => setHour(Number(event.target.value))} value={hour}>
          {HOURS.map((value) => (
            <option key={value} value={value}>
              {hourChoice(value)}
            </option>
          ))}
        </select>
        <button className={addButton} data-testid="create-shortcut" disabled={!templateId} onClick={create} type="button">
          Create Shortcut
        </button>
        <button className="text-base font-semibold text-[var(--text-main)]" onClick={() => setStep("template")} type="button">
          Back
        </button>
      </div>
    );
  } else {
    body = (
      <div className="grid gap-3" data-testid="shortcut-list">
        {rules.map((rule) => (
          <ShortcutAddRow
            busy={code.busy}
            code={code.code}
            copyStatus={copyStatus}
            key={rule.id}
            onCopy={copyCode}
            onDelete={() => void remove(rule)}
            onNewCode={() => void code.getNewCode()}
            onOpen={code.openShortcut}
            ready={code.ready}
            rule={rule}
            templateName={nameOf(rule.templateId)}
          />
        ))}
        <button className={`${addButton} justify-center`} data-testid="create-shortcut-start" onClick={begin} type="button">
          Create Shortcut
        </button>
      </div>
    );
  }

  return (
    <CollapsibleSection onToggle={onToggle} open={open} testId="section-shortcuts" title="Shortcuts">
      <div className="grid gap-3">
        <HowItWorksLine settings={settings} />
        {body}
        <AutomationOnceSteps settings={settings} />
        {code.note ? <p className="font-semibold text-[var(--text-main)]">{code.note}</p> : null}
      </div>
    </CollapsibleSection>
  );
}
