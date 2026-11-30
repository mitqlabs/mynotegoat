"use client";

/**
 * Local screenshot page for SMS Templates and Create Shortcut.
 * Demo words only. Nothing here is linked from the app.
 */

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ShortcutsSection } from "@/components/create-shortcut-section";
import { SmsTemplatesSection } from "@/components/sms-templates-section";
import { BRAND_STORAGE_KEY, TONE_STORAGE_KEY } from "@/lib/brand";
import { defaultSmsReminderSettings, SMS_REMINDER_SETTINGS_KEY, type SmsReminderSettings } from "@/lib/sms-reminders";
import { SMS_TEMPLATES_STORAGE_KEY, type SmsTemplate } from "@/lib/sms-templates";
import { shortcutName, withRules } from "@/lib/text-rules";

const NOW = "2026-11-01T12:00:00.000Z";

const TEMPLATES: SmsTemplate[] = [
  { id: "SMS-auto-birthday", name: "Birthday", body: "Happy birthday, {first name}!", createdAt: NOW, updatedAt: NOW },
  { id: "SMS-auto-reminder", name: "Appointment reminder", body: "Hi {first name}, your visit is at {appt time}.", createdAt: NOW, updatedAt: NOW },
  { id: "SMS-auto-late", name: "Running late", body: "Hi {first name}, we are running late.", createdAt: NOW, updatedAt: NOW },
];

function demoSettings(): SmsReminderSettings {
  const birthday = { id: "birthday", templateId: "SMS-auto-birthday", on: true, kind: "birthday" as const, hour: 9 };
  const visits = { id: "visits", templateId: "SMS-auto-reminder", on: true, kind: "day-before" as const, hour: 8 };
  return withRules(defaultSmsReminderSettings(), [
    { ...birthday, shortcutName: shortcutName(birthday) },
    { ...visits, shortcutName: shortcutName(visits) },
  ]);
}

function Preview() {
  const params = useSearchParams();
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<SmsReminderSettings>(() => demoSettings());
  if (typeof window !== "undefined" && !ready) {
    window.localStorage.setItem(SMS_TEMPLATES_STORAGE_KEY, JSON.stringify(TEMPLATES));
    window.localStorage.setItem(SMS_REMINDER_SETTINGS_KEY, JSON.stringify(demoSettings()));
    window.localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify({ theme: "blue" }));
    window.localStorage.setItem(TONE_STORAGE_KEY, "dark");
    const root = document.documentElement;
    root.setAttribute("data-brand", "blue");
    root.setAttribute("data-tone", "dark");
    root.setAttribute("data-theme-lock", "1");
    setReady(true);
  }

  if (!ready) return null;

  const savedCode = params.get("code") === "0" ? null : `ngr_${"ab".repeat(32)}`;
  const step = params.get("step");
  const forcedStep = step === "template" || step === "when" ? step : "list";

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] px-4 py-6 text-[var(--text-main)]">
      <div className="mx-auto grid w-full max-w-3xl gap-5">
        <SmsTemplatesSection initialOpenId={params.get("edit") === "1" ? "SMS-auto-reminder" : null} onToggle={() => {}} open settings={settings} />
        <ShortcutsSection
          devices={params.get("device") === "0" ? [] : [{ id: "office-device", kind: "iphone", revoked_at: null }]}
          forcedStep={forcedStep}
          howOpen={params.get("how") === "1"}
          messages={TEMPLATES}
          onToggle={() => {}}
          open
          savedCode={savedCode}
          settings={settings}
          update={(patch) => setSettings((current) => ({ ...current, ...patch }))}
          workspaceId=""
        />
      </div>
    </div>
  );
}

export default function ShortcutPreviewPage() {
  return (
    <Suspense fallback={null}>
      <Preview />
    </Suspense>
  );
}
