/**
 * Every casemate.* / notegoat.* localStorage key must be listed here with
 * how it is backed by the cloud. scripts/sanity-check.mjs fails the build
 * when code uses a key that isn't registered. NOTHING is browser-only.
 *
 *  - "workspace": its own workspace_kv row (shared by the office)
 *  - "table":     a dedicated Supabase table (patients, schedule, notes…)
 *  - "user":      mirrored into the signed-in user's own workspace_kv row
 *                 (casemate.user-prefs.v1.u.<userId>), merged per key,
 *                 newest change wins — see user-prefs-cloud.ts
 *  - "system":    sync bookkeeping / caches of cloud data, not user data
 */
export type CloudBacking = "workspace" | "table" | "user" | "system";

/** Exact keys, or prefixes ending in "." / ":" / "-" that match many keys. */
export const CLOUD_KEY_REGISTRY: Record<string, CloudBacking> = {
  // workspace_kv rows
  "casemate.office-settings.v1": "workspace",
  // G.O.A.T. Connector office switch (owner only; read by /api/mcp). No screen writes it yet.
  "casemate.mcp-connector.v1": "workspace",
  // G.O.A.T.+ referral email drafts: each login's saved Outlook "Referral" signature (written only by /api/mcp after a confirm).
  "casemate.goat-email-signatures.v1": "workspace",
  // Office theme (NoteGoat Blue, Sunset, …). Light/Dark is per person, below.
  "casemate.brand.v1": "workspace",
  "casemate.key-dates.v1": "workspace",
  "casemate.schedule-settings.v1": "workspace",
  "casemate.sms-templates.v1": "workspace",
  // Settings → Templates → Attorney / Patient Email Templates (one list, each marked attorney or patient).
  "casemate.email-templates.v1": "workspace",
  "casemate.patient-forms.v1": "workspace",
  "casemate.sms-reminders.v1": "workspace",
  // Per-shortcut last run. The queue writes this. The Text Reminders page reads it.
  "casemate.shortcut-runs.v1": "system",
  // Sealed device code for named shortcuts. Server only. Not the live device row.
  "casemate.reminder-shortcut-seal.": "system",
  "casemate.reminder-shortcut-hash.": "system",
  "casemate.contact-directory.v1": "workspace",
  "casemate.contact-categories.v1": "workspace",
  "casemate.contact-subcategories.v1": "workspace",
  // Settings → Templates → Contacts: the office's own top-level categories (key + label).
  "casemate.contact-top-categories.v1": "workspace",
  "casemate.schedule-appointment-types.v1": "workspace",
  "casemate.schedule-rooms.v1": "workspace",
  "casemate.room-timer-presets.v1": "workspace",
  "casemate.report-templates.v1": "workspace",
  "casemate.document-templates.v1": "workspace",
  "casemate.tasks.v1": "workspace",
  "casemate.encounter-merge-backups.v1": "workspace",
  "casemate.patient-follow-up-overrides.v1": "workspace",
  "casemate.files.v1": "workspace",
  "casemate.billing-macros.v1": "workspace",
  // Settings → Billing Macro Settings → Price Schedules (dated price lists). Its own key on purpose.
  "casemate.price-schedules.v1": "workspace",
  "casemate.soap-macros.v1": "workspace",
  "casemate.macro-library.v1": "workspace",
  "casemate.quick-stats-settings.v1": "workspace",
  "casemate.patient-page-prefs.v1": "workspace",
  "casemate.patient-diagnoses.v1": "workspace",
  "casemate.dx-suggestion-ignores.v1": "workspace",
  "casemate.patient-billing.v1": "workspace",
  "casemate.email-settings.v1": "workspace",
  // Settings → Attorney Update Email (what goes in the update + the template).
  "casemate.attorney-update-settings.v1": "workspace",
  // When each case's last attorney update was sent (patient id → sentAt). Union-merged.
  "casemate.attorney-update-log.v1": "workspace",
  // Settings → Templates → Auto-Notes ("if this is done, make this note" rules).
  "casemate.auto-notes.v1": "workspace",
  "casemate.dashboard-workspace-settings.v1": "workspace",
  "casemate.dashboard-priority-rules.v1": "workspace",
  "casemate.case-statuses.v1": "workspace",
  "casemate.compliance-options.v1": "workspace", // editable Compliance options (id/label/color), union-merged
  "casemate.case-notes.v1": "workspace",
  "casemate.case-note-entries.v1": "workspace", // patient Notes log (quick notes), union-merged by id
  // Patient-folder preview: person edits, General Notes, general to-dos. Not case notes.
  "casemate.patient-folders.v1": "workspace",
  "casemate.treatment-plans.v1": "workspace",
  "casemate.treatment-plan-settings.v1": "workspace",
  "casemate.module-visibility.v1": "workspace",
  "casemate.marketing.v1": "workspace",
  "casemate.marketing-settings.v1": "workspace",
  "casemate.marketing-reps.v1": "workspace", // Marketing "Our Rep" dropdown list (id/name), union-merged
  "casemate.holiday-keydate-prompts.v1": "workspace",
  // Federal holiday dates dismissed from Key Dates so they are not suggested again.
  "casemate.holiday-keydate-dismissals.v1": "workspace",
  // Suggested holidays waiting for approval. Separate from key dates so older tabs cannot treat them as Closed.
  "casemate.pending-holiday-key-dates.v1": "workspace",
  "casemate.goat-settings.v1": "workspace",
  "casemate.goat-answer-prefs.v1": "workspace",
  // G.O.A.T. learned phrases + "not what I meant" misses (shared by the office).
  "casemate.goat-learned.v1": "workspace",
  // G.O.A.T. opening brief hidden (per person).
  "casemate.goat-brief-hidden.v1": "user",
  // GOAT Page briefing-board layout (per person, cloud-mirrored).
  "casemate.goat-board-layout.v1": "user",
  // Office-wide starting layout for the GOAT Page. A person's own board wins.
  "casemate.goat-page-office-default.v1": "workspace",
  "casemate.cash-payments.v1": "workspace",
  "casemate.patient-packages.v1": "workspace",
  "casemate.key-date-dismissals.v1": "workspace",
  "casemate.cleared-tasks.v1": "workspace",
  // GOAT Page untouched reminders marked handled (union-merged by id).
  "casemate.goat-untouched.v1": "workspace",
  // GOAT Mail triage answers (which message, which category, which new patient). Union-merged by id.
  "casemate.goat-mail.v1": "workspace",
  // Folders GOAT Mail reads. The mail API writes this row; Inbox is the default when it is empty.
  "casemate.goat-mail-folders.v1": "workspace",
  // Optional Microsoft app-secret expiry for GOAT Mail. The mail API writes this row.
  "casemate.goat-mail-secret.v1": "workspace",
  // GOAT Mail buckets and keywords. The mail API writes this row. Missing means the built-in buckets.
  "casemate.goat-mail-buckets.v1": "workspace",
  "casemate.duplicate-dismissals.v1": "workspace",
  "casemate.attorney-not-same.v1": "workspace",
  "casemate.team-settings.v1": "workspace",
  "casemate.team-member-order.v1": "workspace",
  "casemate.onboarding.v1": "workspace",
  // Bumped when the demo office is reseeded so this browser drops yesterday's edits.
  "casemate.demo-generation.v1": "workspace",
  "casemate.admin-access.v1": "workspace",
  // Role definitions (Settings → Roles & Permissions). Writes are limited to the owner by a database trigger.
  "casemate.role-settings.v1": "workspace",
  "casemate.activity-log-settings.v1": "workspace",
  // dedicated tables
  "casemate.patients.v2": "table",
  "casemate.schedule-appointments.v1": "table",
  "casemate.encounter-notes.v1": "table",
  // per-user ticks with their own merge (use-referral-ticks.ts)
  "casemate.referral-checked.v1": "user",
  "casemate.referral-checked.v2": "user",
  // per-user mirrored prefs (user-prefs-cloud.ts)
  "casemate.contacts-sort.v1": "user",
  // Payments table: Disc column typed as % or as the amount they should pay.
  "casemate.cash-discount-mode.v1": "user",
  "casemate.scanner-camera.v1": "user",
  "casemate.referral-drill-sort.v1": "user",
  "casemate.dashboard.location-mode.v1": "user",
  "casemate.sidebar-collapsed": "user",
  // Light or Dark for this person. The old per-device keys are read-only fallbacks.
  "casemate.theme-tone.v1": "user",
  // This person's sidebar page order. Settings is not stored; it stays last.
  "casemate.sidebar-order.v1": "user",
  // G.O.A.T. home-screen install tip dismissed (stays dismissed on every device).
  "casemate.goat-install-tip.v1": "user",
  // G.O.A.T. memory: last patient/action, and hidden heads-ups (follow you to every device).
  "casemate.goat-recall.v1": "user",
  "casemate.goat-nudges-dismissed.v1": "user",
  "casemate.soap-split-height.v1": "user",
  "casemate.soap-split-bottom-height.v1": "user",
  "casemate.soap-split-columns.v1": "user",
  // Diagnosis box: Suggested from MRI / X-ray collapsed (per person, cloud-mirrored).
  "casemate.dx-suggestions-collapsed.v1": "user",
  "casemate.quick-glance.open.v1": "user",
  "casemate.files-view-mode": "user",
  "casemate.dashboard.sections-open.v1": "user",
  "casemate.timer-sound-repeat.v1": "user",
  "casemate.patient-sort-column.v1": "user",
  "casemate.patient-sort-asc.v1": "user",
  "casemate.patient-column-order.v1": "user",
  "casemate.cf-sort-levels.v1": "user",
  "casemate.cf-sort-column.v1": "user",
  "casemate.cf-sort-asc.v1": "user",
  "casemate.cf-secondary-sort-column.v1": "user",
  "casemate.cf-secondary-sort-asc.v1": "user",
  "casemate.cf-hidden-categories.v1": "user",
  "casemate.cf-column-order.v1": "user",
  "casemate.attorney-perf-sort-levels.v1": "user",
  "casemate.attorney-perf-sort-column.v1": "user",
  "casemate.attorney-perf-sort-asc.v1": "user",
  "casemate.macro-question-clipboard": "user",
  "casemate.messages.last-seen.v1": "user",
  "casemate.location-view.v1": "user",
  "notegoat.note-signers.v1": "user",
  "notegoat.note-signer-last.v1": "user",
  "notegoat.goat-smart-mode.v1": "user",
  "notegoat.goat-smart-model.v1": "user",
  "notegoat.patients.print-extras.v1": "user",
  "notegoat.sort.": "user",
  "notegoat-ui.patient-list-sort.v1": "user",
  "notegoat.goat-chat.v1:": "user",
  "notegoat.goat-plus-intro.v1": "user",
  "notegoat.goat-plus-removed.v1": "user",
  // system: sync bookkeeping, crash-recovery drafts, caches of cloud data
  "notegoat.access-hint.v1": "system", // boot speed hint (access + team), re-verified every open
  "notegoat.boot-delta.v1.": "system", // boot delta cursors/stamps (cache of cloud data)
  "notegoat-boot-cache": "system", // IndexedDB resume cache of cloud note rows (cleared after a full boot)
  "notegoat-boot-": "system", // BroadcastChannel name: boot progress relay between tabs
  "notegoat-boot-notes-": "system", // Web Lock name: one tab downloads notes at a time
  "casemate.active-workspace-id.v1": "system",
  // Activity Log view dedupe (last view times per user/patient, this browser only; the entries live in audit_log).
  "notegoat.activity-access-dedupe.v1": "system",
  // "Signed In" waiting to be written once the office workspace is loaded (sessionStorage).
  "notegoat.activity-pending-sign-in.v1": "system",
  "casemate.location-view-main-applied.v1": "system", // per-device marker: which Main location was last applied at login
  "casemate.local-cache-workspace.v1": "system", // which workspace the local cache belongs to
  "casemate.__safety-backup__.v1": "system",
  "casemate.cloud-sync-at": "system",
  "casemate.cloud-sync-at.": "system",
  "casemate.draft.v1.": "system",
  // G.O.A.T. → form handoffs (sessionStorage, read once, 10-min expiry). The data lands in the
  // cloud only when the user saves the form (patients / appointments are cloud-backed).
  "casemate.new-patient-prefill.v1": "system",
  "casemate.new-appointment-prefill.v1": "system",
  // Per-tab flag (sessionStorage only): this tab already did its first navigation.
  // Not practice data and not copied to the cloud.
  "casemate.sidebar-launch.v1": "system",
  // Per-tab handoff (sessionStorage): New Patient still owes the "Add to Contacts?"
  // prompt until Add Case is saved. Not patient data and not copied to the cloud.
  "notegoat.pending-patient-add-contact": "system",
  // Idle auto sign-out: per-browser signals between open tabs (last activity, signed-out
  // marker) and a per-tab sign-in notice. The timeout itself is in office settings (cloud).
  "notegoat.idle-logout.": "system",
  "casemate.cache.v1.": "system",
  "casemate.feature-flag.": "system",
  "casemate.theme": "system", // legacy Light/Dark, read only, never written
  "notegoat.theme": "system", // legacy Light/Dark, read only, never written
  "casemate.user-prefs-mirror.v1": "system",
  "notegoat.unsynced-notes.v1": "system",
  // the cloud rows themselves (realtime may echo them into localStorage)
  "casemate.user-prefs.v1.u.": "system",
  "casemate.referral-checked.v2.u.": "system",
};

const PREFIX_END = /[.:-]$/;

export function cloudBackingFor(key: string): CloudBacking | null {
  if (CLOUD_KEY_REGISTRY[key]) return CLOUD_KEY_REGISTRY[key];
  for (const [k, v] of Object.entries(CLOUD_KEY_REGISTRY)) {
    if (PREFIX_END.test(k) && key.startsWith(k)) return v;
  }
  return null;
}

/** Keys mirrored to the user's own cloud row by user-prefs-cloud.ts. */
export function isMirroredUserKey(key: string): boolean {
  return cloudBackingFor(key) === "user" && !key.startsWith("casemate.referral-checked.");
}
