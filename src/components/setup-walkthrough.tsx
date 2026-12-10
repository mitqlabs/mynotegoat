"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ScrollLock } from "@/components/scroll-lock";
import { OPEN_SETUP_WALKTHROUGH_EVENT, loadWalkthroughProgress, refreshWalkthroughFromCloud, useSetupWalkthroughProgress } from "@/hooks/use-setup-walkthrough";
import { isDemoWorkspaceId } from "@/lib/demo-office";
import { isBlankOffice } from "@/lib/office-starter";
import {
  SKIP_NOTE,
  WALKTHROUGH_SECTIONS,
  firstStep,
  itemHref,
  nextPosition,
  previousPosition,
  sectionById,
  sectionIndex,
  shouldAutoOpen,
  type WalkthroughItem,
} from "@/lib/setup-walkthrough";
import { getCurrentMembershipSync } from "@/lib/workspace-membership";
import { getActiveWorkspaceIdSync } from "@/lib/workspace-storage";

export const OPEN_SETTINGS_SECTION_EVENT = "notegoat:open-settings-section";

/** Office name from this browser's copy of Office Information ("" when none). */
function cachedOfficeName(): string {
  try {
    const raw = window.localStorage.getItem("casemate.office-settings.v1");
    const name = raw ? (JSON.parse(raw) as { officeName?: unknown }).officeName : "";
    return typeof name === "string" ? name.trim() : "";
  } catch {
    return "";
  }
}

/**
 * The Setup Walkthrough (see setup-walkthrough.ts). Rendered by the portal
 * layout for office owners only. Opens on its own for a new office; Settings
 * has a card to resume it. It only opens Settings sections; it never changes
 * office data itself.
 */
export function SetupWalkthrough({ isTeamMember: isMemberProp }: { isTeamMember: boolean }) {
  const [isTeamMember] = useState(() => isMemberProp || Boolean(getCurrentMembershipSync()?.isMember));
  const { progress, update } = useSetupWalkthroughProgress();
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [docked, setDocked] = useState(false);
  const [skipped, setSkipped] = useState<string | null>(null);
  const [atDone, setAtDone] = useState(false);
  const [blank] = useState(() => isBlankOffice());
  const [isDemo] = useState(() => isDemoWorkspaceId(getActiveWorkspaceIdSync()));

  // Open on its own: a new office right away; an older, still-empty office only
  // after the cloud confirms it is empty (same rule as the old setup pop-up).
  useEffect(() => {
    if (isTeamMember || isDemo) return;
    if (blank) {
      // Another computer may have finished it or pressed Finish Later.
      let cancelled = false;
      void refreshWalkthroughFromCloud().then(() => {
        if (cancelled) return;
        const latest = loadWalkthroughProgress();
        if (!latest.finishedAt && !latest.laterAt) setOpen(true);
      });
      return () => {
        cancelled = true;
      };
    }
    if (progress.finishedAt || progress.laterAt) return;
    if (cachedOfficeName()) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void import("@/lib/onboarding-gate").then(async ({ mayShowSetupWizard, probeCloudOffice }) => {
        const probe = await probeCloudOffice();
        if (cancelled) return;
        const cloudSaysEmpty = mayShowSetupWizard({ isTeamMember, localCompleted: false, probe });
        if (shouldAutoOpen({ isTeamMember, isDemo, blankOffice: false, cloudSaysEmpty, progress })) setOpen(true);
      });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
    // Decided once per page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Settings → Setup Walkthrough → Resume.
  const onOpenRef = useRef<() => void>(() => {});
  useEffect(() => {
    onOpenRef.current = () => {
      if (isTeamMember) return;
      update({ laterAt: "" });
      setDocked(false);
      setAtDone(false);
      setOpen(true);
    };
  });
  useEffect(() => {
    const onOpen = () => onOpenRef.current();
    window.addEventListener(OPEN_SETUP_WALKTHROUGH_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SETUP_WALKTHROUGH_EVENT, onOpen);
  }, []);

  if (isTeamMember || !open) return null;

  const section = sectionById(progress.sectionId);
  const total = WALKTHROUGH_SECTIONS.length;
  const index = sectionIndex(section.id);
  const item: WalkthroughItem | null = progress.step >= 0 ? section.items[progress.step] ?? null : null;

  const finishLater = () => {
    update({ laterAt: new Date().toISOString() });
    setOpen(false);
    setDocked(false);
  };

  const goTo = (pos: ReturnType<typeof nextPosition>) => {
    setSkipped(null);
    if (pos === "done") {
      setAtDone(true);
      return;
    }
    setAtDone(false);
    update({ sectionId: pos.sectionId, step: pos.step });
  };

  const answer = (value: "yes" | "no") => {
    const answers = { ...progress.answers, [section.id]: value };
    update({ answers });
    if (value === "yes") {
      setSkipped(null);
      update({ step: 0 });
      return;
    }
    const pos = nextPosition({ sectionId: section.id, step: -1, answers });
    goTo(pos);
    setSkipped(section.title);
  };

  const back = () => {
    setSkipped(null);
    if (atDone) {
      setAtDone(false);
      return;
    }
    const pos = previousPosition(progress);
    if (pos) update({ sectionId: pos.sectionId, step: pos.step });
    else update({ started: false });
  };

  const openItem = (target: WalkthroughItem) => {
    update({ opened: { ...progress.opened, [target.id]: true } });
    setDocked(true);
    const href = itemHref(target);
    if (pathname.startsWith("/settings") && target.section && href.startsWith("/settings?")) {
      window.history.replaceState(window.history.state, "", href);
      window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: target.section, heading: target.heading ?? "" } }));
    } else {
      router.push(href);
      if (target.section && href.startsWith("/settings?")) {
        // Once Settings has opened, bring that section into view.
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: target.section, heading: target.heading ?? "" } }));
        }, 1500);
      }
    }
  };

  // Docked: a small card while the owner works in Settings.
  if (docked && item) {
    return (
      <aside
        aria-label="Setup Walkthrough"
        className="panel-card fixed bottom-4 right-4 z-[60] w-[min(360px,calc(100vw-2rem))] p-4 text-[var(--text-main)] shadow-[0_18px_40px_rgba(0,0,0,0.35)]"
        data-brand="blue"
        data-tone="dark"
        data-testid="setup-walkthrough-docked"
      >
        <p className="text-xs font-semibold text-[var(--text-muted)]">
          Setup Walkthrough · {section.title}
        </p>
        <h3 className="mt-1 text-lg font-semibold">{item.title}</h3>
        <p className="mt-1 text-sm text-[var(--text-muted)]">{item.what}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn btn-primary btn-sm" onClick={() => setDocked(false)} type="button">
            Back To Walkthrough
          </button>
          <button className="btn btn-secondary btn-sm" onClick={finishLater} type="button">
            Finish Later
          </button>
        </div>
      </aside>
    );
  }

  const header = (title: string, label: string) => (
    <>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-[var(--text-muted)]">{label}</p>
          <h2 className="text-2xl font-semibold">{title}</h2>
        </div>
        <button className="btn btn-secondary btn-sm" data-testid="setup-walkthrough-later" onClick={finishLater} type="button">
          Finish Later
        </button>
      </div>
      <div aria-hidden className="mb-4 flex items-center gap-1">
        {WALKTHROUGH_SECTIONS.map((s, i) => (
          <div
            className={`h-1.5 flex-1 rounded-full ${
              atDone || i < index ? "bg-[var(--brand-primary)]" : i === index && progress.started ? "bg-[var(--brand-primary)]/60" : "bg-[var(--line-soft)]"
            }`}
            key={s.id}
          />
        ))}
      </div>
    </>
  );

  let body: React.ReactNode;
  if (!progress.started) {
    body = (
      <>
        {header("Welcome To My Note Goat", "Setup Walkthrough")}
        <div className="space-y-3 text-[15px] leading-relaxed">
          {blank && <p>Your office starts empty. Nothing from any other office is in here, so everything you see will be yours.</p>}
          <p>
            This walkthrough goes through each part of Settings, one at a time. For each part we ask one question: will you use it?
          </p>
          <p>
            Say <strong>Yes</strong> and we walk you through setting it up, in plain words. Say <strong>No</strong> and we move on. You can set anything up later in Settings.
          </p>
          <p className="text-[var(--text-muted)]">You can stop at any time with Finish Later, and pick up where you left off from Settings.</p>
        </div>
        <div className="mt-6 flex justify-end">
          <button
            className="btn btn-primary"
            data-testid="setup-walkthrough-start"
            onClick={() => update({ started: true, sectionId: WALKTHROUGH_SECTIONS[0].id, step: firstStep(WALKTHROUGH_SECTIONS[0]) })}
            type="button"
          >
            Start
          </button>
        </div>
      </>
    );
  } else if (atDone) {
    body = (
      <>
        {header("You're All Set", "Setup Walkthrough")}
        <ul className="space-y-1.5" data-testid="setup-walkthrough-summary">
          {WALKTHROUGH_SECTIONS.map((s) => {
            const said = s.question === null ? "yes" : progress.answers[s.id];
            return (
              <li className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-sm" key={s.id}>
                <span className="font-semibold">{s.title}</span>
                <span className="text-[var(--text-muted)]">{said === "yes" ? "Set Up" : said === "no" ? "Skipped" : "Not Answered"}</span>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-sm text-[var(--text-muted)]">Anything you skipped is waiting in Settings whenever you want it.</p>
        <div className="mt-6 flex flex-wrap justify-between gap-2">
          <button className="btn btn-secondary" onClick={back} type="button">
            Back
          </button>
          <button
            className="btn btn-primary"
            data-testid="setup-walkthrough-finish"
            onClick={() => {
              update({ finishedAt: new Date().toISOString(), laterAt: "" });
              setOpen(false);
            }}
            type="button"
          >
            Finish
          </button>
        </div>
      </>
    );
  } else if (!item) {
    body = (
      <>
        {header(section.title, `Setup Walkthrough · ${index + 1} of ${total}`)}
        {skipped && (
          <p className="mb-4 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-sm" data-testid="setup-walkthrough-skipped">
            Skipped {skipped}. {SKIP_NOTE}
          </p>
        )}
        <p className="text-lg font-semibold">{section.question}</p>
        <p className="mt-2 text-[15px] text-[var(--text-muted)]">This includes {section.includes.charAt(0).toLowerCase() + section.includes.slice(1)}</p>
        <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
          {section.items.map((i) => (
            <li className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-sm" key={i.id}>
              {i.title}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-[var(--text-muted)]">Not sure yet? Say No. {SKIP_NOTE}</p>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
          <button className="btn btn-secondary" onClick={back} type="button">
            Back
          </button>
          <div className="flex gap-2">
            <button className="btn btn-secondary" data-testid="setup-walkthrough-no" onClick={() => answer("no")} type="button">
              No
            </button>
            <button className="btn btn-primary" data-testid="setup-walkthrough-yes" onClick={() => answer("yes")} type="button">
              Yes
            </button>
          </div>
        </div>
      </>
    );
  } else {
    const isLast = progress.step >= section.items.length - 1;
    const lastSection = index >= total - 1;
    body = (
      <>
        {header(section.title, `Setup Walkthrough · ${index + 1} of ${total}`)}
        {skipped && (
          <p className="mb-4 rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] px-3 py-2 text-sm" data-testid="setup-walkthrough-skipped">
            Skipped {skipped}. {SKIP_NOTE}
          </p>
        )}
        <p className="text-xs font-semibold text-[var(--text-muted)]">
          Step {progress.step + 1} of {section.items.length}
        </p>
        <h3 className="mt-1 text-xl font-semibold">{item.title}</h3>
        <div className="mt-3 space-y-3">
          <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
            <p className="text-sm font-semibold">What It Is</p>
            <p className="mt-1 text-[15px] leading-relaxed">{item.what}</p>
          </div>
          <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3">
            <p className="text-sm font-semibold">Why It Matters</p>
            <p className="mt-1 text-[15px] leading-relaxed">{item.why}</p>
          </div>
          {item.example && (
            <div className="rounded-xl border border-[var(--line-soft)] bg-[var(--bg-soft)] p-3" data-testid="setup-walkthrough-example">
              <p className="text-sm font-semibold">Example</p>
              <p className="mt-1 text-[15px] leading-relaxed">{item.example}</p>
            </div>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" data-testid="setup-walkthrough-open" onClick={() => openItem(item)} type="button">
            Set Up {item.title}
          </button>
          {progress.opened[item.id] && <span className="text-sm text-[var(--text-muted)]">✓ Opened</span>}
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
          <button className="btn btn-secondary" onClick={back} type="button">
            Back
          </button>
          <button className="btn btn-secondary" data-testid="setup-walkthrough-next" onClick={() => goTo(nextPosition(progress))} type="button">
            {isLast ? (lastSection ? "Review" : "Next Section") : "Next"}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="modal-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/55 px-4 py-8" data-testid="setup-walkthrough">
      <ScrollLock />
      {/* Always dark NoteGoat Blue, whatever theme the office uses. */}
      <div className="panel-card w-full max-w-2xl p-5 text-[var(--text-main)]" data-brand="blue" data-tone="dark" role="dialog" aria-modal="true" aria-label="Setup Walkthrough">
        {body}
      </div>
    </div>
  );
}
