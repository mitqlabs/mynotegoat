"use client";

import { useEffect, useRef, useState } from "react";
import type { FileRecord } from "@/lib/file-manager";
import type { FileMoveTarget } from "@/lib/patient-main-folder";

const iconBtn = "rounded-lg p-1.5 transition-colors disabled:opacity-40";
const blueBtn = `${iconBtn} text-blue-600 hover:bg-blue-50`;
const shareBtn = `${iconBtn} text-purple-600 hover:bg-purple-50`;
const deleteBtn = `${iconBtn} text-red-500 hover:bg-[color-mix(in_srgb,var(--status-alert)_14%,transparent)]`;

type Props = {
  file: FileRecord;
  emailing?: boolean;
  sharing?: boolean;
  canShare?: boolean;
  moveTargets?: FileMoveTarget[];
  currentMoveId?: string;
  onPreview: (file: FileRecord) => void;
  onRename: (file: FileRecord) => void;
  onDownload: (file: FileRecord) => void;
  onEmail: (file: FileRecord) => void;
  onMove?: (file: FileRecord, destId: string) => void;
  onShare: (file: FileRecord) => void;
  onDelete: (file: FileRecord) => void;
};

/**
 * The Patient Files action icons used on the case page and the folder page.
 * Colors and titles stay the same in both places.
 */
export function PatientFileActionButtons({
  file,
  emailing,
  sharing,
  canShare,
  moveTargets,
  currentMoveId,
  onPreview,
  onRename,
  onDownload,
  onEmail,
  onMove,
  onShare,
  onDelete,
}: Props) {
  const destinations = (moveTargets ?? []).filter((item) => item.id !== currentMoveId);
  return (
    <div className="inline-flex items-center gap-1">
      <button className={blueBtn} onClick={() => onPreview(file)} title="Preview" type="button">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" strokeLinecap="round" />
        </svg>
      </button>
      <button className={blueBtn} onClick={() => onRename(file)} title="Rename" type="button">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path d="M17 3a2.83 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5L17 3z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button className={blueBtn} onClick={() => onDownload(file)} title="Download" type="button">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        className={blueBtn}
        disabled={emailing}
        onClick={() => onEmail(file)}
        title="Email (download + open email)"
        type="button"
      >
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <rect height="16" rx="2" width="20" x="2" y="4" />
          <path d="m22 7-8.97 5.7a1.94 1.94 0 01-2.06 0L2 7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {onMove && destinations.length > 0 && (
        <MoveToButton destinations={destinations} file={file} onMove={onMove} />
      )}
      {canShare && (
        <button
          className={shareBtn}
          disabled={sharing}
          onClick={() => onShare(file)}
          title="Share"
          type="button"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" strokeLinecap="round" />
          </svg>
        </button>
      )}
      <button className={deleteBtn} onClick={() => onDelete(file)} title="Delete" type="button">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6h12Z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

function MoveToButton({
  file,
  destinations,
  onMove,
}: {
  file: FileRecord;
  destinations: FileMoveTarget[];
  onMove: (file: FileRecord, destId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <span className="relative" ref={rootRef}>
      <button className={blueBtn} onClick={() => setOpen((value) => !value)} title="Move to" type="button">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" strokeLinejoin="round" />
          <path d="M10 13h6m0 0-2-2m2 2-2 2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <span className="absolute right-0 z-20 mt-1 min-w-[10rem] rounded-xl border border-[var(--line-soft)] bg-[var(--bg-panel)] py-1 shadow-lg">
          {destinations.map((item) => (
            <button
              className="block w-full px-3 py-1.5 text-left text-sm text-[var(--text-main)] hover:bg-[var(--bg-soft)]"
              key={item.id}
              onClick={() => {
                setOpen(false);
                onMove(file, item.id);
              }}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Inline rename field used when a Patient Files name is being edited. */
export function PatientFileRenameEditor({
  prefix,
  value,
  onChange,
  onCommit,
  onCancel,
}: {
  prefix: string | null;
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {prefix ? (
        <span
          className="shrink-0 select-none whitespace-nowrap rounded bg-[var(--bg-soft)] px-1.5 py-0.5 text-sm text-[var(--text-muted)]"
          title="Added automatically — not editable"
        >
          {prefix}
        </span>
      ) : null}
      <input
        autoFocus
        className="min-w-0 w-full flex-1 rounded border border-[var(--brand-primary)] px-1.5 py-0.5 text-sm focus:outline-none"
        onBlur={onCommit}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onCommit();
          if (event.key === "Escape") onCancel();
        }}
        value={value}
      />
    </span>
  );
}
