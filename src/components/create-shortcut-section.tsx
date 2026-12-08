"use client";

/**
 * Text Reminders setup: a checklist (what to send, which days, what time), then one
 * button that adds the prebuilt signed shortcut ("Appt. & Bday"). The picks are saved
 * in the office's text settings; the shortcut asks NoteGoat what is due. The steps box
 * shows the picked time and days for the one automation Apple makes you create by hand.
 */

import { type ReactNode, useEffect, useRef, useState } from "react";
import { CollapsibleSection } from "@/components/collapsible-section";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { generateDeviceToken, hashDeviceToken } from "@/lib/reminder-automation";
import { copyTextNow } from "@/lib/copy-text-now";
import { APPLE_SHORTCUT_DEVICE_NOTE, canImportAppleShortcut, readSetupPlatform } from "@/lib/iphone-setup";
import { automationOnceSteps, automationSummary, clockWords, HOME_SCREEN_TIP, reminderChoices, withReminderChoices, WEEKDAY_SHORT } from "@/lib/text-rules";
import type { SmsTemplate } from "@/lib/sms-template-core";
import { isQuietHour, type SmsReminderSettings } from "@/lib/sms-reminders";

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

export function AutomationOnceSteps({ settings }: { settings: SmsReminderSettings }) {
  return (
    <div className="grid gap-2" data-testid="automation-once">
      <p className="text-lg font-bold text-[var(--text-main)]">Automation: Do These Steps Once!</p>
      <p className="text-base font-semibold text-[var(--text-main)]" data-testid="automation-summary">
        <BoldLine text={automationSummary(settings)} />
      </p>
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

/** The one prebuilt shortcut. It sends visit reminders and birthday texts. */
export const PRESET_SHORTCUT_NAME = "Appt. & Bday";

export function PresetShortcutRow({
  code,
  ready,
  busy,
  onOpen,
  onNewCode,
  onCopy,
  copyStatus,
  disabled = false,
}: {
  /** Nothing is picked yet, so there is nothing to add. */
  disabled?: boolean;
  code: string;
  ready: boolean;
  busy: boolean;
  onOpen: () => void;
  onNewCode: () => void;
  onCopy: () => void;
  copyStatus: "idle" | "copied" | "failed";
}) {
  return (
    <div className="grid gap-2" data-testid="preset-shortcut">
      <p className="text-lg font-bold text-[var(--text-main)]" data-testid="preset-shortcut-name">
        {PRESET_SHORTCUT_NAME}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button className={addButton} data-testid="add-to-device" disabled={busy || disabled} onClick={onOpen} type="button">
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
      </div>
      {copyStatus === "failed" ? (
        <p className="font-semibold text-[var(--text-main)]" data-testid="copy-device-code-error">
          {"Couldn't copy the code. Try again."}
        </p>
      ) : null}
    </div>
  );
}

function ChecklistStep({ n, title, done, children }: { n: number; title: string; done: string; children: ReactNode }) {
  return (
    <div className="grid gap-2" data-testid={`checklist-step-${n}`}>
      <p className="text-lg font-bold text-[var(--text-main)]">
        {n}. {title}
      </p>
      {children}
      <p className="text-sm font-semibold text-[var(--text-muted)]">{done}</p>
    </div>
  );
}

function CheckPill({ checked, label, onChange, testId }: { checked: boolean; label: string; onChange: (on: boolean) => void; testId: string }) {
  return (
    <label
      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-base font-semibold text-[var(--text-main)] ${checked ? "border-[var(--brand-primary)]" : "border-[var(--line-soft)]"} bg-[var(--bg-panel)]`}
    >
      <input checked={checked} className="h-4 w-4 accent-[var(--brand-primary)]" data-testid={testId} onChange={(event) => onChange(event.target.checked)} type="checkbox" />
      {label}
    </label>
  );
}

/**
 * One prebuilt shortcut for every saved text. No per-text shortcuts: the
 * NoteGoat shortcut already sends visit reminders and birthday texts. Saved
 * rules are read, never changed here.
 */
export function ShortcutsSection({
  settings,
  update,
  devices = [],
  workspaceId = "",
  onChanged,
  open,
  onToggle,
  savedCode,
}: {
  settings: SmsReminderSettings;
  /** Saves the checklist picks into the office's text settings. */
  update?: (patch: Partial<SmsReminderSettings>) => void;
  /** Kept for callers. */
  messages?: SmsTemplate[];
  devices?: { id: string; kind: string | null; revoked_at: string | null }[];
  workspaceId?: string;
  onChanged?: () => void;
  open: boolean;
  onToggle: (next: boolean) => void;
  savedCode?: string | null;
  howOpen?: boolean;
  /** Screenshot harness. Ignored: there is only the preset now. */
  forcedStep?: "list" | "template" | "when";
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copiedTimer = useRef<number | null>(null);
  const code = useSavedDeviceCode({ devices, workspaceId, savedCode, onChanged });

  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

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

  const choices = reminderChoices(settings);
  const anyPicked = choices.appointments || choices.birthdays;
  const apply = (change: Parameters<typeof withReminderChoices>[1]) => update?.(withReminderChoices(settings, change));
  const toggleDay = (day: number) => {
    const next = choices.days.includes(day) ? choices.days.filter((d) => d !== day) : [...choices.days, day];
    // At least one day stays ticked.
    if (next.length) apply({ days: next });
  };

  return (
    <CollapsibleSection onToggle={onToggle} open={open} testId="section-shortcuts" title="Shortcuts">
      <div className="grid gap-5" data-testid="reminder-checklist">
        <ChecklistStep done="You're done when at least one box is ticked." n={1} title="Pick what to send">
          <div className="flex flex-wrap gap-2">
            <CheckPill checked={choices.appointments} label="Appointment reminders" onChange={(on) => apply({ appointments: on })} testId="pick-appointments" />
            <CheckPill checked={choices.birthdays} label="Birthday texts" onChange={(on) => apply({ birthdays: on })} testId="pick-birthdays" />
          </div>
        </ChecklistStep>
        <ChecklistStep done="You're done when the days you want are ticked." n={2} title="Pick the days">
          <div className="flex flex-wrap gap-2" data-testid="pick-days">
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <CheckPill checked={choices.days.includes(day)} key={day} label={WEEKDAY_SHORT[day]} onChange={() => toggleDay(day)} testId={`pick-day-${day}`} />
            ))}
          </div>
        </ChecklistStep>
        <ChecklistStep done="You're done when the time you want shows." n={3} title="Pick the time">
          <select
            aria-label="Time"
            className="h-[42px] w-fit rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] px-3 text-base font-semibold text-[var(--text-main)]"
            data-testid="pick-time"
            onChange={(event) => apply({ hour: Number(event.target.value) })}
            value={choices.hour}
          >
            {Array.from({ length: 24 }, (_, hour) => (
              <option key={hour} value={hour}>
                {clockWords(hour)}
              </option>
            ))}
          </select>
          {isQuietHour(choices.hour, settings) ? (
            <p className="text-base font-semibold text-[var(--text-main)]" data-testid="quiet-time-warning">
              {`That time is inside quiet hours (${clockWords(settings.quietStartHour)} to ${clockWords(settings.quietEndHour)}), so nothing sends then. Pick a later time.`}
            </p>
          ) : null}
        </ChecklistStep>
        <ChecklistStep done={anyPicked ? "You're done when Shortcuts opens with NoteGoat." : "Tick a reminder in step 1 first."} n={4} title="Add the shortcut to your Device">
          <PresetShortcutRow
            busy={code.busy}
            code={code.code}
            copyStatus={copyStatus}
            disabled={!anyPicked}
            onCopy={copyCode}
            onNewCode={() => void code.getNewCode()}
            onOpen={code.openShortcut}
            ready={code.ready}
          />
        </ChecklistStep>
        {anyPicked ? (
          <div className="rounded-xl border border-[var(--line-soft)] p-3">
            <AutomationOnceSteps settings={settings} />
          </div>
        ) : null}
        {code.note ? <p className="font-semibold text-[var(--text-main)]">{code.note}</p> : null}
      </div>
    </CollapsibleSection>
  );
}
