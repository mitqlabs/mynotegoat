"use client";

import { useState } from "react";
import { openSetupWalkthrough, useSetupWalkthroughProgress } from "@/hooks/use-setup-walkthrough";
import { isDemoWorkspaceId } from "@/lib/demo-office";
import { isBlankOffice } from "@/lib/office-starter";
import { WALKTHROUGH_SECTIONS, answeredCount, showResumeCard } from "@/lib/setup-walkthrough";
import { getCurrentMembershipSync } from "@/lib/workspace-membership";
import { getActiveWorkspaceIdSync } from "@/lib/workspace-storage";

/** Settings: resume the Setup Walkthrough. Owner of a new office only, until it is finished. */
export function SetupWalkthroughCard() {
  const { progress } = useSetupWalkthroughProgress();
  const [ctx] = useState(() => ({
    isTeamMember: Boolean(getCurrentMembershipSync()?.isMember),
    isDemo: isDemoWorkspaceId(getActiveWorkspaceIdSync()),
    blankOffice: isBlankOffice(),
  }));
  if (!showResumeCard({ ...ctx, progress })) return null;
  const done = answeredCount(progress);
  return (
    <section className="panel-card flex flex-wrap items-center justify-between gap-3 p-4" data-testid="setup-walkthrough-card">
      <div>
        <h3 className="text-lg font-semibold">Setup Walkthrough</h3>
        <p className="text-sm text-[var(--text-muted)]">
          {done} of {WALKTHROUGH_SECTIONS.length} sections done
        </p>
      </div>
      <button className="btn btn-primary" data-testid="setup-walkthrough-resume" onClick={() => openSetupWalkthrough()} type="button">
        {progress.started ? "Resume" : "Start"}
      </button>
    </section>
  );
}
