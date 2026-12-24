"use client";

import { SaveBadge } from "@/components/save-badge";
import { flushSaveQueue } from "@/lib/save-queue";
import { confirmNotesInCloud, subscribeUnsyncedNotes } from "@/lib/encounter-notes";
import { clearBigCache, hydrateBigCache, installBigCacheShim } from "@/lib/big-cache";
import { cleanupPlusModeOnce } from "@/lib/goat-plus-cleanup";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SkeletonCaseFile, SkeletonNote, SkeletonRows, SkeletonSchedule } from "@/components/ui/skeleton";
import dynamic from "next/dynamic";
import { AppShell } from "@/components/app-shell";
import { IdleLogout } from "@/components/idle-logout";
import { ActivityAccessTracker } from "@/components/activity-access-tracker";
import { logSignOut } from "@/lib/activity-log";

import { GoatCheckIn } from "@/components/goat-check-in";
import {
  buildWorkspaceIdForUser,
  clearLocalWorkspaceData,
  CloudBootstrapError,
  ensureWorkspaceForUser,
  prepareCloudStateBeforeMount,
  wipeLocalWorkspaceForSignOut,
} from "@/lib/cloud-state";
import { forceSyncNow, installStorageSyncInterceptor, onSyncStatusChange, pauseSync, resumeSync } from "@/lib/storage-sync-interceptor";
import { installListenerLeakGuard } from "@/lib/listener-leak-guard";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { resolveAuthAccessState } from "@/lib/auth-access";
import type { PlanTier } from "@/lib/plan-access";
import { PlanTierProvider } from "@/lib/plan-context";
import { accessHintDiffers, clearAccessHint, readAccessHint, writeAccessHint } from "@/lib/access-hint";
import {
  primeMembershipCache,
  resolveWorkspaceMembership,
  type WorkspaceMembership,
} from "@/lib/workspace-membership";
import { WorkspaceAccessProvider } from "@/lib/workspace-access-context";
import { PatientsLaunchRedirect } from "@/components/patients-launch-redirect";
import { RouteAccessGuard } from "@/components/route-access-guard";
import { buildLoginPath, currentReturnPath } from "@/lib/idle-logout";
import { DEMO_GENERATION_KEY, isDemoPrincipal, rememberDemoPrincipal, setDemoFoldersActive } from "@/lib/demo-office";
import { adoptDemoGeneration, installDemoOutboundGuard } from "@/lib/demo-client";
import { DemoToast } from "@/components/demo-office-chrome";
import { claimFreshLaunch, isExactPatientsListEntry } from "@/lib/sidebar-launch";

// Lazy-load with ssr:false so the module-level audio listeners in
// global-timer-alerts.tsx never execute during SSR.  The component is
// rendered only inside the `mounted` gate below, so it will never
// issue Supabase calls until auth bootstrap has fully completed.
const GlobalTimerAlerts = dynamic(
  () =>
    import("@/components/global-timer-alerts").then((m) => ({
      default: m.GlobalTimerAlerts,
    })),
  { ssr: false },
);
const DraftRecoveryBanner = dynamic(
  () =>
    import("@/components/draft-recovery-banner").then((m) => ({
      default: m.DraftRecoveryBanner,
    })),
  { ssr: false },
);
const OnboardingModal = dynamic(
  () =>
    import("@/components/onboarding-modal").then((m) => ({
      default: m.OnboardingModal,
    })),
  { ssr: false },
);
const SetupWalkthrough = dynamic(
  () =>
    import("@/components/setup-walkthrough").then((m) => ({
      default: m.SetupWalkthrough,
    })),
  { ssr: false },
);
const GlobalKvRealtime = dynamic(
  () =>
    import("@/components/global-kv-realtime").then((m) => ({
      default: m.GlobalKvRealtime,
    })),
  { ssr: false },
);
const GlobalRecordRealtime = dynamic(
  () =>
    import("@/components/global-record-realtime").then((m) => ({
      default: m.GlobalRecordRealtime,
    })),
  { ssr: false },
);

export default function PortalLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  // Pull the router through a ref so the bootstrap effect can have
  // `[]` deps. Next.js's router object is already stable across
  // renders, but the sanity-check script can't know that — using the
  // ref keeps the lint/guard honest about "effects with listeners
  // must have stable deps."
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);
  const [mounted, setMounted] = useState(false);
  const [planTier, setPlanTier] = useState<PlanTier>("complete");
  const [syncStatus, setSyncStatus] = useState<"synced" | "syncing" | "error">("synced");
  const [unsyncedNotes, setUnsyncedNotes] = useState(0);
  useEffect(() => subscribeUnsyncedNotes(setUnsyncedNotes), []);
  // + mode was removed: free the space its model took in this browser (once, silently, on idle).
  useEffect(() => {
    const t = window.setTimeout(() => void cleanupPlusModeOnce().catch(() => undefined), 5000);
    return () => window.clearTimeout(t);
  }, []);
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [errorPillDismissed, setErrorPillDismissed] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  /** Set by the listener-leak guard when any event on window/document
   *  crosses its leak threshold. When set, we render a top-of-screen red
   *  banner telling the user to hard-refresh — a listener leak means the
   *  browser is about to start struggling and any in-flight draft work
   *  is at risk. */
  const [leakAlarm, setLeakAlarm] = useState<
    { target: string; type: string; count: number } | null
  >(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapErrorDetail, setBootstrapErrorDetail] = useState<string | null>(null);
  const [bootProgressText, setBootProgressText] = useState<string | null>(null);
  // Set when someone chooses "Open Anyway". Staff were clicking through it
  // and carrying on for hours without telling anyone, so it stays on screen
  // for the life of the tab — it can't be dismissed.
  const [offlineMode, setOfflineMode] = useState(false);
  const [membership, setMembership] = useState<WorkspaceMembership | null>(null);
  const [syncBlocked, setSyncBlocked] = useState<{ localSize: number; remoteSize: number } | null>(null);
  // A new tab that opened exactly on Patient List stays on the check-in
  // screen until prefs say whether that is really the first sidebar page.
  const [holdPatientsLaunch, setHoldPatientsLaunch] = useState(false);
  const releasePatientsLaunch = useCallback(() => setHoldPatientsLaunch(false), []);

  useEffect(() => {
    let active = true;
    let unsubscribeSync: (() => void) | null = null;

    async function bootstrap() {
      // Speed: the session is read locally (no network). With it we start the
      // access check AND the team-membership lookup at the same time. If this
      // browser has a fresh access hint for the same user we open on that
      // straight away and finish both checks in the background — any
      // definitive difference (signed out, suspended, plan or team change)
      // clears the hint and reloads/redirects. Cloud data is still pulled
      // before mount below; the hint only skips the two round trips.
      const bootT0 = performance.now();
      const supabaseForSession = getSupabaseBrowserClient();
      const sessionUser = supabaseForSession
        ? await supabaseForSession.auth
            .getSession()
            .then(({ data }) => data.session?.user ?? null)
            .catch(() => null)
        : null;
      const sessionUserId = sessionUser?.id ?? null;
      rememberDemoPrincipal(sessionUser);
      setDemoFoldersActive(isDemoPrincipal(sessionUser));
      if (!active) return;
      const accessFresh = resolveAuthAccessState();
      const membershipFresh: Promise<WorkspaceMembership | null> = sessionUserId
        ? resolveWorkspaceMembership(sessionUserId).catch(() => null)
        : Promise.resolve(null);
      const hint = sessionUserId ? readAccessHint(sessionUserId) : null;

      let access: Awaited<ReturnType<typeof resolveAuthAccessState>>;
      let resolvedMembership: WorkspaceMembership;
      if (hint) {
        access = hint.access;
        resolvedMembership = hint.membership;
        primeMembershipCache(hint.membership);
        void Promise.all([accessFresh, membershipFresh]).then(([fresh, freshMembership]) => {
          if (!active) return;
          // Network trouble ("error") proves nothing — keep going on the hint.
          if (fresh.state === "error" || fresh.state === "supabase-missing" || !freshMembership) {
            primeMembershipCache(hint.membership);
            return;
          }
          if (!accessHintDiffers(hint, fresh, freshMembership)) {
            writeAccessHint(hint.userId, fresh, freshMembership);
            return;
          }
          clearAccessHint();
          if (fresh.state === "access-granted" && !fresh.isAdmin) {
            // Plan or team changed: reboot once on the fresh answer.
            try {
              pauseSync();
            } catch {
              // ignore
            }
            window.location.reload();
            return;
          }
          try {
            pauseSync();
          } catch {
            // ignore
          }
          const target =
            fresh.state === "signed-out"
              ? buildLoginPath({ next: currentReturnPath() })
              : fresh.state === "email-unverified"
                ? "/auth/login?verify=1"
                : fresh.state === "pending-approval"
                  ? "/auth/pending"
                  : fresh.isAdmin && !isDemoPrincipal(sessionUser)
                    ? "/admin"
                    : "/auth/login";
          window.location.replace(target);
        });
      } else {
        access = await accessFresh;
        if (!active) return;
        // HOTFIX: without a hint we MUST run the full access gate and a real
        // team lookup. The previous stub (ownerId "") sent team members into
        // their own empty workspace and skipped the signed-out/admin checks.
        if (access.state === "signed-out") {
          routerRef.current.replace(buildLoginPath({ next: currentReturnPath() }));
          return;
        }
        if (access.state === "email-unverified") {
          routerRef.current.replace("/auth/login?verify=1");
          return;
        }
        if (access.state === "pending-approval") {
          routerRef.current.replace("/auth/pending");
          return;
        }
        if (access.state !== "access-granted" || !access.userId) {
          routerRef.current.replace("/auth/login");
          return;
        }
        if (access.isAdmin && !isDemoPrincipal(sessionUser)) {
          routerRef.current.replace("/admin");
          return;
        }
        const early = await membershipFresh;
        const fresh = early && early.userId === access.userId ? early : await resolveWorkspaceMembership(access.userId);
        if (!active) return;
        if (!fresh || fresh.userId !== access.userId || !fresh.ownerId) {
          setBootstrapError("Couldn't confirm which office you belong to. Check your connection and tap Retry.");
          return;
        }
        resolvedMembership = fresh;
        writeAccessHint(access.userId, access, fresh);
      }
      if (!active) {
        return;
      }
      if (access.planTier) {
        setPlanTier(access.planTier);
      }
      // A member the owner has deactivated may no longer use the app. Sign
      // them out and bounce to a notice — never mount their owner's data.
      if (resolvedMembership.isMember && resolvedMembership.disabled) {
        const supabase = getSupabaseBrowserClient();
        if (supabase) {
          await logSignOut();
          await supabase.auth.signOut({ scope: "local" });
        }
        routerRef.current.replace("/auth/login?disabled=1");
        return;
      }

      if (isDemoPrincipal(sessionUser) && sessionUser) {
        resolvedMembership = {
          userId: sessionUser.id,
          isMember: false,
          ownerId: sessionUser.id,
          permissions: {},
          label: "",
          officeAdmin: false,
          disabled: false,
        };
        installDemoOutboundGuard();
      }

      setMembership(resolvedMembership);

      const workspaceId = buildWorkspaceIdForUser(
        isDemoPrincipal(sessionUser) && sessionUser ? sessionUser.id : resolvedMembership.ownerId,
        sessionUser,
      );

      // CRITICAL: Before doing ANYTHING else, make sure localStorage belongs
      // to THIS user. If the previous workspace pointer doesn't match (or is
      // empty while data is still sitting around from a prior session), wipe
      // every casemate.* key. This prevents one account's data from being
      // shown to — or, worse, synced up to the cloud under — another account.
      ensureWorkspaceForUser(workspaceId);
      if (isDemoPrincipal(sessionUser)) await adoptDemoGeneration(workspaceId);

      // Notes and appointments are cached in IndexedDB (localStorage is too small
      // for big offices). Load them, migrating the old localStorage copy once,
      // BEFORE anything reads them. Never throws; falls back to localStorage.
      installBigCacheShim();
      await hydrateBigCache(workspaceId);
      if (!active) return;

      // Install the listener-leak guard FIRST, before any other code
      // can register window/document listeners. The guard intercepts
      // addEventListener/removeEventListener and fires a visible alarm
      // the moment any event type crosses its leak threshold. See
      // src/lib/listener-leak-guard.ts for the incident this prevents.
      installListenerLeakGuard();

      // Install interceptor paused so bootstrap writes don't trigger syncs
      pauseSync();
      installStorageSyncInterceptor();
      unsubscribeSync = onSyncStatusChange((status, detail) => {
        if (!active) return;
        setSyncStatus(status);
        if (status === "error") {
          // Preserve the actual failure reason so the UI can show the user
          // something more useful than a generic "retrying" message. The
          // previous version gave no diagnostic clue at all — this made
          // legitimate bugs (RLS rejects, schema mismatches) indistinguishable
          // from transient network blips.
          setSyncErrorMessage(detail?.errorMessage ?? "Unknown error");
          // Reset the dismiss flag on EVERY new error so a fresh failure
          // re-shows the pill even if the user dismissed the previous one.
          setErrorPillDismissed(false);
        } else if (status === "synced") {
          // A clean push clears a sticky failure. Saving and Saved themselves
          // show on the circular G.O.A.T. button, not on a second pill.
          setSyncErrorMessage(null);
        }
      });

      // Pull cloud data BEFORE mounting. We must not let hooks read stale
      // localStorage and trigger writes that would overwrite cloud data.
      // CRITICAL: if this fails, we DO NOT mount the app. The user sees a
      // hard error screen instead. Mounting on stale/empty localStorage is
      // exactly how the 2026-04-08 data loss happened.
      try {
        // No-progress watchdog: keep waiting while data keeps arriving.
        // The line under the goat stays the same quiet sentence — no note
        // counts — and the locked error screen with Retry appears only
        // after 45s with NO progress at all.
        const bp = await import("@/lib/boot-progress");
        const offProgress = bp.onBootProgress((p) => {
          if (!active) return;
          setBootProgressText(
            p.phase === "waiting-other-tab"
              ? "Another tab is opening this office…"
              : "Opening your office…",
          );
        });
        try {
          await bp.withStallWatchdog(
            prepareCloudStateBeforeMount(),
            45_000,
            () => new CloudBootstrapError("Loading your data from the cloud stopped making progress. Check your connection and tap Retry."),
          );
        } finally {
          offProgress();
        }
        // Bring back this user's prefs (sorts, columns, the sidebar order…)
        // from the cloud. A prefs failure must not lock the office the way a
        // failed record pull does. The URL this tab actually opened on is
        // window.location — usePathname() can be empty on the prerendered
        // root, and that used to skip this wait and open Patient List.
        // Opening at "/" waits for the order so the check-in screen stays
        // up until we know which page is first. A fresh tab that opened
        // exactly on /patients does the same (bookmark, Dock, restored
        // tab). Every other route keeps going. The home page and the
        // patients launch redirector both join this same sync, so a 10s
        // timeout cannot decide from an empty snapshot while the first
        // read is still writing the sidebar order.
        const entryPath = window.location.pathname || pathname;
        const entrySearch = window.location.search || "";
        const freshLaunch = claimFreshLaunch(window.sessionStorage);
        const patientsLaunch = freshLaunch && isExactPatientsListEntry(entryPath, entrySearch);
        const prefs = import("@/lib/user-prefs-cloud")
          .then((m) => m.syncUserPrefs())
          .catch((err: unknown) => console.warn("[user-prefs] restore failed:", err));
        // Role permissions are not in the main cloud pull. On the home
        // route, read them before choosing a page so a hidden section is
        // not opened and then bounced.
        const roles =
          entryPath === "/"
            ? import("@/lib/role-settings-store")
                .then((m) => m.fetchAccessFromCloud())
                .catch((err: unknown) => console.warn("[roles] restore failed:", err))
            : Promise.resolve(null);
        if (entryPath === "/" || patientsLaunch) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            Promise.all([prefs, roles]).finally(() => {
              if (timer) clearTimeout(timer);
            }),
            new Promise((resolve) => {
              timer = setTimeout(resolve, 10_000);
            }),
          ]);
        }
        if (patientsLaunch && active) setHoldPatientsLaunch(true);
      } catch (error) {
        if (!active) return;
        const message =
          error instanceof CloudBootstrapError
            ? error.message
            : "Could not load your data from the cloud. Refusing to open the app to protect your records.";
        // A Supabase/PostgREST failure arrives as a plain object, not an
        // Error, so the old `cause instanceof Error` check printed nothing
        // and the screen showed only the generic wrapper — useless for
        // working out what actually broke on someone else's machine.
        const describeCause = (cause: unknown): string => {
          if (!cause) return "";
          if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
          if (typeof cause === "object") {
            const c = cause as Record<string, unknown>;
            const parts = ["message", "code", "details", "hint", "status"]
              .map((key) => (c[key] ? `${key}=${String(c[key])}` : ""))
              .filter(Boolean);
            return parts.length ? parts.join(" · ") : JSON.stringify(cause).slice(0, 400);
          }
          return String(cause);
        };
        const causeText = error instanceof Error ? describeCause(error.cause) : "";
        const detail =
          error instanceof Error
            ? `${error.name}: ${error.message}${causeText ? ` — caused by: ${causeText}` : ""}`
            : String(error);
        console.error("[Layout] Bootstrap error detail:", error);
        setBootstrapError(message);
        setBootstrapErrorDetail(detail);
        // Leave sync paused so nothing in this tab can push.
        return;
      }

      resumeSync();
      console.info(`[boot] ready in ${Math.round(performance.now() - bootT0)}ms`);

      if (active) {
        setMounted(true);
      }
    }

    void bootstrap();

    // Listen for destructive-write blocks from the cloud sync layer.
    const onBlocked = (e: Event) => {
      const detail = (e as CustomEvent).detail as { localSize: number; remoteSize: number } | undefined;
      if (detail && active) {
        setSyncBlocked({ localSize: detail.localSize, remoteSize: detail.remoteSize });
      }
    };
    window.addEventListener("casemate:cloud-sync-blocked", onBlocked);

    // Listen for listener-leak alarms and surface a top-of-screen red
    // banner so the user knows to hard-refresh BEFORE the browser tab
    // starts to struggle. We only set state on the first alarm per page
    // life (the guard itself dedupes too, belt-and-suspenders).
    const onLeak = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { target: string; type: string; count: number }
        | undefined;
      if (detail && active) {
        setLeakAlarm(detail);
      }
    };
    window.addEventListener("casemate:listener-leak-detected", onLeak);

    // Stale-chunk auto-reload. After a deploy, the running tab's bundle
    // tries to lazy-load JS chunks whose hashed filenames no longer exist
    // on the server — Next.js raises "Failed to load chunk …". The fix
    // is always a hard refresh; we can do that for the user automatically.
    // Guard against infinite reload loops by debouncing through
    // sessionStorage: only one auto-reload per 30s window.
    const onWindowError = (event: ErrorEvent) => {
      const message = event.message ?? "";
      const isChunkLoad =
        message.includes("Failed to load chunk") ||
        message.includes("ChunkLoadError") ||
        message.includes("Loading chunk");
      if (!isChunkLoad) return;
      try {
        const lastReload = Number(sessionStorage.getItem("ng:chunk-reload-at") ?? "0");
        if (Date.now() - lastReload < 30_000) return;
        sessionStorage.setItem("ng:chunk-reload-at", String(Date.now()));
      } catch {
        // sessionStorage may be unavailable; just reload.
      }
      // Use replace so back button doesn't loop the user back to the
      // broken page. Pure JS-cache reload is enough — server already has
      // the new chunks.
      window.location.reload();
    };
    window.addEventListener("error", onWindowError);

    // Mid-session user switch guard. If the Supabase session changes underneath
    // us — sign-in as a different user, sign-out, token refresh that yields a
    // different user_id — the data already in memory belongs to the OLD user.
    // The only safe move is: pause sync, wipe every casemate.* + cache.v1.* key,
    // and hard-reload so the bootstrap reruns under the new identity. Without
    // this, an in-memory hook could push the previous user's patient list up
    // to the new user's cloud row.
    let lastSeenUserId: string | null = null;
    const supabase = getSupabaseBrowserClient();
    let authSubscription: { unsubscribe: () => void } | null = null;
    if (supabase) {
      void supabase.auth.getSession().then(({ data }) => {
        lastSeenUserId = data.session?.user?.id ?? null;
      });
      const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
        const nextUserId = session?.user?.id ?? null;
        if (lastSeenUserId === null) {
          lastSeenUserId = nextUserId;
          return;
        }
        if (nextUserId !== lastSeenUserId) {
          // Identity changed under our feet. Stop syncing IMMEDIATELY so the
          // current tab cannot push the previous user's data anywhere, then
          // wipe and reload so bootstrap reruns clean.
          try {
            pauseSync();
          } catch {
            // ignore
          }
          try {
            wipeLocalWorkspaceForSignOut();
          } catch {
            // ignore
          }
          window.location.replace(nextUserId ? "/auth/login" : buildLoginPath({ next: currentReturnPath() }));
        }
      });
      authSubscription = sub.subscription;
    }

    return () => {
      active = false;
      unsubscribeSync?.();
      window.removeEventListener("casemate:cloud-sync-blocked", onBlocked);
      window.removeEventListener("casemate:listener-leak-detected", onLeak);
      window.removeEventListener("error", onWindowError);
      if (authSubscription) {
        authSubscription.unsubscribe();
      }
    };
    // Deps are intentionally `[]` — router is accessed through
    // routerRef.current so re-runs on router-object identity changes
    // (which shouldn't happen in Next.js anyway) don't stack listeners.
    // The bootstrap reads window.location (not this render's pathname) to
    // decide whether to wait for the sidebar order before leaving check-in.
  }, []);

  // The launch hold is only for the page this tab opened on. Once we leave
  // /patients (or the redirector decides Patient List is correct), a later
  // click on Patient List in this tab stays there.
  useEffect(() => {
    if (holdPatientsLaunch && pathname && pathname !== "/patients") setHoldPatientsLaunch(false);
  }, [holdPatientsLaunch, pathname]);

  // (Auto-retry-on-focus was removed. The feature caused an event-listener
  //  leak — every syncStatus change re-ran the effect and stacked more
  //  listeners on window/document. That blew up Chrome's memory + pegged
  //  the CPU fan under normal editing. Retries now happen only inside
  //  withLockStealRetry at the op level, or via the user-initiated Retry
  //  button on the error pill. No listener-based side channels.)
  void syncStatus;

  if (bootstrapError) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 py-6 lg:px-8">
        <div className="max-w-xl w-full rounded-2xl border border-red-500/40 bg-red-950/40 p-6 text-sm text-red-100 shadow-xl">
          <div className="text-base font-semibold text-red-50 mb-2">
            Cloud sync failed — app is locked for your protection
          </div>
          <p className="mb-3 leading-relaxed">{bootstrapError}</p>
          {bootstrapErrorDetail && (
            <p className="mb-3 rounded-lg bg-red-900/50 px-3 py-2 font-mono text-xs text-red-300 break-all">
              {bootstrapErrorDetail}
            </p>
          )}
          <p className="mb-4 leading-relaxed text-red-200/90">
            Your cloud data is safe. The app refuses to open until it can confirm it
            has the latest version, so a stale local copy can never overwrite the
            cloud.
          </p>
          <div className="flex flex-wrap gap-2">
            {bootstrapErrorDetail && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(`${bootstrapError ?? ""}\n${bootstrapErrorDetail}`)
                    .catch((copyErr) => {
                      // Clipboard can be blocked; the text is on screen
                      // either way, so just say so in the console.
                      console.warn("[Layout] Could not copy error details:", copyErr);
                    });
                }}
                className="rounded-lg border border-red-400/60 px-4 py-2 font-semibold text-red-100 hover:bg-red-900/40"
              >
                Copy error details
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn btn-danger"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => {
                console.warn("[Layout] Opening in offline mode after a bootstrap failure.");
                setBootstrapError(null);
                setBootstrapErrorDetail(null);
                setOfflineMode(true);
                setMounted(true);
              }}
              className="rounded-lg border border-amber-400/60 bg-amber-900/30 px-4 py-2 font-semibold text-amber-100 hover:bg-amber-900/50"
            >
              Open Anyway (Offline Mode)
            </button>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  const supabase = getSupabaseBrowserClient();
                  if (supabase) {
                    await logSignOut();
                    await supabase.auth.signOut({ scope: "local" });
                  }
                  window.location.href = "/auth/login";
                })();
              }}
              className="rounded-lg border border-red-400/60 px-4 py-2 font-semibold text-red-100 hover:bg-red-900/40"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!mounted) {
    return <PortalBootScreen pathname={pathname} bootProgressText={bootProgressText} />;
  }

  // Fresh tab opened on Patient List. Stay on the check-in screen until the
  // saved order says to leave. The patient list itself is not mounted, so it
  // never flashes, and a later in-tab visit does not take this branch.
  if (holdPatientsLaunch && pathname === "/patients") {
    return (
      <PlanTierProvider planTier={planTier}>
        <WorkspaceAccessProvider membership={membership}>
          <PortalBootScreen pathname={pathname} bootProgressText={bootProgressText} />
          <PatientsLaunchRedirect onStay={releasePatientsLaunch} />
        </WorkspaceAccessProvider>
      </PlanTierProvider>
    );
  }

  return (
    <PlanTierProvider planTier={planTier}>
      <WorkspaceAccessProvider membership={membership}>
      <ActivityAccessTracker />
      {pathname === "/" ? (
        <>
          {/* Stay on the check-in screen until the home page replaces "/"
              with the first sidebar page. The shell never paints the wrong one. */}
          <PortalBootScreen pathname={pathname} bootProgressText={bootProgressText} />
          {children}
        </>
      ) : (
      <>
      <RouteAccessGuard />
      <AppShell planTier={planTier}>
        {/* Problem-only save badge. Saving and Saved already show on the
            circular G.O.A.T. button. This stays up for a queued or offline
            sync, and for a real failure (error text + Retry) until a later
            successful sync clears it. */}
        <SaveBadge
          errorDismissed={errorPillDismissed}
          errorMessage={syncErrorMessage}
          onDismissError={() => setErrorPillDismissed(true)}
          onRetry={async () => {
            setRetryingSync(true);
            try {
              await Promise.allSettled([forceSyncNow(), flushSaveQueue(), confirmNotesInCloud()]);
            } finally {
              setRetryingSync(false);
            }
          }}
          retrying={retryingSync}
          status={syncStatus}
          unsyncedNotes={unsyncedNotes}
        />
        {syncBlocked && (
          <div className="fixed inset-x-0 top-0 z-[60] bg-red-600 px-4 py-3 text-center text-sm font-semibold text-white shadow-lg">
            ⚠ Cloud sync blocked — this browser has less data than the cloud (
            {syncBlocked.localSize} vs {syncBlocked.remoteSize} bytes). Changes are
            NOT being saved. Reload to pull the latest data from the cloud.{" "}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="ml-2 underline"
            >
              Reload now
            </button>
          </div>
        )}
        {offlineMode && (
          <div className="fixed inset-x-0 top-0 z-[60] bg-amber-600 px-4 py-2 text-center text-sm font-semibold text-white shadow-lg">
            ⚠ Offline Mode — this tab opened without confirming it had the latest data.
            Notes, appointments and patient changes still save to the cloud, but{" "}
            <strong>reload as soon as you can</strong> and tell whoever runs the office.{" "}
            <button
              className="ml-1 rounded bg-white/20 px-2 py-0.5 font-semibold hover:bg-white/30"
              onClick={() => window.location.reload()}
              type="button"
            >
              Reload now
            </button>
          </div>
        )}
        {leakAlarm && (
          <div className="fixed inset-x-0 top-0 z-[60] bg-red-700 px-4 py-3 text-center text-sm font-semibold text-white shadow-lg">
            ⚠ Listener leak detected (&quot;{leakAlarm.type}&quot; on {leakAlarm.target}
            , {leakAlarm.count} handlers). This browser tab is about to start
            struggling — <strong>save your work and hard-refresh NOW</strong> (Ctrl+Shift+R
            / Cmd+Shift+R) before it freezes.{" "}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="ml-2 underline"
            >
              Reload now
            </button>
          </div>
        )}
        <DemoToast />
        <GlobalTimerAlerts />
        <DraftRecoveryBanner />
        {/* Onboarding is the OWNER's one-time office setup. A team member
            logs into an already-configured office — never show it to them. */}
        {!membership?.isMember && <OnboardingModal />}
        <SetupWalkthrough autoOpen={!membership?.isMember} />
        {/* Realtime listeners — propagate cross-device changes from
            Supabase to local React hooks within seconds. KV one
            covers every workspace_kv-backed entity (cash payments,
            settings, macros, templates, overrides, etc). Record one
            covers patients (encounters and appointments have their
            own per-hook realtime listeners). */}
        <GlobalKvRealtime />
        <GlobalRecordRealtime />
        {/* Idle auto sign-out (office timeout, default 15 minutes). */}
        <IdleLogout />
        {children}
      </AppShell>
      </>
      )}
      </WorkspaceAccessProvider>
    </PlanTierProvider>
  );
}

/** Same check-in screen the portal already shows while cloud data loads. */
function PortalBootScreen({
  pathname,
  bootProgressText,
}: {
  pathname: string;
  bootProgressText: string | null;
}) {
  return (
    <div className="relative min-h-screen px-4 py-6 lg:px-8">
      <div className="pointer-events-none opacity-40" aria-hidden="true">
        <PortalLoadingSkeleton pathname={pathname} />
      </div>
      <div className="absolute inset-x-0 top-[18vh] flex justify-center">
        <div className="rounded-3xl border border-[var(--line-soft,#e2e8f0)] bg-[var(--bg-panel,#fff)] px-10 shadow-xl backdrop-blur-sm">
          <GoatCheckIn />
          {bootProgressText ? (
            <p className="pb-4 text-center text-sm text-[var(--text-muted,#64748b)]" aria-live="polite">
              {bootProgressText}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Outline of the page that's about to appear while cloud data loads. */
function PortalLoadingSkeleton({ pathname }: { pathname: string }) {
  if (pathname.startsWith("/appointments") || pathname.startsWith("/schedule")) {
    return <SkeletonSchedule />;
  }
  if (/^\/patients\/[^/]+/.test(pathname)) return <SkeletonCaseFile />;
  if (pathname.startsWith("/patients")) return <SkeletonRows label="Loading patients…" rows={8} />;
  if (pathname.startsWith("/encounters") || pathname.startsWith("/notes")) {
    return <SkeletonNote label="Opening your office…" />;
  }
  return <SkeletonRows label="Loading your office…" rows={5} />;
}
