/**
 * Guided setup for automatic Reminders and Messaging.
 * One step list per Device. The words are the words on that Device's screen.
 * Nothing here sends a text. The Device's Shortcuts app does, when someone runs it.
 */
import type { MessagingSetupState } from "@/lib/sms-reminders";
import type { TextRule } from "@/lib/sms-reminders";

export type MessagingPlatform = "iphone" | "mac";

export type MessagingStepKind =
  | "device"
  | "start-over"
  | "add-device"
  | "shortcuts-app"
  | "pick"
  | "shortcut"
  | "automation"
  | "test";

export interface MessagingStep {
  id: string;
  kind: MessagingStepKind;
  ruleId?: string;
}

export interface CheckInDevice {
  kind: string | null;
  revoked_at: string | null;
  last_seen_at: string | null;
  last_run_at: string | null;
  last_run_summary: string | null;
}

const press = (platform: MessagingPlatform) => (platform === "mac" ? "Click" : "Tap");

/** The steps, in order. The button adds the shortcut. One automation is set by hand. Then test. */
export function buildMessagingSteps(input: { redo: boolean; ruleIds: string[] }): MessagingStep[] {
  const steps: MessagingStep[] = [{ id: "device", kind: "device" }];
  if (input.redo) steps.push({ id: "start-over", kind: "start-over" });
  steps.push(
    { id: "pick", kind: "pick" },
    { id: "add-device", kind: "add-device" },
    { id: "automation", kind: "automation" },
    { id: "test", kind: "test" },
  );
  return steps;
}

/** Shown once, above the only hand-made automation. */
export function automationOnceLine(): string {
  return "Apple requires this one-time setup by hand. After that, texts run automatically.";
}

/** Picked rules, earliest time first. Unknown ids are dropped. */
export function orderedRuleIds(rules: TextRule[], picked: string[]): string[] {
  const want = new Set(picked);
  return rules
    .filter((rule) => want.has(rule.id))
    .slice()
    .sort((a, b) => a.hour - b.hour || a.id.localeCompare(b.id))
    .map((rule) => rule.id);
}

/** The one shortcut the test runs. Every text uses this name. */
export function testShortcutName(rules: TextRule[], ruleIds: string[]): string {
  void rules;
  void ruleIds;
  return "NoteGoat";
}

/** Opens that shortcut on this Device. It does not send a text by itself. */
export function shortcutRunUrl(name: string): string {
  return `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;
}

/**
 * Setup is done when this flow's test saw a check-in, or a Device already has.
 * A removed Device does not count.
 */
export function messagingSetupComplete(
  setup: MessagingSetupState,
  devices: { revoked_at: string | null; last_seen_at: string | null }[],
): boolean {
  if (setup.checkedInAt) return true;
  return devices.some((device) => !device.revoked_at && Boolean(device.last_seen_at));
}

/**
 * The test saw this Device after they tapped Test it now.
 * last_seen_at is the check-in. last_run_at / last_run_summary is the run.
 */
export function deviceCheckIn(input: {
  devices: CheckInDevice[];
  platform: MessagingPlatform;
  since: string;
}): { ok: boolean; at: string; summary: string } {
  const rows = input.devices.filter((device) => !device.revoked_at && device.kind === input.platform);
  let best: { at: string; summary: string } | null = null;
  for (const row of rows) {
    const seen = row.last_seen_at && row.last_seen_at >= input.since ? row.last_seen_at : "";
    const ran = row.last_run_at && row.last_run_at >= input.since ? row.last_run_at : "";
    const at = seen > ran ? seen : ran;
    if (!at) continue;
    if (!best || at > best.at) best = { at, summary: row.last_run_summary ?? "" };
    else if (at === best.at && row.last_run_summary) best = { at, summary: row.last_run_summary };
  }
  return best ? { ok: true, at: best.at, summary: best.summary } : { ok: false, at: "", summary: "" };
}

/** Delete old shortcuts in the Shortcuts app. The Device in NoteGoat stays. */
export function startOverLines(platform: MessagingPlatform): string[] {
  const word = press(platform);
  return [
    "Open **Shortcuts**.",
    platform === "mac" ? "Click a NoteGoat shortcut." : "Touch and hold a NoteGoat shortcut.",
    platform === "mac" ? "Press **Delete**." : `${word} **Delete**.`,
    `${word} **Delete Shortcut**.`,
    "Do that for each NoteGoat shortcut.",
    `${word} **Automation**.`,
    platform === "mac" ? "Click a NoteGoat automation." : "Swipe left on a NoteGoat automation.",
    `${word} **Delete**.`,
    "Do that for each NoteGoat automation.",
    "Do not remove the Device in NoteGoat.",
  ];
}

/** Shortcuts is built in on a Mac. On an iPhone it can be downloaded again. */
export function shortcutsAppLines(platform: MessagingPlatform): string[] {
  if (platform === "mac") {
    return ["Shortcuts is already on this Mac.", "Open **Shortcuts**."];
  }
  return [
    "If you see **Shortcuts**, tap **Next**.",
    "Open **App Store**.",
    "Tap **Search**.",
    "Type **Shortcuts**.",
    "Tap **Get**.",
    "If it says **Open**, tap **Open**.",
  ];
}

/** What the Device shows after Add the shortcut opens Shortcuts. */
export function shortcutFollowLines(platform: MessagingPlatform): string[] {
  if (platform === "mac") {
    return ["Click **Add Shortcut**. Paste the code if Shortcuts asks.", "If it does not open, click **Download shortcut**."];
  }
  return [
    "Stay in **Safari**. Chrome on the iPhone only saves the file.",
    "Tap **Open in Shortcuts**. Tap **Add Shortcut**.",
    "When Shortcuts asks for the Device code, tap **Copy code** and paste it. You do this once per Device.",
    "Every shortcut on this Device uses the same code. Adding another shortcut does not break an earlier one.",
    "If the play button asks you to choose a value, that box is the Device code. Paste it. The back arrow at the top right saves.",
  ];
}

/**
 * One daily automation that runs the shortcut named NoteGoat.
 * On iOS 26 the run behavior is the Run Shortcut menu at the top of the editor.
 */
export function automationGuideLines(platform: MessagingPlatform, name: string, time: string): string[] {
  void name;
  if (platform === "mac") {
    return [
      "Open **Shortcuts**. Click **Automation**.",
      "Click **+**. Click **Time of Day**.",
      `Set **${time}**. Click **Daily**.`,
      "Click **Run Shortcut**. Click **NoteGoat**.",
      "Click **Run Immediately**. Turn **Notify When Run** off.",
      "Click **Done**.",
      "If you set this up before, delete any old automation that runs a different NoteGoat – … shortcut.",
    ];
  }
  return [
    "Open **Shortcuts**. Tap **Automation**.",
    "Tap **+**. Tap **Time of Day**.",
    `Set **${time}**. Tap **Daily**.`,
    "Tap **Run Shortcut**. Pick **NoteGoat**.",
    "Tap the **Run Shortcut** menu at the top. Choose the one that runs without asking.",
    "The back arrow at the top right saves.",
    "Birthdays use this same shortcut. For another time, make another automation and pick **NoteGoat** again.",
    "Or open this automation, tap **Search** at the bottom, type Run Shortcut, and pick **NoteGoat**.",
    "If you set this up before, delete any old automation that runs a different NoteGoat – … shortcut.",
  ];
}

/**
 * When the Automation tab is not on screen. Describes the editor by what is visible.
 */
export function automationFallbackLines(platform: MessagingPlatform, name: string, time: string): string[] {
  void name;
  const word = press(platform);
  if (platform === "mac") {
    return [
      "Click **NoteGoat**.",
      `${word} **Automation**.`,
      `${word} **Time of Day**.`,
      `Set **${time}**.`,
      "Click **Run Shortcut**. Click **NoteGoat**.",
    ];
  }
  return [
    "Tap the back arrow at the top right.",
    "Tap **Automation**. Tap **+**. Tap **Time of Day**.",
    `Set **${time}**. Tap **Daily**.`,
    "Tap **Run Shortcut**. Pick **NoteGoat**.",
    "Tap the **Run Shortcut** menu at the top. Choose the one that runs without asking.",
  ];
}

/** Shortcuts may ask before the test run. */
export function testFollowLines(platform: MessagingPlatform): string[] {
  return [`${press(platform)} **Run**.`];
}

/** A saved step that is no longer in the list goes back to the Device question. */
export function resumeStepId(steps: MessagingStep[], saved: string, redo: boolean, platform: string): string {
  if (redo || (platform !== "iphone" && platform !== "mac")) return "device";
  if (saved && steps.some((step) => step.id === saved)) return saved;
  return "device";
}
