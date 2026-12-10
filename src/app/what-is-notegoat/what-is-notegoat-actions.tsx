"use client";

import { useState } from "react";
import { AuthPageButton } from "@/components/auth/auth-page-button";
import { DemoPasscodeDialog } from "@/components/demo-passcode-box";

/**
 * Try the Demo / Sign Up row in the hero and closing section of the What Is
 * NoteGoat? page. Sign In lives only in the top bar.
 * Try the Demo opens the same demo passcode pop-up as the sign-in page.
 */
export function WhatIsNoteGoatActions({ tone }: { tone: "dark" | "light" }) {
  const [showDemoPasscode, setShowDemoPasscode] = useState(false);
  const onDark = tone === "dark";
  return (
    <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-3 min-[420px]:grid-cols-2">
      <AuthPageButton
        onClick={() => setShowDemoPasscode(true)}
        className={onDark ? "!border-white/40 !bg-transparent !text-white hover:!bg-white/10" : ""}
      >
        Try the Demo
      </AuthPageButton>
      <AuthPageButton
        href="/auth/signup"
        className={onDark ? "!border-white !bg-white !text-[var(--bg-sidebar)] hover:!bg-[#e4f0f7]" : "!border-[var(--brand-primary)] !bg-[var(--brand-primary)] !text-white"}
      >
        Sign Up
      </AuthPageButton>
      {showDemoPasscode ? <DemoPasscodeDialog onCancel={() => setShowDemoPasscode(false)} /> : null}
    </div>
  );
}
