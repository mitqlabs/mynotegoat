"use client";

/**
 * The one passcode box for the demo office. Used on the sign-in page (as a
 * pop-up) and on /demo (on the page). The passcode is checked on the server
 * by /api/demo/login; it is never in the browser code.
 */
import { FormEvent, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { startDemoSession } from "@/lib/demo-client";

type DemoPasscodeBoxProps = {
  /** Shown as a Cancel button when given (pop-up use). */
  onCancel?: () => void;
};

export function DemoPasscodeBox({ onCancel }: DemoPasscodeBoxProps) {
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    const result = await startDemoSession(passcode);
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    router.replace("/");
  };

  return (
    <form
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onCancel) {
          event.stopPropagation();
          onCancel();
        }
      }}
      aria-labelledby="demo-passcode-title"
      className="w-full max-w-sm rounded-[22px] border border-white/15 bg-[var(--bg-sidebar)] p-6 text-left shadow-[0_20px_50px_rgba(8,24,38,0.45)]"
    >
      <h2 id="demo-passcode-title" className="text-xl font-semibold text-white">
        Demo Passcode
      </h2>
      <label className="mt-4 block space-y-2">
        <span className="text-sm font-semibold text-white">Passcode</span>
        <input
          autoFocus
          value={passcode}
          onChange={(event) => setPasscode(event.target.value)}
          type="password"
          autoComplete="off"
          required
          className="w-full rounded-[14px] px-4 py-3 text-[17px] caret-white outline-none"
          // Inline so the site-wide light input style in globals.css cannot turn it white.
          style={{ background: "#0a2236", color: "#ffffff", border: "1px solid rgba(255,255,255,0.3)" }}
        />
      </label>
      {error ? (
        <p className="mt-3 text-sm font-semibold text-red-300" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="btn"
            style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.35)", color: "#ffffff" }}
          >
            Cancel
          </button>
        ) : null}
        <Button type="submit" disabled={busy || !passcode.trim()} variant="primary">
          {busy ? "Opening..." : "Open Demo"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Pop-up wrapper for the sign-in page. Rendered into <body> so the sign-in
 * card's backdrop blur does not trap and clip the overlay.
 */
export function DemoPasscodeDialog({ onCancel }: { onCancel: () => void }) {
  // The pop-up only opens after a click, so this never runs on the server.
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="modal-overlay fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[rgba(8,24,38,0.6)] px-4 py-8"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      role="dialog"
      aria-modal="true"
    >
      <DemoPasscodeBox onCancel={onCancel} />
    </div>,
    document.body,
  );
}
