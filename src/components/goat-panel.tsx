"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { askGoat, type GoatAnswerGroup, type GoatBlock, type GoatContext, type GoatResult, type GoatSection } from "@/lib/goat";
import { GOAT_LINES_PER_FILE, pendingFilesNote, type GoatFileMatch, type GoatFilesResult } from "@/lib/goat-docs";
import { makeMatcher } from "@/lib/goat-terms";
import type { GoatFilesController } from "@/hooks/use-goat-files";
import { GoatAvatar } from "@/components/goat-avatar";
import { CopyButton } from "@/components/copy-button";
import { GoatStatusLine, type GoatStatus } from "@/components/goat-smart";
import { useGoatAnswerPrefs } from "@/hooks/use-goat-answer-prefs";
import { recFormatFromPrefs } from "@/lib/goat-answer-prefs";
import { isGoatActionPhrase } from "@/lib/goat-intents";
import { askGlobalGoat } from "@/components/global-goat-button";

const SECTION_LABEL: Record<GoatSection, string> = {
  info: "Patient info",
  notes: "Notes",
  xray: "X-Ray",
  mri: "MRI / CT",
  specialist: "Specialist",
  appointments: "Appointments",
  treatmentPlan: "Treatment Plan",
  diagnosis: "Diagnosis",
  details: "Additional Details",
};

/** Mark the searched words (and their synonyms) inside a snippet — whole words only. */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const matcher = useMemo(() => makeMatcher(terms), [terms]);
  if (!terms.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of matcher.ranges(text)) {
    if (start > at) parts.push(<Fragment key={`t${at}`}>{text.slice(at, start)}</Fragment>);
    parts.push(
      <mark key={`m${start}`} className="tone-warn-badge rounded px-0.5 text-inherit">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

const DOC_BADGE: Record<GoatFileMatch["docType"], { label: string; className: string }> = {
  report: { label: "Report", className: "tone-ok" },
  referral: { label: "Referral", className: "tone-warn" },
  other: { label: "Document", className: "tone-neutral" },
};

/** One region's findings: a subheading, then each item on its own line, in full. */
function FindingsBlock({ block, highlight }: { block: GoatBlock; highlight: string[] }) {
  const [all, setAll] = useState(false);
  const focused = block.focus && block.focus.length < block.items.length && !all;
  const shown = focused ? block.items.filter((_, i) => block.focus!.includes(i)) : block.items;
  return (
    <div className="mt-1.5">
      {block.heading &&
        (block.plain ? (
          <div className="text-sm font-semibold text-[#2f7f93]">{block.heading}</div>
        ) : (
          <div className="text-xs font-semibold uppercase tracking-wide text-[#2f7f93]">{block.heading}</div>
        ))}
      <ul className="mt-0.5 space-y-1 text-sm leading-snug">
        {shown.map((item, i) => (
          <li key={i} className="whitespace-pre-line">
            <Highlight text={item} terms={highlight} />
          </li>
        ))}
      </ul>
      {block.focus && block.focus.length < block.items.length && (
        <button
          className="mt-0.5 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          onClick={() => setAll((v) => !v)}
          type="button"
        >
          {all ? "Show less" : block.more ? `Show all ${block.items.length} ${block.more}` : `Show all ${block.items.length}${block.heading ? ` ${block.heading}` : ""} findings`}
        </button>
      )}
    </div>
  );
}

/** An answer's records (e.g. each MRI) with their findings by region. */
function AnswerGroups({ groups, highlight }: { groups: GoatAnswerGroup[]; highlight: string[] }) {
  return (
    <div className="space-y-2.5">
      {groups.map((g, i) => (
        <div key={i} className={i ? "border-t border-[var(--line-soft)] pt-2" : ""}>
          <p className="text-sm">{g.lead}</p>
          {g.note && <p className="text-xs text-[var(--text-muted)]">{g.note}</p>}
          {g.blocks.map((b, j) => (
            <FindingsBlock key={j} block={b} highlight={highlight} />
          ))}
          {g.original && (
            <details className="mt-1 text-xs">
              <summary className="cursor-pointer font-semibold text-[var(--text-muted)]">Show original</summary>
              <p className="mt-1 whitespace-pre-wrap text-[var(--text-muted)]">{g.original}</p>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

/** One file's quoted lines (first few, "Show all" for the rest — or all of them when expanded). */
function FileMatchBlock({
  match,
  highlight,
  onOpen,
  expanded = false,
}: {
  match: GoatFileMatch;
  highlight: string[];
  onOpen?: (fileId: string, page?: number) => void;
  expanded?: boolean;
}) {
  const [all, setAll] = useState(expanded);
  const shown = all ? match.lines : match.lines.slice(0, GOAT_LINES_PER_FILE);
  const badge = DOC_BADGE[match.docType];
  return (
    <li className="rounded-lg border border-[var(--line-soft)] p-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold" title={match.name}>
            {match.name}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <span className={`rounded px-1.5 py-px font-semibold ${badge.className}`}>{badge.label}</span>
            {match.date && (
              <span>
                {match.dateLabel === "dated" ? "Dated" : "Uploaded"} {match.date}
              </span>
            )}
            {match.who.length > 0 && <span>· {match.who.join(", ")}</span>}
          </div>
        </div>
        {onOpen && (
          <button
            className="shrink-0 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
            onClick={() => onOpen(match.fileId, match.lines[0]?.page)}
            title="Opens the file in a new tab"
            type="button"
          >
            Open file ↗
          </button>
        )}
      </div>
      <ul className="mt-1.5 space-y-1 text-sm">
        {shown.map((line, i) => (
          <li key={i} className={`flex gap-2 ${line.inSection && !line.heading ? "pl-3" : ""}`}>
            <span className="w-8 shrink-0 pt-px text-[11px] text-[var(--text-muted)]">p.{line.page}</span>
            {line.heading ? (
              <span className="min-w-0 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                <Highlight text={line.text} terms={highlight} />
              </span>
            ) : (
              <span className="min-w-0">
                &ldquo;<Highlight text={line.text} terms={highlight} />&rdquo;
              </span>
            )}
          </li>
        ))}
      </ul>
      {match.lines.length > GOAT_LINES_PER_FILE && (
        <button
          className="mt-1 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
          onClick={() => setAll((v) => !v)}
          type="button"
        >
          {all ? "Show fewer" : `Show all ${match.lines.length} lines`}
        </button>
      )}
    </li>
  );
}

function FilesCard({ files, onOpen }: { files: GoatFilesResult; onOpen?: (fileId: string, page?: number) => void }) {
  return (
    <div className="rounded-xl theme-surface border border-[var(--line-soft)] p-2.5">
      <div className="text-sm font-semibold">
        {files.title ? (
          <>
            {files.title} <span className="font-normal text-[var(--text-muted)]">· from patient files</span>
          </>
        ) : (
          "From patient files"
        )}
      </div>
      {files.notes.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-[var(--text-muted)]">
          {files.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {files.matches.length > 0 && (
        <ul className="mt-2 space-y-2">
          {files.matches.map((m) => (
            <FileMatchBlock key={m.fileId} expanded={files.expanded} highlight={files.highlight} match={m} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {files.moreFiles > 0 && (
        <p className="mt-1.5 text-xs text-[var(--text-muted)]">
          …and {files.moreFiles} more file{files.moreFiles === 1 ? "" : "s"} mention this. Ask about something more specific to narrow it down.
        </p>
      )}
    </div>
  );
}

/** "8 of 10 files read" + Read files / progress / Stop. */
function FilesStatus({ files }: { files: GoatFilesController }) {
  const { counts, reader } = files;
  if (!files.enabled || counts.total === 0) return null;
  const readable = counts.total - counts.other;
  const toRead = counts.waiting + counts.scanned + counts.failed;
  const cur = reader.current;
  let progress = "";
  if (reader.running && cur) {
    const step =
      cur.step === "downloading"
        ? "opening"
        : cur.step === "ocr"
          ? `reading scanned page ${cur.page} of ${cur.pages}${cur.pageProgress ? ` (${Math.round(cur.pageProgress * 100)}%)` : ""}`
          : `page ${cur.page} of ${cur.pages}`;
    progress = `Reading ${cur.fileName}: ${step}`;
  }
  const pct = reader.total ? Math.round(((reader.done + (cur?.pages ? cur.page / cur.pages : 0)) / reader.total) * 100) : 0;
  return (
    <div className="mt-2 rounded-xl bg-[var(--bg-soft)] px-2.5 py-2 text-xs text-[var(--text-muted)]">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0">
          Patient files: {counts.read} of {readable} read
          {counts.scanned > 0 && ` · ${counts.scanned} scanned file${counts.scanned === 1 ? " needs" : "s need"} OCR`}
          {counts.failed > 0 && ` · ${counts.failed} couldn't be read`}
        </span>
        {reader.running ? (
          <button className="shrink-0 font-semibold text-[var(--text-main)] hover:underline" onClick={files.stop} type="button">
            Stop
          </button>
        ) : (
          toRead > 0 && (
            <button
              className="shrink-0 font-semibold text-[var(--brand-primary)] hover:underline"
              onClick={files.readAll}
              title="Reads this patient's files here in your browser, including scanned pages"
              type="button"
            >
              Read files
            </button>
          )
        )}
      </div>
      {reader.running && (
        <>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--bg-soft)]">
            <div className="h-full rounded-full section-bar transition-all" style={{ width: `${Math.max(4, pct)}%` }} />
          </div>
          <div className="mt-1 truncate">
            {progress} {reader.total > 1 && `(${Math.min(reader.done + 1, reader.total)} of ${reader.total})`}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * G.O.A.T. — a question box for this patient.
 * Answers come from the patient file's own
 * data via askGoat (rule-based lookups + text search). Nothing is sent
 * anywhere; see src/lib/goat.ts.
 */
export function GoatPanel({
  context: pageContext,
  onJump,
  fileHref,
  onOpenEncounter,
  currentEncounterId,
  scope = "page",
  files,
  patientId,
  alwaysOpen = false,
}: {
  /** Patient page: the panel has no collapse toggle and is always open. */
  alwaysOpen?: boolean;
  /** This page's patient: actions handed to the global chat default to them. */
  patientId?: string;
  context: GoatContext;
  /** Patient Files reader (status, Read files, Open file). Omitted → files aren't offered. */
  files?: GoatFilesController;
  /** Patient page: scroll to the section an answer came from. */
  onJump?: (section: GoatSection) => void;
  /** Elsewhere (Encounters): open the patient file in a new tab instead. */
  fileHref?: string;
  /** Open the encounter note a SOAP snippet came from. */
  onOpenEncounter?: (encounterId: string) => void;
  /** The note already open (Encounters page), so its snippets say "This note". */
  currentEncounterId?: string;
  /** Wording only: "page" on the patient page, "file" elsewhere. */
  scope?: "page" | "file";
}) {
  const [openState, setOpen] = useState(true);
  const open = alwaysOpen || openState;
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // "Also mentioned" open/closed, per question (flipped from its default).
  const [hitsFlipped, setHitsFlipped] = useState("");
  // Settings → G.O.A.T.: Show costs / fees and Region order shape recommendations (and their Copy text).
  const { prefs } = useGoatAnswerPrefs();
  const context: GoatContext = useMemo(() => ({ ...pageContext, recFormat: recFormatFromPrefs(prefs) }), [pageContext, prefs]);
  // Recomputed from live page data, so an answer updates as the page is edited.
  // A throw here used to fail the render and leave the box looking like Send did nothing.
  const ruleResult: GoatResult | null = useMemo(() => {
    if (!asked) return null;
    try {
      return askGoat(context, asked);
    } catch (err) {
      console.error(err);
      return {
        answers: [{ title: "G.O.A.T.", lines: ["I couldn't finish that. Try sending it again."], source: "G.O.A.T.", section: "info" }],
        hits: [],
        terms: [],
        files: null,
        filesFirst: false,
        highlight: [],
        sourcesCollapsed: false,
      };
    }
  }, [asked, context]);
  const result: GoatResult | null = ruleResult;

  // "Searching…" for a moment after Ask, so the status line follows what happens (static, no animation).
  const [searchingFor, setSearchingFor] = useState("");
  const [sourcesFor, setSourcesFor] = useState("");
  useEffect(() => {
    if (!searchingFor) return;
    const t = window.setTimeout(() => setSearchingFor(""), 350);
    return () => window.clearTimeout(t);
  }, [searchingFor]);

  const ask = (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    // Actions go to the global G.O.A.T. chat (same confirm card, this page's
    // patient as "him/her"); nothing changes until Confirm there.
    if (scope === "page" && isGoatActionPhrase(trimmed)) {
      setQuestion("");
      askGlobalGoat(trimmed, patientId);
      return;
    }
    setQuestion(trimmed);
    setAsked(trimmed);
    setSearchingFor(trimmed);
  };
  /** Enter and Send both read the box itself, so a stale disabled button cannot swallow them. */
  const submitBox = (raw?: string) => {
    ask(raw ?? inputRef.current?.value ?? question);
  };

  const fileResult = result?.files ?? null;
  const filesOn = Boolean(files?.enabled);
  const nothing =
    result !== null &&
    result.answers.length === 0 &&
    result.hits.length === 0 &&
    !(fileResult && (fileResult.matches.length || fileResult.notes.length));
  const hasFileMatches = Boolean(fileResult && fileResult.matches.length);
  const hitsDefaultOpen = Boolean(result && !result.answers.length && !hasFileMatches);
  const hitsOpen = hitsDefaultOpen !== (hitsFlipped === asked && asked !== "");
  const filesCardInner = hasFileMatches && fileResult ? <FilesCard files={fileResult} onOpen={files?.openFile} /> : null;
  // "When …" with a direct answer: the excerpts wait behind "Show sources".
  const sourcesOpen = sourcesFor === asked;
  const filesCard =
    filesCardInner && result?.sourcesCollapsed ? (
      <div data-goat-sources-toggle>
        <button aria-expanded={sourcesOpen} className="text-xs font-semibold text-[var(--brand-primary)] hover:underline" onClick={() => setSourcesFor(sourcesOpen ? "" : asked)} style={{ fontSize: 12 }} type="button">
          {sourcesOpen ? "Hide sources" : "Show sources"}
        </button>
        {sourcesOpen && <div className="mt-2">{filesCardInner}</div>}
      </div>
    ) : (
      filesCardInner
    );
  const pendingNote = filesOn ? pendingFilesNote(files?.files) : null;
  const resultBlob = result
    ? [result.answers.flatMap((a) => [a.title, ...a.lines, ...(a.groups ?? []).flatMap((g) => [g.lead, ...g.blocks.flatMap((b) => b.items)])]).join("\n"), result.files?.notes.join("\n") ?? ""].join("\n")
    : "";
  const resultTextIncludesPending = /isn'?t read yet|aren'?t read yet/i.test(resultBlob);
  const status: GoatStatus = !result
    ? files?.reader.running
      ? "reading"
      : "ready"
    : searchingFor === asked
      ? "searching"
      : files?.reader.running
          ? "reading"
          : nothing
            ? "notFound"
            : "found";
  const firstName = context.patientName.split(",").pop()?.trim() || "this patient";

  const where = scope === "page" ? "this patient's page" : "this patient's file";
  const jumpButton = (section: GoatSection) =>
    onJump ? (
      <button
        type="button"
        className="shrink-0 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
        onClick={() => onJump(section)}
      >
        Go to {SECTION_LABEL[section]} →
      </button>
    ) : fileHref ? (
      <a
        className="shrink-0 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
        href={fileHref}
        rel="noopener"
        target="_blank"
        title={`Opens the case file (${SECTION_LABEL[section]}) in a new tab`}
      >
        Case File ↗
      </a>
    ) : null;

  return (
    <article className="panel-card p-3" data-goat-section="goat">
      {alwaysOpen ? (
        <div className="flex items-center gap-2 border-b border-[var(--line-soft)] pb-2 text-lg font-semibold text-[var(--text-main)]">
          <GoatAvatar className="bg-white/80" size={32} />
          <span className="flex flex-col items-start leading-tight">
            <span>G.O.A.T.</span>
            <GoatStatusLine className="font-medium opacity-90" status={status} />
          </span>
        </div>
      ) : (
      <button
        className="flex w-full items-center justify-between rounded-xl section-bar px-3 py-2 text-lg font-semibold text-white"
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <span className="flex items-center gap-2">
          <GoatAvatar className="bg-white/80" size={32} />
          <span className="flex flex-col items-start leading-tight">
            <span>G.O.A.T.</span>
            <GoatStatusLine className="font-medium opacity-90" status={status} />
          </span>
        </span>
        <span className="text-xl">{open ? "−" : "+"}</span>
      </button>
      )}
      {open && (
        <div className="mt-3">
          <div className="flex gap-2">
            <input
              aria-label="Message G.O.A.T. about this patient"
              className="min-w-0 flex-1 rounded-xl theme-surface border border-[var(--line-soft)] px-3 py-2 text-sm"
              enterKeyHint="send"
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                submitBox((e.target as HTMLInputElement).value);
              }}
              placeholder={`Ask me about ${firstName}…`}
              ref={inputRef}
              type="text"
              value={question}
            />
            <button
              className="btn btn-primary shrink-0"
              onClick={() => submitBox()}
              type="button"
            >
              Send
            </button>
          </div>

          {!result && (
            <div className="mt-3 flex items-start gap-2">
              <GoatAvatar size={28} />
              <p className="text-sm text-[var(--text-muted)]">
                Hi! I can look things up in {where}: visits, gaps, imaging, the plan, decompression,
                diagnoses, billing and notes{filesOn ? ", plus what's written in uploaded Patient Files" : ""}.
              </p>
            </div>
          )}

          {result && (
            <div className="mt-3 max-h-[42rem] space-y-2 overflow-y-auto pr-1">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                <span className="min-w-0 truncate">
                  {nothing ? "Hmm," : "Here's what I found for"} <strong>&ldquo;{asked}&rdquo;</strong>
                </span>
                <button
                  className="shrink-0 font-semibold hover:text-[var(--text-main)]"
                  onClick={() => {
                    setAsked("");
                    setQuestion("");
                  }}
                  type="button"
                >
                  Clear
                </button>
              </div>

              {result.filesFirst && filesCard}

              {result.answers.map((a) => (
                <div key={a.title} className="rounded-xl theme-surface border border-[var(--line-soft)] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-sm font-semibold">
                      <GoatAvatar size={22} />
                      {a.title}
                    </div>
                    {a.copyText && <CopyButton text={a.copyText} />}
                  </div>
                  {a.lines.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-sm">
                      {a.lines.map((line, i) => (
                        <li key={i} className="whitespace-pre-line">
                          {line}
                        </li>
                      ))}
                    </ul>
                  )}
                  {a.groups && a.groups.length > 0 && (
                    <div className="mt-1">
                      <AnswerGroups groups={a.groups} highlight={result.highlight} />
                    </div>
                  )}
                  {a.flag && (
                    <p className="tone-warn mt-1.5 rounded-md px-2 py-1 text-xs font-semibold">
                      {a.flag}
                    </p>
                  )}
                  <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-[var(--line-soft)] pt-1.5 text-xs text-[var(--text-muted)]">
                    <span className="min-w-0">
                      From: {a.source}
                      {a.sources?.length && files?.openFile ? (
                        a.sources.map((src) => (
                          <span key={src.fileId}>
                            {" "}
                            <button className="font-semibold text-[var(--brand-primary)] hover:underline" onClick={() => files.openFile(src.fileId)} style={{ fontSize: 12 }} title={src.name} type="button">
                              Open {/referr?al/i.test(src.name) ? "referral" : /report|consult/i.test(src.name) ? "report" : "file"}
                            </button>
                          </span>
                        ))
                      ) : a.fileId && files?.openFile && (
                        <>
                          {" "}
                          <button className="font-semibold text-[var(--brand-primary)] hover:underline" onClick={() => files.openFile(a.fileId!)} style={{ fontSize: 12 }} type="button">
                            Open file
                          </button>
                        </>
                      )}
                    </span>
                    {jumpButton(a.section)}
                  </div>
                </div>
              ))}

              {!result.filesFirst && filesCard}

              {result.hits.length > 0 && (
                <div className="rounded-xl theme-surface border border-[var(--line-soft)] p-2.5">
                  <button
                    aria-expanded={hitsOpen}
                    className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold"
                    onClick={() => setHitsFlipped((v) => (v === asked ? "" : asked))}
                    type="button"
                  >
                    <span>
                      {result.answers.length || hasFileMatches ? "Also mentioned" : "Mentioned"} in {scope === "page" ? "this page" : "the patient file"} ({result.hits.length})
                    </span>
                    <span className="text-xs font-semibold text-[var(--brand-primary)]">{hitsOpen ? "Hide" : "Show"}</span>
                  </button>
                  {hitsOpen && (
                  <ul className="mt-1 space-y-2">
                    {result.hits.map((h, i) => (
                      <li key={i} className="text-sm">
                        <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                          <span className="min-w-0 truncate">
                            <span className="font-semibold text-[var(--text-main)]">{h.kind}</span> · {h.title}
                          </span>
                          {h.encounterId && onOpenEncounter ? (
                            h.encounterId === currentEncounterId ? (
                              <span className="shrink-0 text-xs font-semibold">This note</span>
                            ) : (
                              <button
                                type="button"
                                className="shrink-0 text-xs font-semibold text-[var(--brand-primary)] hover:underline"
                                onClick={() => onOpenEncounter(h.encounterId as string)}
                                title={`Open the ${h.date ?? ""} encounter note`}
                              >
                                Open note →
                              </button>
                            )
                          ) : (
                            jumpButton(h.section)
                          )}
                        </div>
                        <p className="mt-0.5">
                          <Highlight text={h.snippet} terms={[...result.terms, ...result.highlight]} />
                        </p>
                      </li>
                    ))}
                  </ul>
                  )}
                </div>
              )}

              {fileResult && fileResult.matches.length === 0 && fileResult.notes.length > 0 && (
                <FilesCard files={fileResult} onOpen={files?.openFile} />
              )}

              {nothing && (
                <p className="rounded-xl bg-[var(--bg-soft)] p-2.5 text-sm">
                  I couldn&apos;t find that in {where}. I only read what&apos;s there and I won&apos;t
                  guess. Try asking about visits, gaps, X-ray or MRI, the treatment plan,
                  diagnoses, billing, notes{filesOn ? " or what a report says" : ""}.
                </p>
              )}
              {pendingNote && !resultTextIncludesPending && (
                <p className="rounded-xl bg-[var(--bg-soft)] p-2.5 text-sm" data-goat-unread>
                  {pendingNote}
                </p>
              )}
            </div>
          )}

          {files && <FilesStatus files={files} />}

          <p className="mt-3 text-[11px] text-[var(--text-muted)]">
            {filesOn
              ? `G.O.A.T. reads only ${where} and its uploaded files. Files are read right here in your browser. Nothing leaves NoteGoat.`
              : `G.O.A.T. reads only ${where}. Nothing leaves NoteGoat.`}
          </p>
        </div>
      )}
    </article>
  );
}
