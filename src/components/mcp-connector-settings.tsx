"use client";

/**
 * Settings → G.O.A.T. → G.O.A.T. Connector: the office switch (owner only),
 * the office time zone, the connector address, and this person's connected AI
 * apps with Disconnect. Shows nothing unless the connector is turned on for
 * this site (the protected-resource address answers), so it stays hidden
 * while the connector is off. Saves only the existing office setting row; the
 * app list lives in Supabase Auth (each person's own grants).
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ToggleSwitch } from "@/components/toggle-switch";
import { appConfirm } from "@/components/app-dialog";
import { fetchKvValue, upsertKvValue } from "@/lib/kv-cloud";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";
import { demoOfficeActive } from "@/lib/demo-client";
import { MCP_CONNECTOR_KEY, normalizeConnectorSwitch, type OfficeConnectorSwitch } from "@/lib/mcp/config";
import {
  CONNECTOR_PROBE_PATH,
  canChangeConnector,
  showConnectorPanel,
  connectedAppsFrom,
  connectedOnLabel,
  nextConnectorSwitch,
  timezoneChoices,
  type ConnectedApp,
} from "@/lib/mcp/connector-settings";

type Apps = { state: "loading" } | { state: "ready"; apps: ConnectedApp[] } | { state: "error" };

const rowClass = "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2.5";

export function McpConnectorSettings({ probe = CONNECTOR_PROBE_PATH, renderSection }: { probe?: string; renderSection?: (args: { children: ReactNode; visible: boolean }) => ReactNode }) {
  const { roleTier } = useWorkspaceAccess();
  const owner = canChangeConnector(roleTier);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [demoOnly, setDemoOnly] = useState(true);
  const [savesAvailable, setSavesAvailable] = useState(false);
  const [address, setAddress] = useState("");
  const [office, setOffice] = useState<OfficeConnectorSwitch | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [apps, setApps] = useState<Apps>({ state: "loading" });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    void fetch(probe, { cache: "no-store" })
      .then(async (res) => {
        if (!live) return;
        if (!res.ok) return setAvailable(false);
        const meta = (await res.json().catch(() => ({}))) as { resource?: unknown; goat_demo_only?: unknown; goat_can_save?: unknown };
        setAddress(typeof meta.resource === "string" ? meta.resource : "");
        setDemoOnly(meta.goat_demo_only !== false);
        setSavesAvailable(meta.goat_can_save === true);
        setAvailable(true);
      })
      .catch(() => live && setAvailable(false));
    return () => {
      live = false;
    };
  }, [probe]);

  const loadApps = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return setApps({ state: "error" });
    const { data, error } = await supabase.auth.oauth.listGrants();
    setApps(error ? { state: "error" } : { state: "ready", apps: connectedAppsFrom(data) });
  }, []);

  // Real offices see nothing while G.O.A.T.+ is Demo-only (same Demo Office check the rest of the app uses).
  const visible = showConnectorPanel({ available: available === true, demoOnly, demoOffice: demoOfficeActive() });

  useEffect(() => {
    if (!visible) return;
    void fetchKvValue(MCP_CONNECTOR_KEY).then((value) => setOffice(normalizeConnectorSwitch(value)));
    void loadApps();
  }, [visible, loadApps]);

  const save = async (patch: ConnectorPatch) => {
    if (!owner || !office) return;
    const next = nextConnectorSwitch(office, patch);
    setSaving(true);
    setSaveError("");
    try {
      await upsertKvValue(MCP_CONNECTOR_KEY, next);
      setOffice(next);
    } catch {
      setSaveError("Couldn't Save. Try Again.");
    } finally {
      setSaving(false);
    }
  };

  const disconnect = async (app: ConnectedApp) => {
    if (!(await appConfirm(`Disconnect ${app.name}? It will lose access to NoteGoat until you connect it again.`, { title: "Disconnect App", confirmLabel: "Disconnect", danger: true }))) return;
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId: app.clientId });
    if (error) {
      setApps({ state: "error" });
      return;
    }
    await loadApps();
  };

  if (!visible) return renderSection ? <>{renderSection({ children: null, visible: false })}</> : null;

  const view = (
    <McpConnectorSettingsView
      embedded={Boolean(renderSection)}
      address={address}
      apps={apps}
      copied={copied}
      office={office}
      onCopy={() => {
        void navigator.clipboard?.writeText(address).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      onDisconnect={(app) => void disconnect(app)}
      onSave={(patch) => void save(patch)}
      owner={owner}
      saveError={saveError}
      saves={savesAvailable}
      saving={saving}
    />
  );
  return renderSection ? <>{renderSection({ children: view, visible: true })}</> : view;
}

export type ConnectorAppsState = Apps;
type ConnectorPatch = Partial<Pick<OfficeConnectorSwitch, "enabled" | "timezone" | "allowWrites">>;

/** The screen itself (no data calls), so it can be tested and previewed with demo data. */
export function McpConnectorSettingsView({
  address,
  embedded = false,
  apps,
  copied,
  office,
  onCopy,
  onDisconnect,
  onSave,
  owner,
  saveError,
  saves = false,
  saving,
}: {
  address: string;
  /** Inside a Settings G.O.A.T. collapsible group: no own card or title (the group header is the title). */
  embedded?: boolean;
  apps: Apps;
  copied: boolean;
  office: OfficeConnectorSwitch | null;
  onCopy: () => void;
  onDisconnect: (app: ConnectedApp) => void;
  onSave: (patch: ConnectorPatch) => void;
  owner: boolean;
  saveError: string;
  /** This site offers G.O.A.T.+ referral saves (referral flag on): show "G.O.A.T.+ Can Save Changes". */
  saves?: boolean;
  saving: boolean;
}) {
  return (
    <section className={embedded ? "space-y-3" : "panel-card space-y-3 p-4"} data-mcp-connector-settings id="goat-connector">
      {embedded ? null : <h2 className="text-xl font-semibold">G.O.A.T.+</h2>}
      {office ? (
        <>
          <div className={rowClass}>
            <span className="text-sm font-semibold">G.O.A.T.+ For This Office</span>
            <span className="flex items-center gap-2">
              <span className="text-sm text-[var(--text-muted)]">{office.enabled ? "On" : "Off"}</span>
              <ToggleSwitch
                ariaLabel="G.O.A.T.+ For This Office"
                checked={office.enabled}
                disabled={!owner || saving}
                onChange={(enabled) => onSave({ enabled })}
                title={owner ? undefined : "Only The Office Owner Can Change This"}
              />
            </span>
          </div>
          {saves && office.enabled ? (
            <div className={rowClass}>
              <span className="text-sm font-semibold">G.O.A.T.+ Can Save Changes</span>
              <span className="flex items-center gap-2">
                <span className="text-sm text-[var(--text-muted)]">{office.allowWrites ? "On" : "Off"}</span>
                <ToggleSwitch
                  ariaLabel="G.O.A.T.+ Can Save Changes"
                  checked={office.allowWrites}
                  disabled={!owner || saving}
                  onChange={(allowWrites) => onSave({ allowWrites })}
                  title={owner ? undefined : "Only The Office Owner Can Change This"}
                />
              </span>
            </div>
          ) : null}
          <label className={rowClass}>
            <span className="text-sm font-semibold">Office Time Zone</span>
            <select
              aria-label="Office Time Zone"
              className="rounded-lg border border-[var(--line-soft)] px-2 py-1.5 text-sm"
              disabled={!owner || saving}
              onChange={(e) => onSave({ timezone: e.target.value })}
              value={office.timezone}
            >
              {timezoneChoices(office.timezone).map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label}
                </option>
              ))}
            </select>
          </label>
          {saveError ? (
            <p className="text-sm font-semibold text-[var(--danger)]" role="alert">
              {saveError}
            </p>
          ) : null}
        </>
      ) : null}
      {address ? (
        <div className={rowClass}>
          <span className="text-sm font-semibold">G.O.A.T.+ Address</span>
          <span className="flex min-w-0 items-center gap-2">
            <code className="truncate text-sm">{address}</code>
            <Button onClick={onCopy} size="sm">
              {copied ? "Copied" : "Copy"}
            </Button>
          </span>
        </div>
      ) : null}
      <div className="space-y-2">
        <h3 className="text-lg font-semibold">Your Connected Apps</h3>
        {apps.state === "loading" ? <p className="text-sm text-[var(--text-muted)]">Loading…</p> : null}
        {apps.state === "error" ? <p className="text-sm text-[var(--text-muted)]">Connected Apps Aren&apos;t Available Right Now.</p> : null}
        {apps.state === "ready" && apps.apps.length === 0 ? <p className="text-sm text-[var(--text-muted)]">No Connected Apps</p> : null}
        {apps.state === "ready" && apps.apps.length > 0 ? (
          <ul className="space-y-2">
            {apps.apps.map((app) => (
              <li className={rowClass} key={app.clientId}>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{app.name}</span>
                  {app.connectedOn ? (
                    <span className="block text-xs text-[var(--text-muted)]">Connected {connectedOnLabel(app.connectedOn, office?.timezone)}</span>
                  ) : null}
                </span>
                <Button onClick={() => onDisconnect(app)} size="sm" variant="danger">
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
