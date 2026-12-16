/**
 * Settings sections and the words people use for them. Shared by the Settings
 * page search and G.O.A.T. ("where do I change office hours?").
 * Each section opens with /settings?section=<key>.
 */
export type SettingsSectionKey =
  // Office tab: "officeSettings" wraps Office Information, Case Statuses
  // ("caseStatuses") and Case Page ("patientPage"). Schedule ("schedule")
  // holds Office Hours, Appointment Types, Appointment Statuses and Rooms.
  // Reminders ("dashboard") holds Text Reminders ("textReminders").
  // Keys never change when a title does, so old ?section= links still land.
  | "officeSettings"
  | "office"
  | "contactCategories"
  | "schedule"
  | "scheduleHours"
  | "scheduleTypes"
  | "scheduleStatuses"
  | "scheduleRooms"
  | "dashboard"
  | "caseStatuses"
  // "patientPage" is the Case Page section: which panels start open on a
  // case page (it was called Patient Page Sections).
  | "patientPage"
  // "macros" is the outer wrapper for SOAP Macros, Billing Macros,
  // and Package Builder. Each child keeps its own state + deep link.
  | "macros"
  | "soapMacros"
  | "billingMacros"
  | "packageBuilder"
  // "templates" is the outer wrapper for Contacts, Document Templates,
  // Narrative Templates ("reports"), SMS / Text Templates, Email Templates
  // ("emailSettings") and the Attorney Update Template. Child keys keep
  // their own state + deep links.
  | "templates"
  | "documents"
  | "reports"
  | "smsTemplates"
  // Email pickers: the Email button on a case (attorney) and on the patient's email.
  | "attorneyEmailTemplates"
  // The two cards inside Attorney Email Templates: the Send Update Template
  // ("attorneyUpdate") and the attorney email templates the A picker uses.
  | "attorneyEmails"
  | "patientEmailTemplates"
  // Patient questionnaires (Send form on the patient file).
  | "forms"
  | "textReminders"
  | "emailSettings"
  // Attorney case status update email + Active Cases list (Send Update).
  | "attorneyUpdate"
  // "If this is done, make this note" rules (Templates → Auto-Notes).
  | "autoNotes"
  // "admin" is the outer wrapper that nests the five admin-y subsections
  // (diagnostics, backup, recovery, security, subscription). Those child
  // keys still exist so each subsection's own expanded state, ?section=
  // deep links, and reset buttons keep working exactly as before — the
  // refactor is purely a visual / scroll-length improvement.
  | "admin"
  | "adminAccess"
  | "subscription"
  | "backup"
  | "recovery"
  | "security"
  | "account"
  | "diagnostics"
  // G.O.A.T. words & abbreviations — the editor lives on /settings/goat.
  | "goat"
  // G.O.A.T. Page briefing board: which boxes, and how each one is arranged.
  | "goatPage"
  // Office theme. Light or Dark is each person's own, on the same screen.
  | "themes"
  // This person's sidebar page order. Settings stays last.
  | "sidebar"
  // Sections that are not in the search catalog (see EXTRA_SECTIONS in
  // settings-search.ts) but still open and close like every other section.
  | "team"
  | "modules"
  | "marketing"
  | "treatmentPlan";

export const settingsSearchCatalog: Array<{
  key: SettingsSectionKey;
  title: string;
  description?: string;
  aliases?: string[];
  parent?: SettingsSectionKey;
}> = [
  // Office Settings wrapper + children
  {
    key: "officeSettings",
    title: "Office Settings",
    description: "Office information, case statuses, case page",
  },
  // Schedule: Office Hours, Appointment Types, Appointment Statuses, Rooms
  {
    key: "schedule",
    title: "Schedule",
    description: "office hours, appointment types, appointment statuses, rooms",
    aliases: ["appointment", "appointments", "office hours", "interval", "weekday", "slot", "room", "schedule settings"],
  },
  {
    key: "scheduleHours",
    title: "Office Hours",
    description: "open days and hours for each location, booking limits",
    aliases: ["hours", "open", "closed", "weekday", "interval", "slot", "block appointments", "override", "location hours"],
    parent: "schedule",
  },
  {
    key: "scheduleTypes",
    title: "Appointment Types",
    aliases: ["appointment type", "types", "duration", "new patient", "re-exam", "visit type", "color"],
    parent: "schedule",
  },
  {
    key: "scheduleStatuses",
    title: "Appointment Statuses",
    aliases: ["appointment status", "scheduled", "checked in", "checked out", "no show", "cancelled", "canceled"],
    parent: "schedule",
  },
  {
    key: "scheduleRooms",
    title: "Rooms",
    aliases: ["room", "rooms", "treatment room", "check in room", "check-in room"],
    parent: "schedule",
  },
  {
    key: "dashboard",
    title: "Reminders",
    description: "Case Flow rules, To Do preferences, follow-up rules",
    aliases: [
      "case flow",
      "todo",
      "to do",
      "reminder",
      "reminders",
      "reminder settings",
      "follow up",
      "follow-up",
      "priority",
      "mri due",
      "x-ray",
      "xray",
      "specialist appear",
      "warn",
      "grace period",
      "cleared from case flow",
    ],
  },
  {
    key: "caseStatuses",
    title: "Case Statuses",
    aliases: [
      "case status categories",
      "compliance",
      "compliance column",
      "use compliance",
      "compliance categories",
      "compliance options",
      "compliance colors",
      "status",
      "case status",
      "lien",
      "lop",
      "review",
      "review options",
      "case closed",
      "active",
      "discharged",
      "submitted",
      "paid",
      "dropped",
      "auto folder",
    ],
    parent: "officeSettings",
  },
  {
    key: "patientPage",
    title: "Case Page",
    description: "Which sections start open when you visit a case",
    aliases: [
      "patient page sections",
      "default open",
      "start open",
      "auto open",
      "always open",
      "notes",
      "notes always open",
      "panel",
      "expand",
      "collapse",
      "patient page",
      "patient file",
      "section",
    ],
    parent: "officeSettings",
  },
  {
    key: "sidebar",
    title: "Sidebar",
    aliases: ["sidebar", "menu", "order", "rearrange", "navigation", "nav", "drag"],
  },
  {
    key: "themes",
    title: "Themes",
    aliases: [
      "theme",
      "themes",
      "color",
      "colors",
      "colour",
      "dark",
      "light",
      "dark mode",
      "appearance",
      "sunset",
      "brand",
      "notegoat blue",
    ],
  },
  {
    key: "goat",
    title: "G.O.A.T.",
    description: "Words, abbreviations and synonym groups G.O.A.T. uses",
    aliases: ["goat", "g.o.a.t.", "ask", "abbreviation", "abbreviations", "synonym", "synonyms", "words", "terms", "rom", "pm", "pain management"],
  },
  {
    key: "goatPage",
    title: "G.O.A.T. Page",
    description: "Which boxes are on the G.O.A.T. Page, and what each box shows",
    aliases: ["goat page", "briefing", "board", "boxes", "end of day", "handoff", "tomorrow", "case snapshot"],
  },
  // Macros wrapper + children
  { key: "macros", title: "Macros" },
  {
    key: "soapMacros",
    title: "SOAP",
    aliases: [
      "soap macro settings","subjective", "objective", "assessment", "plan", "macro", "soap", "prompt", "salt"],
    parent: "macros",
  },
  {
    key: "billingMacros",
    title: "Billing Macro Settings",
    aliases: [
      "treatment",
      "treatments",
      "diagnosis",
      "diagnoses",
      "dx",
      "bundle",
      "bundles",
      "cpt",
      "icd",
      "billing macros",
      "folder",
      "price",
      "prices",
      "price schedule",
      "price schedules",
      "price list",
      "fee schedule",
      "effective date",
    ],
    parent: "macros",
  },
  {
    key: "packageBuilder",
    title: "Package Builder",
    aliases: ["cash", "package", "packages", "visits", "discount"],
    parent: "macros",
  },
  // Templates wrapper + children
  { key: "templates", title: "Templates" },
  {
    key: "contactCategories",
    title: "Contacts",
    aliases: [
      "contact categories",
      "attorney",
      "attorneys",
      "imaging center",
      "specialist",
      "acute care",
      "hospital",
      "urgent care",
      "sub-category",
      "sub-categories",
      "subcategory",
      "subcategories",
      "contact",
      "contacts",
    ],
    parent: "templates",
  },
  {
    key: "documents",
    title: "Document Templates",
    description: "letters, referrals, imaging requests",
    aliases: [
      "letter",
      "letters",
      "referral",
      "referrals",
      "imaging request",
      "pdf",
      "print",
    ],
    parent: "templates",
  },
  {
    key: "reports",
    title: "Narrative Templates",
    description: "long-form narrative reports",
    aliases: ["narrative", "narrative report", "narrative reports", "report template", "report templates", "report", "reports", "pdf", "print"],
    parent: "templates",
  },
  {
    key: "smsTemplates",
    title: "SMS / Text Templates",
    aliases: ["sms", "text", "text message", "messages", "imessage"],
    parent: "templates",
  },
  {
    key: "attorneyEmailTemplates",
    title: "Attorney Email Templates",
    aliases: ["attorney email", "email template", "email templates", "lawyer email", "records request", "bill sent", "status email", "mailto", "outlook", "email button", "update / status"],
    parent: "templates",
  },
  {
    key: "attorneyEmails",
    title: "Attorney Emails",
    aliases: ["attorney email templates list", "records request", "bill sent", "case check-in"],
    parent: "attorneyEmailTemplates",
  },
  {
    key: "patientEmailTemplates",
    title: "Patient Email Templates",
    aliases: ["patient email", "email template", "email templates", "welcome email", "follow up email", "mailto", "outlook", "email button"],
    parent: "templates",
  },
  {
    key: "forms",
    title: "Forms (patient questionnaires)",
    description: "Questionnaires you text or email to a patient, built from your Objective macros.",
    aliases: ["form", "forms", "questionnaire", "intake", "new patient questionnaire", "send form", "patient form", "survey"],
    parent: "templates",
  },
  {
    key: "textReminders",
    title: "Text Reminders",
    aliases: ["reminder", "appointment reminder", "automatic text", "imac", "mac", "sms", "24 hour", "8 am", "automation", "shortcut", "send reminders", "iphone reminders", "set up automatic reminders and messaging", "redo setup"],
    parent: "dashboard",
  },
  {
    key: "emailSettings",
    title: "Email Templates",
    aliases: ["email settings", "email", "send", "subject", "token", "outlook", "gmail", "patient file email", "email file", "email button"],
    parent: "templates",
  },
  {
    key: "attorneyUpdate",
    // Moved inside Templates → Attorney Email Templates, as the "Send Update Template" card.
    title: "Send Update Template",
    aliases: ["attorney update email", "attorney update", "case update", "case status update", "send update", "status email", "lawyer update", "update email", "active cases", "last update sent"],
    parent: "templates",
  },
  {
    key: "autoNotes",
    title: "Auto-Notes",
    aliases: ["auto note", "auto notes", "autonote", "automatic note", "if then", "rule", "rules", "r&b sent note", "note when", "make a note"],
    parent: "templates",
  },
  // Admin wrapper + children
  { key: "admin", title: "Admin" },
  {
    key: "office",
    title: "Office Information",
    aliases: [
      "logo",
      "fax",
      "phone",
      "email",
      "address",
      "delete password",
      "change password",
      "doctor",
      "doctor name",
      "office",
      "office name",
      "case number",
      "case number format",
      "case #",
      "account",
      "password",
      "office account settings",
    ],
    parent: "officeSettings",
  },
  {
    key: "adminAccess",
    title: "Roles & Permissions",
    description: "What each role (Staff, Manager, Admin) is allowed to open, add, edit and delete, plus the delete password.",
    aliases: [
      "role",
      "roles",
      "role settings",
      "role manager",
      "role approval",
      "role permissions",
      "permission",
      "permissions",
      "approval",
      "approvals",
      "allowed",
      "what can staff do",
      "staff",
      "manager",
      "managers",
      "admin",
      "admin access",
      "access",
      "who can edit",
      "who can delete",
      "contacts",
      "edit contacts",
      "add contacts",
      "delete password",
    ],
  },
  {
    key: "diagnostics",
    title: "Diagnostics",
    aliases: ["cloud", "row count", "local storage", "debug", "diagnostic"],
    parent: "admin",
  },
  {
    key: "backup",
    title: "Backup & Restore",
    aliases: ["backup", "export", "import"],
    parent: "admin",
  },
  {
    key: "recovery",
    title: "Data Recovery",
    aliases: ["recover", "snapshot", "restore"],
    parent: "admin",
  },
  {
    key: "security",
    title: "Security Baseline",
    aliases: ["security", "checklist", "hipaa", "phi"],
    parent: "admin",
  },
  {
    key: "subscription",
    title: "Subscription",
    aliases: ["plan", "billing", "stripe", "payment", "subscribe", "credit card"],
    parent: "admin",
  },
];

export const GOAT_SETTINGS_PAGE = { key: "goat", title: "G.O.A.T.", href: "/settings?tab=goat" } as const;

export function settingsHref(key: SettingsSectionKey): string {
  if (key === "goat") return "/settings?tab=goat#chat";
  if (key === "goatPage") return "/settings?tab=goat#goat-page";
  return `/settings?section=${key}`;
}
