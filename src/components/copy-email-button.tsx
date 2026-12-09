"use client";

import { useState } from "react";

/**
 * THE one Copy email button (attorney email and patient email). A small square
 * icon button; the caller passes the same class the neighbouring icon buttons use.
 */
export function CopyEmailButton({ value, className, testId = "email-copy" }: { value: string; className: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      aria-label={copied ? "Copied" : "Copy email"}
      className={className}
      data-testid={testId}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          },
          () => undefined,
        );
      }}
      title={copied ? "Copied" : "Copy email"}
      type="button"
    >
      {copied ? (
        <svg aria-hidden className="h-4 w-4 text-[#2f8a4c]" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
          <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg aria-hidden className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
          <rect height="12" rx="2" width="12" x="9" y="9" />
          <path d="M5 15V5a2 2 0 0 1 2-2h8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}
