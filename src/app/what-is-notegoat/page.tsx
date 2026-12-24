import type { Metadata } from "next";
import Link from "next/link";
import { AuthPageButton } from "@/components/auth/auth-page-button";
import { WhatIsNoteGoatActions } from "./what-is-notegoat-actions";
import { ScreenshotShowcase } from "./screenshot-showcase";

export const metadata: Metadata = {
  title: "What Is NoteGoat? | My Note Goat",
  description:
    "NoteGoat brings patients, SOAP notes, scheduling, Case Flow, billing, reports and the G.O.A.T. assistant together for chiropractic and personal-injury offices.",
};

/**
 * Apple device a feature needs. Automatic texting goes out through Apple's Shortcuts on
 * the office iPhone (or a Mac as a backup sender), so texting features need one.
 */
type AppleDevice = "iPhone" | "iMac" | "iPhone/iMac";

type Feature = { title: string; body: string; device?: AppleDevice };

const FEATURES: Feature[] = [
  {
    title: "Patient List and Case Files",
    body: "Every patient and case in one list. Open a case file to see demographics, referrals, appointments, the treatment plan and billing together.",
  },
  {
    title: "SOAP Notes with Macros",
    body: "Write Subjective, Objective, Assessment and Plan with your own one-tap macros, and let macro answers add the matching charges for you.",
  },
  {
    title: "Treatment Plans",
    body: "Set out what each weekday's visit contains, then use Fill Treatment Plan to write a stretch of routine visits from one finished note.",
  },
  {
    title: "Schedule",
    body: "Book a single visit or a whole plan of care at once, with a heads-up when a visit lands on a closed day.",
  },
  {
    title: "Text Reminders",
    body: "Write your own text messages and attach them to automatic appointment reminders, birthday texts, or one text to many patients.",
    device: "iPhone/iMac",
  },
  {
    title: "Case Flow",
    body: "A queue of what the office still owes each patient, like MRI referrals, liens and reports. Rows appear from the chart and clear themselves when the job is done.",
  },
  {
    title: "Key Dates",
    body: "Mark the days the office is Closed, Covered or Open, and see how many appointments sit on each date.",
  },
  {
    title: "Contacts",
    body: "Attorneys, imaging centers, specialists and insurance agents in one address book, ready to pick on the patient page and in macros.",
  },
  {
    title: "Reports and Letters",
    body: "Generate narrative reports and work or school notes from your own templates, edit the preview, attach encounters and a billing statement, then save as PDF.",
  },
  {
    title: "Patient Forms",
    body: "Build your own questionnaires, text or email one to a patient, and drop their answers into Objective as if you clicked the macros.",
  },
  {
    title: "Billing",
    body: "Charges and diagnosis codes on every visit, from macros, the treatment plan, the prior visit, or by hand.",
  },
  {
    title: "Statistics",
    body: "The weekly picture of the office, review follow-up, and an activity log of who did what.",
  },
];

const GOAT_POWERS: Feature[] = [
  {
    title: "G.O.A.T. Page",
    body: "Your briefing board. One welcome at the top with a greeting, the office name and today's counts, with G.O.A.T. Mail, today's schedule, intake and to-dos side by side.",
  },
  {
    title: "G.O.A.T. Assistant",
    body: "The small goat in the bottom-right corner of every page. Ask the way you'd ask a coworker, like \"who's coming in today\" or \"what's John Smith's date of birth\".",
  },
  {
    title: "G.O.A.T. Mail (Beta)",
    body: "Connect the office Outlook and G.O.A.T. sorts mail into buckets like New Patient Referral, Lien / LOP, R&B and Specialist/Imaging. It only reads mail and never sends, moves or deletes it.",
  },
  {
    title: "Imaging and Specialist Findings",
    body: "Ask for \"MRI findings\" and G.O.A.T. reads the impression level by level, by region. It also pulls the specialist's own recommendations, grouped by region.",
  },
  {
    title: "Case Review",
    body: "For owners and admins: see how many cases need an MRI, are waiting on reports, are ready to submit, or are waiting for checks.",
  },
  {
    title: "Book and Text in Plain Words",
    body: "Tell G.O.A.T. to book a visit, add a new patient, add a to-do or set up a text, and it shows one confirm card with exactly what will be saved.",
  },
];

const WHY: Feature[] = [
  {
    title: "Built for Personal-Injury Chiropractic",
    body: "Liens, attorneys, imaging referrals, specialist reports and narrative reports are part of the app, not add-ons.",
  },
  {
    title: "One Place for the Whole Office",
    body: "Patients, notes, schedule, billing, reports, contacts and team messages live together, so nothing gets copied between programs.",
  },
  {
    title: "An Assistant That Asks First",
    body: "G.O.A.T. never changes anything without a confirm card, and if it isn't sure which patient you mean, it asks instead of guessing.",
  },
  {
    title: "No Outside AI",
    body: "G.O.A.T. is rules-based and runs inside NoteGoat, so your data stays in your workspace.",
  },
  {
    title: "Your Words, Your Templates",
    body: "Your macros, text templates, document templates and forms are yours to write and change.",
  },
  {
    title: "Works on Your Phone",
    body: "Add G.O.A.T. to your phone's home screen and check the day from anywhere.",
  },
];

function GoatLogo({ size = 56 }: { size?: number }) {
  return (
    <img
      src="/goat-avatar/tablet-256.png"
      alt="My Note Goat"
      width={size}
      height={size}
      className="rounded-full object-cover"
      style={{ width: size, height: size }}
    />
  );
}

function SectionHeading({ id, eyebrow, title, lead }: { id: string; eyebrow: string; title: string; lead?: string }) {
  return (
    <div className="mx-auto max-w-3xl text-center">
      <p className="text-sm font-semibold uppercase tracking-wide text-[var(--brand-primary)]">{eyebrow}</p>
      <h2 id={id} className="mt-2 text-3xl font-semibold text-[var(--text-main)] sm:text-4xl">
        {title}
      </h2>
      {lead ? <p className="mt-3 text-[17px] leading-relaxed text-[var(--text-muted)]">{lead}</p> : null}
    </div>
  );
}

/** The ONE device tag used on every feature card that needs an Apple device. */
function DeviceTag({ device, dark = false }: { device: AppleDevice; dark?: boolean }) {
  return (
    <span
      className={`mt-1.5 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        dark ? "bg-white/10 text-[#cfe3f1]" : "bg-[var(--bg-soft)] text-[var(--brand-primary)]"
      }`}
    >
      (Compatible With {device})
    </span>
  );
}

function FeatureCard({ title, body, device, dark = false }: Feature & { dark?: boolean }) {
  return (
    <div
      className={
        dark
          ? "rounded-[22px] border border-white/15 bg-white/5 p-5 text-left"
          : "rounded-[22px] border border-[var(--line-soft)] bg-white p-5 text-left shadow-[0_10px_30px_rgba(16,38,58,0.06)]"
      }
    >
      <h3 className={`text-lg font-semibold ${dark ? "text-white" : "text-[var(--text-main)]"}`}>{title}</h3>
      {device ? (
        <div>
          <DeviceTag device={device} dark={dark} />
        </div>
      ) : null}
      <p className={`mt-2 text-[15px] leading-relaxed ${dark ? "text-[#cfe3f1]" : "text-[var(--text-muted)]"}`}>{body}</p>
    </div>
  );
}

export default function WhatIsNoteGoatPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-main)]">
      <header className="border-b border-[var(--line-soft)] bg-white/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/what-is-notegoat" className="flex min-w-0 items-center gap-2 sm:gap-3">
            <GoatLogo size={44} />
            <span className="hidden whitespace-nowrap text-base font-semibold min-[360px]:inline sm:text-lg">My Note Goat</span>
          </Link>
          <nav className="flex items-center gap-2" aria-label="Account">
            <span className="w-24 sm:w-28">
              <AuthPageButton href="/auth/login" className="!py-2 text-sm sm:text-base">
                Sign In
              </AuthPageButton>
            </span>
            <span className="w-24 sm:w-28">
              <AuthPageButton href="/auth/signup" variant="primary" className="!py-2 text-sm sm:text-base">
                Sign Up
              </AuthPageButton>
            </span>
          </nav>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="bg-[var(--bg-sidebar)] text-white">
          <div className="mx-auto max-w-4xl px-4 py-14 text-center sm:px-6 sm:py-20">
            <div className="flex justify-center">
              <GoatLogo size={112} />
            </div>
            <p className="mt-6 text-sm font-semibold uppercase tracking-wide text-[#8fd0f5]">
              For Chiropractic and Personal-Injury Offices
            </p>
            <h1 className="mt-3 text-4xl font-semibold leading-tight sm:text-5xl">What Is NoteGoat?</h1>
            {/* Centered with a wrapper: the site-wide `p { margin: 0 }` rule beats mx-auto on a <p>. */}
            <div className="mx-auto mt-5 max-w-2xl">
              <p className="text-lg leading-relaxed text-[#d5ebf8] sm:text-xl">
                NoteGoat is the all-in-one office system for chiropractic and personal-injury practices. Patients,
                SOAP notes, scheduling, Case Flow, billing and reports live in one place, with G.O.A.T., your office
                assistant, ready to help in plain words.
              </p>
            </div>
            <div className="mt-8 flex justify-center">
              <WhatIsNoteGoatActions tone="dark" />
            </div>
          </div>
        </section>

        {/* See It In Action: real Demo Office screenshots */}
        <ScreenshotShowcase />

        {/* Features */}
        <section aria-labelledby="features-title" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <SectionHeading
            id="features-title"
            eyebrow="What NoteGoat Can Do"
            title="Everything Your Office Needs, in One Place"
            lead="From the first phone call to the final narrative report, NoteGoat follows the way a personal-injury chiropractic office really works."
          />
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <FeatureCard key={f.title} {...f} />
            ))}
          </div>
        </section>

        {/* G.O.A.T. powers */}
        <section aria-labelledby="goat-title" className="bg-[var(--bg-sidebar)] text-white">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-sm font-semibold uppercase tracking-wide text-[#8fd0f5]">The Powers of G.O.A.T.</p>
              <h2 id="goat-title" className="mt-2 text-3xl font-semibold sm:text-4xl">
                Meet G.O.A.T., Your Office Assistant
              </h2>
              <p className="mt-3 text-[17px] leading-relaxed text-[#d5ebf8]">
                Type the way you talk. G.O.A.T. looks things up, reads reports, sorts the office mail and sets up
                the next step, and it always shows a confirm card before anything is saved.
              </p>
            </div>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {GOAT_POWERS.map((f) => (
                <FeatureCard key={f.title} {...f} dark />
              ))}
            </div>
          </div>
        </section>

        {/* Why */}
        <section aria-labelledby="why-title" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <SectionHeading
            id="why-title"
            eyebrow="Why NoteGoat"
            title="Why NoteGoat Stands Out"
            lead="Built around personal-injury chiropractic work, with an assistant that helps without ever acting on its own."
          />
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {WHY.map((f) => (
              <FeatureCard key={f.title} {...f} />
            ))}
          </div>
        </section>

        {/* Closing call to action */}
        <section aria-labelledby="cta-title" className="px-4 pb-14 sm:px-6 sm:pb-20">
          <div className="mx-auto max-w-4xl rounded-[26px] border border-[var(--line-soft)] bg-white p-8 text-center shadow-[0_20px_50px_rgba(16,38,58,0.10)] sm:p-12">
            <div className="flex justify-center">
              <GoatLogo size={80} />
            </div>
            <h2 id="cta-title" className="mt-5 text-3xl font-semibold">
              See NoteGoat for Yourself
            </h2>
            <div className="mx-auto mt-3 max-w-xl">
              <p className="text-[17px] leading-relaxed text-[var(--text-muted)]">
                Try the demo office, or create your account and set up your office your way.
              </p>
            </div>
            <div className="mt-7 flex justify-center">
              <WhatIsNoteGoatActions tone="light" />
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--line-soft)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 py-6 text-sm text-[var(--text-muted)] sm:flex-row sm:px-6">
          <div className="flex items-center gap-2">
            <GoatLogo size={28} />
            <span>My Note Goat</span>
          </div>
          <div className="flex items-center gap-4">
            <Link href="/auth/login" className="font-semibold text-[var(--brand-primary)]">
              Sign In
            </Link>
            <Link href="/auth/signup" className="font-semibold text-[var(--brand-primary)]">
              Sign Up
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
