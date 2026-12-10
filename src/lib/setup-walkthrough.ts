/**
 * Setup Walkthrough: the question-driven setup a new office's owner sees.
 *
 * One section per major area of Settings. Office Info always runs. Every
 * other section asks a Yes/No question first: Yes walks through that area's
 * items one at a time (what it is, why it matters, and a button that opens
 * that exact part of Settings); No moves on ("You can set this up later in
 * Settings.").
 *
 * The walkthrough never creates, changes, or deletes office data by itself.
 * It only opens Settings. The only thing it saves is its own progress, in the
 * cloud key casemate.setup-walkthrough.v1 (workspace_kv; this browser keeps a
 * cache like every other key). Team members never see it.
 *
 * Pure (no React, no storage) so the tests can check it.
 */

import type { SettingsSectionKey } from "@/lib/settings-catalog";

export const SETUP_WALKTHROUGH_KEY = "casemate.setup-walkthrough.v1";

export interface WalkthroughItem {
  id: string;
  title: string;
  /** Plain words: what this is. */
  what: string;
  /** Plain words: why it matters. */
  why: string;
  /** Settings section it opens (?section=<key>), or a full path. */
  section?: SettingsSectionKey;
  href?: string;
  /** The section's heading on the Settings page, used to scroll to it. */
  heading?: string;
  /** A short example, so a feature makes sense before it is set up. */
  example?: string;
}

export interface WalkthroughSection {
  id: string;
  title: string;
  /** null = always runs (Office Info). */
  question: string | null;
  /** What saying Yes covers, in plain words. */
  includes: string;
  items: WalkthroughItem[];
}

export const SKIP_NOTE = "You can set this up later in Settings.";

export const WALKTHROUGH_SECTIONS: WalkthroughSection[] = [
  {
    id: "office",
    title: "Your Office",
    question: null,
    includes: "Your office information, hours, case statuses, case page, colors, and sidebar.",
    items: [
      {
        id: "office-information",
        title: "Office Information",
        what: "Your office name, address, phone, fax, email, logo, and the doctors who work there. If you have more than one office, add each location here. It starts empty.",
        why: "This fills in the top of your letters and reports, your text messages, and anywhere the app shows your office name. Nothing else in the app knows who you are until this is filled in.",
        section: "office",
        heading: "Office Information",
      },
      {
        id: "office-hours",
        title: "Office Hours",
        what: "The days and hours your office is open.",
        why: "The schedule only offers times when you are open, and text reminders skip days you are closed.",
        section: "scheduleHours",
        heading: "Office Hours",
      },
      {
        id: "case-statuses",
        title: "Case Statuses",
        what: "Where each patient's case stands. You start with Active, Discharged, Submitted, Dropped, and Paid. Rename them, add your own, or remove ones you don't use. Lien / LOP options start empty; add them if you use liens.",
        why: "Statuses drive your Case Flow lists, your dashboard counts, and which cases count as closed.",
        example: "A new patient starts as Active. When care ends they move to Discharged, then Submitted once the bill goes out, and Paid when it settles.",
        section: "caseStatuses",
        heading: "Case Statuses",
      },
      {
        id: "case-page",
        title: "Case Page",
        what: "Which parts show on each patient's case page. Everything starts turned on.",
        why: "Hide the parts your office never uses so the case page stays short.",
        section: "patientPage",
        heading: "Case Page",
      },
      {
        id: "themes",
        title: "Themes",
        what: "The colors of the app. Pick the one you like.",
        why: "Only changes how the app looks. You can change it any time.",
        section: "themes",
        heading: "Themes",
      },
      {
        id: "sidebar",
        title: "Sidebar",
        what: "The menu on the left. Choose which pages show there and in what order.",
        why: "Put the pages you use most at the top and hide the ones you never open.",
        section: "sidebar",
        heading: "Sidebar",
      },
    ],
  },
  {
    id: "scheduling",
    title: "Appointments & Scheduling",
    question: "Will you be using the appointments and scheduling system?",
    includes: "Appointment types (like New Patient or Office Visit), appointment statuses, and rooms.",
    items: [
      {
        id: "appointment-types",
        title: "Appointment Types",
        what: "The kinds of visits you book, each with a length and a color. It starts empty.",
        why: "When you book a visit you pick its type, and the schedule uses the type's length and color.",
        example: "New Patient, 45 minutes, blue. Office Visit, 15 minutes, green. Re-Exam, 30 minutes, purple.",
        section: "scheduleTypes",
        heading: "Appointment Types",
      },
      {
        id: "appointment-statuses",
        title: "Appointment Statuses",
        what: "The steps a visit goes through on the schedule, like Scheduled, Checked In, and Completed. They start with the usual set, and you can change them.",
        why: "Statuses show your front desk at a glance who is here, who is with the doctor, and who missed their visit.",
        section: "scheduleStatuses",
        heading: "Appointment Statuses",
      },
      {
        id: "rooms",
        title: "Rooms",
        what: "The treatment rooms in your office. It starts empty.",
        why: "Lets you see which room each patient is in. Skip this if you don't track rooms.",
        section: "scheduleRooms",
        heading: "Rooms",
      },
    ],
  },
  {
    id: "texts",
    title: "Text Reminders & Messages",
    question: "Will you be sending text reminders or messages to patients?",
    includes: "Your text messages and automatic appointment and birthday reminders. Every reminder starts turned off.",
    items: [
      {
        id: "text-messages",
        title: "Text Messages",
        what: "Saved messages you can send to a patient with one tap. It starts empty.",
        why: "Saves typing the same thing over and over.",
        example: "Hi {first name}, this is {office name}. We have an opening tomorrow at 10. Would you like it?",
        section: "smsTemplates",
        heading: "SMS / Text Templates",
      },
      {
        id: "text-reminders",
        title: "Text Reminders",
        what: "Automatic reminders the day before a visit, plus optional birthday texts. They go out from your office's own phone or Mac, which you connect here. Every reminder starts turned off.",
        why: "Fewer missed visits. Nothing is ever sent until you connect a device and turn it on yourself. The button below opens Set up automatic Reminders and Messaging, which walks you through it.",
        section: "textReminders",
        // Opens the Set up automatic Reminders and Messaging steps there.
        href: "/settings?section=textReminders&setup=messaging",
        heading: "Text Reminders",
      },
    ],
  },
  {
    id: "team",
    title: "Team Members",
    question: "Do you wish to add team members?",
    includes: "Logins for your front desk, assistants, or other doctors, and what each one can see. If you run the office on your own, say No.",
    items: [
      {
        id: "team-members",
        title: "Team Members",
        what: "Each person gets their own login to your office. You set their email and a password (at least 8 characters).",
        why: "Everyone works in the same office data, and you can see who did what.",
        section: "team",
        heading: "Team Members",
      },
      {
        id: "roles",
        title: "Roles & Permissions",
        what: "What each role can see and do. For example, the front desk can book visits but not see billing.",
        why: "Keeps private parts of the office, like billing and reports, to the people who need them.",
        example: "Front Desk: Schedule, Patient List, Contacts. Associate Doctor: everything except Billing and Settings.",
        section: "adminAccess",
        heading: "Roles & Permissions",
      },
    ],
  },
  {
    id: "marketing",
    title: "Marketing",
    question: "Will you be tracking marketing visits, like visits to attorney offices?",
    includes: "Your marketing reps and the types of visits they log.",
    items: [
      {
        id: "marketing",
        title: "Reps & Visit Types",
        what: "The people who do marketing for your office (it starts empty), and the kinds of visits they log, like Drop-Off or Lunch.",
        why: "The Marketing page uses these to track who visited whom and which visits bring in cases.",
        section: "marketing",
        heading: "Marketing",
      },
    ],
  },
  {
    id: "soap",
    title: "Macros For Notes",
    question: "Will you be using macros for notes?",
    includes: "SOAP macros (short phrases you add to a note with one tap) and how a new note starts from the last one.",
    items: [
      {
        id: "soap-macros",
        title: "SOAP Macros",
        what: "Buttons that add your own wording to a note's Subjective, Objective, Assessment, or Plan. They start empty: you write your own.",
        why: "Write a full note in a few taps instead of typing it every visit.",
        example: "Subjective: \"Patient reports neck pain, 6/10, worse when turning the head.\" Objective: \"Cervical ROM reduced in rotation, tenderness at C5-C6.\" Assessment: \"Improving as expected.\" Plan: \"Continue care 3x per week for 4 weeks.\"",
        section: "soapMacros",
        heading: "SOAP",
      },
      {
        id: "salt-defaults",
        title: "Encounter SALT Defaults",
        what: "SALT means Same As Last Time. When you start a new note, the parts you pick here (for example Subjective and Objective) are copied from the patient's last note, ready for you to edit.",
        why: "Most follow-up visits look a lot like the last one, so you only change what is different.",
        example: "Turn on SALT for Subjective and Objective. On the patient's next visit the new note opens with last visit's Subjective and Objective already filled in.",
        section: "soapMacros",
        heading: "SOAP",
      },
      {
        id: "next-objective",
        title: "After An Exam, Start The Next Objective",
        what: "An exam note has a long Objective (every test you did). This setting makes the next regular visit copy only the parts you pick, like Palpation, instead of the whole exam.",
        why: "Keeps follow-up notes short and accurate instead of repeating the full exam every visit.",
        example: "After a New Patient exam with range of motion, orthopedic tests, and palpation, the next Office Visit starts with only Palpation.",
        section: "soapMacros",
        heading: "SOAP",
      },
      {
        id: "auto-notes",
        title: "Auto-Notes",
        what: "Short notes the app can add for you automatically, like a line when a visit is checked out. They start turned off.",
        why: "Saves small repeated steps. Turn on only the ones you want.",
        section: "autoNotes",
        heading: "Auto-Notes",
      },
    ],
  },
  {
    id: "treatment",
    title: "Treatment Plans",
    question: null,
    includes: "How treatment plans work.",
    items: [
      {
        id: "treatment-plan",
        title: "Treatment Plan",
        what: "A plan of care for a patient: how many visits, how often, and for how long. You build it on the patient's case.",
        why: "The app counts visits against the plan, shows when a re-exam is due, and can fill the Plan part of each note from it.",
        example: "3 visits a week for 4 weeks, then 2 a week for 4 weeks, with a re-exam after visit 12.",
        section: "treatmentPlan",
        heading: "Treatment Plan",
      },
    ],
  },
  {
    id: "billing",
    title: "Billing",
    question: "Will you be billing from My Note Goat?",
    includes: "Treatment charges (names and codes are filled in for you, with no prices) and every diagnosis code.",
    items: [
      {
        id: "charges",
        title: "Treatment Macros",
        what: "Your treatments with their codes, like CMT 1-2 (98940). The common ones are already listed with no prices. Add your own price to each one, and add or remove treatments.",
        why: "Each visit's charges come from this list, so bills come out right.",
        section: "billingMacros",
        heading: "Billing Macro Settings",
      },
      {
        id: "dx-codes",
        title: "Diagnosis Codes",
        what: "The diagnosis codes you use, already filled in and sorted into folders. Diagnosis bundles (groups of codes you add together) start empty; make your own.",
        why: "Pick codes for a case quickly, and they flow onto bills and reports.",
        example: "A bundle called Neck Injury with S13.4XXA and S16.1XXA adds both codes in one tap.",
        section: "billingMacros",
        heading: "Billing Macro Settings",
      },
    ],
  },
  {
    id: "packages",
    title: "Packages",
    question: "Do you want to set up Packages?",
    includes: "Prepaid packages of visits or treatments that patients can buy.",
    items: [
      {
        id: "packages",
        title: "Package Builder",
        what: "Build a package: what it includes, how many visits, and the price. It starts empty.",
        why: "Sell care up front, and the app tracks how many visits are left on each patient's package.",
        example: "10 Adjustments for $400, good for 6 months.",
        section: "packageBuilder",
        heading: "Package Builder",
      },
    ],
  },
  {
    id: "contacts",
    title: "Contacts",
    question: "Will you be keeping contacts, like attorneys, imaging centers, and specialists?",
    includes: "The kinds of contacts you keep. The usual categories are set up for you; no contacts are added.",
    items: [
      {
        id: "contact-types",
        title: "Contact Categories",
        what: "A top-level category is the main kind of contact, like Attorney or Specialist. Each can have smaller groups under it, like Orthopedic under Specialist. You start with Attorney, Imaging Center, Specialist, Acute Care, and Insurance Agent, with no actual contacts.",
        why: "Categories decide where a contact shows up, like in the attorney or specialist pickers on a case.",
        section: "contactCategories",
        heading: "Contacts",
      },
      {
        id: "contacts-page",
        title: "Your Contacts",
        what: "The Contacts page, where you add the actual attorneys, imaging centers, and specialists you work with.",
        why: "Once they are in, you pick them on a case instead of typing their details.",
        href: "/contacts",
      },
    ],
  },
  {
    id: "letters",
    title: "Templates & Forms",
    question: "Will you be sending letters, reports, emails, or patient forms from My Note Goat?",
    includes: "Referral and letter templates, narrative reports, email templates, and patient forms.",
    items: [
      {
        id: "fixed-templates",
        title: "Specialist And Imaging Templates",
        what: "Two fixed templates: the Specialist Template is used for every specialist referral you print, and the Imaging Template for every imaging referral. Edit their wording; they fill in the patient's details for you.",
        why: "Every referral comes out the same, with your header, and you never retype patient details.",
        section: "documents",
        heading: "Document Templates",
      },
      {
        id: "letters",
        title: "Letter Templates",
        what: "Your own letters, like school notes, work notes, or gym notes. It starts empty.",
        why: "Print a letter for a patient in seconds with their name and dates filled in.",
        section: "documents",
        heading: "Document Templates",
      },
      {
        id: "reports",
        title: "Narrative Report Templates",
        what: "Your long reports, like a discharge narrative. It starts completely empty: you write your own.",
        why: "The app fills in the patient's details, visits, and findings so a report takes minutes.",
        section: "reports",
        heading: "Narrative Templates",
      },
      {
        id: "attorney-emails",
        title: "Attorney Email Templates",
        what: "Emails you send to a patient's attorney, like a case update. It starts empty.",
        why: "Send an attorney a full update with one click, with the case details filled in.",
        section: "attorneyEmailTemplates",
        heading: "Attorney Email Templates",
      },
      {
        id: "patient-emails",
        title: "Patient Email Templates",
        what: "Emails you send to patients, like a welcome or visit summary. It starts empty.",
        why: "Same email every time, with the patient's details filled in.",
        section: "patientEmailTemplates",
        heading: "Patient Email Templates",
      },
      {
        id: "forms",
        title: "Patient Forms",
        what: "Questionnaires patients fill out, like an intake form. Build forms after your macros: a form answer can link straight to a macro, so it lands in the note for you.",
        why: "Patients answer before the visit, and their answers flow into the note.",
        section: "forms",
        heading: "Forms",
      },
    ],
  },
  {
    id: "account",
    title: "Your Account",
    question: null,
    includes: "Features, support diagnostics, backups, and data recovery.",
    items: [
      {
        id: "features",
        title: "Features",
        what: "Turn whole parts of the app on or off, like Marketing or Packages.",
        why: "Hide what you don't use so the app stays simple.",
        section: "modules",
        heading: "Features",
      },
      {
        id: "diagnostics",
        title: "Diagnostics",
        what: "A support report about your app. If something isn't working, send it to us from here.",
        why: "Lets us find and fix your problem quickly.",
        section: "diagnostics",
        heading: "Diagnostics",
      },
      {
        id: "backup",
        title: "Backup & Restore",
        what: "Download a copy of your office data, or restore from one.",
        why: "Your data is saved in the cloud, and this gives you your own copy too.",
        section: "backup",
        heading: "Backup & Restore",
      },
      {
        id: "recovery",
        title: "Data Recovery",
        what: "Bring back things that were deleted.",
        why: "A safety net if something is removed by mistake.",
        section: "recovery",
        heading: "Data Recovery",
      },
    ],
  },
];

export type WalkthroughAnswer = "yes" | "no";

export interface WalkthroughProgress {
  /** Yes/No per section id (Office Info is never asked). */
  answers: Record<string, WalkthroughAnswer>;
  /** Item ids the owner opened. */
  opened: Record<string, true>;
  /** Where to resume: a section id and a step (-1 = the question / intro screen). */
  sectionId: string;
  step: number;
  /** Has the owner seen the welcome screen? */
  started: boolean;
  /** "Finish Later": stop opening on its own; resume from Settings. */
  laterAt: string;
  /** Went all the way through. */
  finishedAt: string;
  updatedAt: string;
}

export function emptyProgress(): WalkthroughProgress {
  return { answers: {}, opened: {}, sectionId: WALKTHROUGH_SECTIONS[0].id, step: -1, started: false, laterAt: "", finishedAt: "", updatedAt: "" };
}

const sectionIds = new Set(WALKTHROUGH_SECTIONS.map((s) => s.id));
const itemIds = new Set(WALKTHROUGH_SECTIONS.flatMap((s) => s.items.map((i) => i.id)));

export function normalizeProgress(value: unknown): WalkthroughProgress {
  const base = emptyProgress();
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return base;
    }
  }
  if (!v || typeof v !== "object") return base;
  const row = v as Partial<WalkthroughProgress>;
  const answers: Record<string, WalkthroughAnswer> = {};
  if (row.answers && typeof row.answers === "object") {
    for (const [k, a] of Object.entries(row.answers)) if (sectionIds.has(k) && (a === "yes" || a === "no")) answers[k] = a;
  }
  const opened: Record<string, true> = {};
  if (row.opened && typeof row.opened === "object") {
    for (const [k, a] of Object.entries(row.opened)) if (itemIds.has(k) && a === true) opened[k] = true;
  }
  const sectionId = typeof row.sectionId === "string" && sectionIds.has(row.sectionId) ? row.sectionId : base.sectionId;
  const section = sectionById(sectionId);
  const step = typeof row.step === "number" && Number.isInteger(row.step) ? Math.max(-1, Math.min(row.step, section.items.length - 1)) : -1;
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  return {
    answers,
    opened,
    sectionId,
    step,
    started: row.started === true,
    laterAt: str(row.laterAt),
    finishedAt: str(row.finishedAt),
    updatedAt: str(row.updatedAt),
  };
}

export function sectionById(id: string): WalkthroughSection {
  return WALKTHROUGH_SECTIONS.find((s) => s.id === id) ?? WALKTHROUGH_SECTIONS[0];
}

export function sectionIndex(id: string): number {
  return Math.max(0, WALKTHROUGH_SECTIONS.findIndex((s) => s.id === id));
}

/** Where a Yes/No section's first screen is: the question (-1). Office Info starts on its first item. */
export function firstStep(section: WalkthroughSection): number {
  return section.question === null ? 0 : -1;
}

export type WalkthroughPosition = { sectionId: string; step: number } | "done";

/** Next position after the current screen. */
export function nextPosition(progress: Pick<WalkthroughProgress, "sectionId" | "step" | "answers">): WalkthroughPosition {
  const section = sectionById(progress.sectionId);
  const answer = section.question === null ? "yes" : progress.answers[section.id];
  if (answer === "yes" && progress.step < section.items.length - 1) {
    return { sectionId: section.id, step: progress.step + 1 };
  }
  const i = sectionIndex(section.id);
  const next = WALKTHROUGH_SECTIONS[i + 1];
  if (!next) return "done";
  return { sectionId: next.id, step: firstStep(next) };
}

/** Previous position (null at the very start). */
export function previousPosition(progress: Pick<WalkthroughProgress, "sectionId" | "step" | "answers">): { sectionId: string; step: number } | null {
  const section = sectionById(progress.sectionId);
  if (progress.step > firstStep(section)) return { sectionId: section.id, step: progress.step - 1 };
  const i = sectionIndex(section.id);
  const prev = WALKTHROUGH_SECTIONS[i - 1];
  if (!prev) return null;
  const answer = prev.question === null ? "yes" : progress.answers[prev.id];
  return { sectionId: prev.id, step: answer === "yes" ? prev.items.length - 1 : firstStep(prev) };
}

/** Sections done so far: Office Info once passed, each other section once answered Yes or No. */
export function answeredCount(progress: WalkthroughProgress): number {
  return WALKTHROUGH_SECTIONS.filter((s) => {
    if (s.question !== null) return Boolean(progress.answers[s.id]);
    return Boolean(progress.finishedAt) || sectionIndex(progress.sectionId) > sectionIndex(s.id);
  }).length;
}

/** The link an item opens. */
export function itemHref(item: WalkthroughItem): string {
  if (item.href) return item.href;
  return `/settings?section=${item.section}&walk=1`;
}

/** Newer wins (two computers both moving through it). */
export function mergeProgress(local: WalkthroughProgress, cloud: unknown): WalkthroughProgress {
  const c = normalizeProgress(cloud);
  return (c.updatedAt || "") > (local.updatedAt || "") ? c : local;
}

/**
 * Should the walkthrough open on its own? Only for the owner (never a team
 * member, never the Demo Office), only while it is not finished and the owner
 * has not pressed Finish Later, and only for a new office: one flagged at
 * sign-up, or an office the cloud says is still completely empty (the old
 * 5-step pop-up's rule).
 */
export function shouldAutoOpen(input: {
  isTeamMember: boolean;
  isDemo: boolean;
  blankOffice: boolean;
  cloudSaysEmpty: boolean;
  progress: WalkthroughProgress;
}): boolean {
  if (input.isTeamMember || input.isDemo) return false;
  if (input.progress.finishedAt || input.progress.laterAt) return false;
  return input.blankOffice || input.cloudSaysEmpty;
}

/** Does Settings show the Setup Walkthrough card (resume)? Owner only, new office or already started, not finished. */
export function showResumeCard(input: { isTeamMember: boolean; isDemo: boolean; blankOffice: boolean; progress: WalkthroughProgress }): boolean {
  if (input.isTeamMember || input.isDemo) return false;
  if (input.progress.finishedAt) return false;
  return input.blankOffice || input.progress.started;
}
