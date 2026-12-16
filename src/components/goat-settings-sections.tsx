"use client";

import { useEffect, useState } from "react";
import { GoatAnswerPrefsPanel } from "@/components/goat-answer-prefs-panel";
import { GoatLearnedPanel } from "@/components/goat-learned-panel";
import { GoatMailSettingsPanel } from "@/components/goat-mail-settings";
import { GoatPageSettings } from "@/components/goat-page-settings";
import { GoatSettingsPanel } from "@/components/goat-settings-panel";
import { McpConnectorSettings } from "@/components/mcp-connector-settings";
import { NoteSignersPanel } from "@/components/note-signers-panel";
import { SettingsSection } from "@/components/settings-section";
import { useWorkspaceAccess } from "@/lib/workspace-access-context";

type GroupKey = "plus" | "page" | "mail" | "chat";

const HASH_GROUP: Record<string, GroupKey> = {
  "goat-connector": "plus",
  "goat-page": "page",
  "goat-mail": "mail",
  chat: "chat",
  "goat-library": "chat",
};

/**
 * THE one set of G.O.A.T. settings, rendered inside Settings → G.O.A.T. tab
 * as four collapsible groups (the shared SettingsSection card):
 * G.O.A.T.+, G.O.A.T. Page, G.O.A.T. Mail, G.O.A.T. Chat.
 * /settings/goat redirects there. Open/closed is kept on this screen only.
 */
export function GoatSettingsSections() {
  const { canEdit } = useWorkspaceAccess();
  const [open, setOpen] = useState<Record<GroupKey, boolean>>({ plus: false, page: false, mail: false, chat: false });
  const toggle = (key: GroupKey) => setOpen((current) => ({ ...current, [key]: !current[key] }));

  useEffect(() => {
    const id = window.location.hash.replace(/^#/, "");
    const group = HASH_GROUP[id];
    if (!group) return;
    setOpen((current) => ({ ...current, [group]: true }));
    const t = window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 200);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div className="space-y-3" data-goat-settings-page>
      <McpConnectorSettings
        renderSection={({ children, visible }) =>
          visible ? (
            <SettingsSection isOpen={open.plus} onToggle={() => toggle("plus")} title="G.O.A.T.+">
              {children}
            </SettingsSection>
          ) : null
        }
      />
      <div id="goat-page">
        <SettingsSection isOpen={open.page} onToggle={() => toggle("page")} title="G.O.A.T. Page">
          <GoatPageSettings canSetOfficeDefault={canEdit("settings")} />
        </SettingsSection>
      </div>
      <div id="goat-mail">
        <SettingsSection isOpen={open.mail} onToggle={() => toggle("mail")} title="G.O.A.T. Mail">
          <GoatMailSettingsPanel />
        </SettingsSection>
      </div>
      <div id="chat">
        <SettingsSection isOpen={open.chat} onToggle={() => toggle("chat")} title="G.O.A.T. Chat">
          <div className="space-y-5">
            <div>
              <h3 className="text-base font-semibold">G.O.A.T. Answers</h3>
              <div className="mt-3">
                <GoatAnswerPrefsPanel />
              </div>
            </div>
            <div>
              <h3 className="text-base font-semibold" id="goat-library">G.O.A.T. Library</h3>
              <div className="mt-3">
                <GoatLearnedPanel />
              </div>
            </div>
            <div>
              <h3 className="text-base font-semibold">G.O.A.T. Words &amp; Abbreviations</h3>
              <div className="mt-3">
                <GoatSettingsPanel />
              </div>
            </div>
            <div>
              <h3 className="text-base font-semibold">Note Signatures</h3>
              <div className="mt-3">
                <NoteSignersPanel />
              </div>
            </div>
          </div>
        </SettingsSection>
      </div>
    </div>
  );
}
