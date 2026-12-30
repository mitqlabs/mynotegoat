"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Shot = { key: string; label: string; caption: string };

const SHOTS: Shot[] = [
  {
    key: "goat-page",
    label: "G.O.A.T. Page",
    caption: "Your morning briefing: today's counts, schedule, mail and to-dos in one place.",
  },
  {
    key: "patient-case-file",
    label: "Patient Case File",
    caption: "Demographics, case details, X-Ray, MRI and Specialist referrals with dates and findings.",
  },
  {
    key: "soap-notes",
    label: "SOAP Notes",
    caption: "Chart each visit with one-tap macros for Subjective, Objective, Assessment and Plan.",
  },
  {
    key: "case-flow",
    label: "Case Flow",
    caption: "See what each case still needs, with the Specialist / Location for every referral.",
  },
  {
    key: "schedule",
    label: "Schedule",
    caption: "The day's appointments, check-ins and visit types at a glance.",
  },
  {
    key: "goat-assistant",
    label: "G.O.A.T. Assistant",
    caption: "Ask in plain words. G.O.A.T. answers, and shows a confirm card before anything is saved.",
  },
];

const src = (key: string) => `/what-is-notegoat/${key}.png`;
const thumb = (key: string) => `/what-is-notegoat/${key}-thumb.webp`;

function WindowDots() {
  return (
    <span className="flex items-center gap-1.5" aria-hidden="true">
      <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
      <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
      <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
    </span>
  );
}

function ArrowButton({ dir, onClick, light = false }: { dir: "prev" | "next"; onClick: () => void; light?: boolean }) {
  const label = dir === "prev" ? "Previous" : "Next";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} Screenshot`}
      className={
        light
          ? "inline-flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-full border border-white/30 bg-white/10 px-3 text-sm font-semibold text-white transition hover:bg-white/20"
          : "inline-flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-full border border-[var(--line-soft)] bg-white px-4 text-sm font-semibold text-[var(--brand-primary)] shadow-sm transition hover:bg-[var(--bg-soft)]"
      }
    >
      {dir === "prev" ? <span aria-hidden="true">‹</span> : null}
      <span className={light ? "sr-only" : "hidden sm:inline"}>{label}</span>
      {dir === "next" ? <span aria-hidden="true">›</span> : null}
    </button>
  );
}

/** Interactive "See It In Action" screenshot showcase for the What Is NoteGoat? page. */
export function ScreenshotShowcase() {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const count = SHOTS.length;
  const shot = SHOTS[index];

  const go = useCallback((step: number) => setIndex((i) => (i + step + count) % count), [count]);

  // Keep the latest navigation callback in a ref so the key listener is registered once per open.
  const goRef = useRef(go);
  useEffect(() => {
    goRef.current = go;
  }, [go]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "ArrowRight") goRef.current(1);
      if (e.key === "ArrowLeft") goRef.current(-1);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <section aria-labelledby="see-it-title" className="bg-[var(--bg-sidebar)] pb-14 text-white sm:pb-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-wide text-[#8fd0f5]">See It In Action</p>
          <h2 id="see-it-title" className="mt-2 text-3xl font-semibold sm:text-4xl">
            Take a Look Inside NoteGoat
          </h2>
        </div>

        {/* Tabs */}
        <div className="mt-8 flex flex-wrap justify-center gap-2" role="tablist" aria-label="NoteGoat Screens">
          {SHOTS.map((s, i) => {
            const active = i === index;
            return (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="see-it-panel"
                onClick={() => setIndex(i)}
                className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold transition sm:px-4 ${
                  active
                    ? "border-white bg-white text-[var(--bg-sidebar)] shadow-[0_6px_18px_rgba(0,0,0,0.25)]"
                    : "border-white/25 bg-white/5 text-[#d5ebf8] hover:bg-white/15"
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        {/* Browser window */}
        <div id="see-it-panel" role="tabpanel" className="mx-auto mt-6 max-w-5xl">
          <div className="overflow-hidden rounded-[18px] border border-white/15 bg-[#0b2233] shadow-[0_30px_80px_rgba(0,0,0,0.45)] sm:rounded-[22px]">
            <div className="flex items-center gap-3 border-b border-white/10 bg-[#123a56] px-3 py-2.5 sm:px-4">
              <WindowDots />
              <div className="mx-auto flex min-w-0 max-w-xs flex-1 items-center justify-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs text-[#cfe3f1]">
                <span aria-hidden="true">🔒</span>
                <span className="truncate">mynotegoat.com</span>
              </div>
              <span className="w-[46px]" aria-hidden="true" />
            </div>
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={`Zoom In: ${shot.label}`}
              className="group relative block w-full cursor-zoom-in bg-[#08141c]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src(shot.key)}
                alt={`${shot.label} in NoteGoat (Demo Office)`}
                width={2400}
                height={1500}
                className="block h-auto w-full"
                loading={index === 0 ? "eager" : "lazy"}
                decoding="async"
              />
              <span className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/60 px-3 py-1 text-xs font-semibold text-white opacity-90 backdrop-blur-sm transition group-hover:bg-black/75">
                Click To Zoom
              </span>
            </button>
          </div>

          {/* Caption + Prev / Next */}
          <div className="mt-4 flex items-center justify-between gap-3">
            <ArrowButton dir="prev" onClick={() => go(-1)} />
            <p className="flex-1 text-center text-[15px] leading-snug text-[#d5ebf8] sm:text-base" aria-live="polite">
              <span className="font-semibold text-white">{shot.label}</span>
              <span className="hidden sm:inline"> — {shot.caption}</span>
              <span className="block sm:hidden">{shot.caption}</span>
            </p>
            <ArrowButton dir="next" onClick={() => go(1)} />
          </div>

          {/* Thumbnails */}
          <div className="mt-5 grid grid-cols-3 gap-2 sm:grid-cols-6 sm:gap-3">
            {SHOTS.map((s, i) => {
              const active = i === index;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={`Show ${s.label}`}
                  aria-current={active ? "true" : undefined}
                  className={`overflow-hidden rounded-[10px] border-2 transition ${
                    active ? "border-[#8fd0f5] opacity-100" : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={thumb(s.key)} alt="" width={480} height={300} loading="lazy" decoding="async" className="block h-auto w-full" />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Lightbox */}
      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${shot.label} screenshot`}
          className="fixed inset-0 z-[100] flex flex-col bg-black/90 p-2 backdrop-blur-sm sm:p-6"
          onClick={() => setOpen(false)}
        >
          <div className="flex items-center justify-between gap-3 pb-2 text-white sm:pb-3">
            <p className="truncate text-sm font-semibold sm:text-base">{shot.label}</p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="inline-flex h-10 items-center rounded-full border border-white/30 bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/20"
            >
              Close ✕
            </button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src(shot.key)}
              alt={`${shot.label} in NoteGoat (Demo Office)`}
              width={2400}
              height={1500}
              onClick={(e) => e.stopPropagation()}
              className="max-h-full w-auto max-w-full rounded-[10px] object-contain shadow-2xl max-sm:max-w-none max-sm:w-[220%]"
            />
          </div>
          <div className="flex items-center justify-center gap-3 pt-2 sm:pt-3" onClick={(e) => e.stopPropagation()}>
            <ArrowButton dir="prev" onClick={() => go(-1)} light />
            <span className="text-sm text-white/80">
              {index + 1} / {count}
            </span>
            <ArrowButton dir="next" onClick={() => go(1)} light />
          </div>
        </div>
      ) : null}
    </section>
  );
}
