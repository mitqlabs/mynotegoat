"use client";

import { useState } from "react";
import { AuthPageButton } from "@/components/auth/auth-page-button";
import { DemoPasscodeDialog } from "@/components/demo-passcode-box";

/**
 * Try the Demo / Sign Up / Sign In row on the What Is NoteGoat? page.
 * Try the Demo opens the same demo passcode pop-up as the sign-in page.
 */
export function WhatIsNoteGoatActions({ tone }: { tone: "dark" | "light" }) {
  const [showDemoPasscode, setShowDemoPasscode] = useState(false);
  const onDark = tone === "dark";
  return (
    <div className="grid w-full max-w-xl grid-cols-1 gap-3 min-[420px]:grid-cols-3">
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
      <AuthPageButton
        href="/auth/login"
        className={onDark ? "!border-white/40 !bg-transparent !text-white hover:!bg-white/10" : ""}
      >
        Sign In
      </AuthPageButton>
      {showDemoPasscode ? <DemoPasscodeDialog onCancel={() => setShowDemoPasscode(false)} /> : null}
    </div>
  );
}
