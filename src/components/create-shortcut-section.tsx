"use client";

/**
 * Text Reminders → the shortcut on a template.
 * One button opens the signed shortcut. The saved Device code sits beside it.
 */

import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { generateDeviceToken, hashDeviceToken } from "@/lib/reminder-automation";
import { APPLE_SHORTCUT_DEVICE_NOTE, canImportAppleShortcut, readSetupPlatform } from "@/lib/iphone-setup";
import { ruleWhen } from "@/lib/text-rules";
import type { TextRule } from "@/lib/sms-reminders";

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

export function AutomationHint({ hasDevice, startOpen = false }: { hasDevice: boolean; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const line = hasDevice
    ? "A NoteGoat automation is already on this Device. Don't make another."
    : "Make one Shortcuts automation that runs NoteGoat daily.";
  const press = deviceKind() === "mac" ? "Click" : "Tap";
  return (
    <p className="text-base font-semibold text-[var(--text-main)]" data-testid="automation-line">
      {line}{" "}
      <button className="font-semibold underline" data-testid="automation-how" onClick={() => setOpen((value) => !value)} type="button">
        How?
      </button>
      {open ? (
        <span className="mt-1 block" data-testid="automation-how-text">
          {press} the Run Shortcut menu at the top. Choose the one that runs without asking. If one is already there, {press.toLowerCase()} Search at the bottom, type Run Shortcut, and pick NoteGoat.
        </span>
      ) : null}
    </p>
  );
}

export function ShortcutAddRow({
  rule,
  code,
  ready,
  busy,
  onOpen,
  onNewCode,
  onCopy,
  copied,
}: {
  rule: TextRule;
  code: string;
  ready: boolean;
  busy: boolean;
  onOpen: () => void;
  onNewCode: () => void;
  onCopy: () => void;
  copied: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="shortcut-row">
      <span className="text-lg font-bold text-[var(--text-main)]">{ruleWhen(rule)}</span>
      <button className={addButton} data-testid="add-to-device" disabled={busy} onClick={onOpen} type="button">
        Add to iPhone/iMac
      </button>
      {code ? (
        <>
          <code className="font-mono text-sm text-[var(--text-main)]" data-testid="device-code">
            {MASKED_DEVICE_CODE}
          </code>
          <button className={quietButton} data-testid="copy-device-code" onClick={onCopy} type="button">
            {copied ? "Copied" : "Copy Code"}
          </button>
        </>
      ) : ready ? (
        <button className={quietButton} data-testid="get-new-code" disabled={busy} onClick={onNewCode} type="button">
          {busy ? "Saving…" : "Get a new code"}
        </button>
      ) : null}
    </div>
  );
}
