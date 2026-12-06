import type { MacroAnswerMap, MacroAnswerValue, MacroQuestion } from "@/lib/macro-templates";

/**
 * "Remove blank findings from sentences".
 *
 * A pick-box fill-in can be marked "Drop if blank". When the box has no value
 * on insert, the sentence it sits in is left out instead of keeping an empty
 * chip. The first finding kept after the lead-in ("...musculature revealed")
 * uses its short version so the sentence still reads right. No AI: this is a
 * fixed text rule that only looks at the macro body and the answers.
 *
 * Built-in defaults cover the Musculature sentences of every region (found by
 * the sentence pattern), so nothing is saved into the user's macros. A saved
 * `dropIfBlank` / `shortVersion` on a question overrides the built-in value.
 */

export const DROP_BLANK_SLOT = "___";

export interface DropBlankSettings {
  drop: boolean;
  short: string;
}

const INLINE_TAGS = "u|b|i|strong|em|span";
const BLOCK_TAG = "(?:blockquote|p|div|li)";

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isBlankAnswer(value: MacroAnswerValue | undefined): boolean {
  if (Array.isArray(value)) return value.every((entry) => entry.trim() === "");
  return typeof value !== "string" || value.trim() === "";
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenRegExp(id: string, flags = "g") {
  return new RegExp(`\\[\\[\\s*${escapeRegExp(id)}\\s*\\]\\]`, flags);
}

function singleTokenIndex(template: string, id: string): { index: number; length: number } | null {
  const re = tokenRegExp(id);
  const first = re.exec(template);
  if (!first) return null;
  if (re.exec(template)) return null;
  return { index: first.index, length: first[0].length };
}

const BUILT_IN_LEADS: Array<{ lead: RegExp; short: string }> = [
  { lead: /(?:^|\s)tenderness of the$/, short: "tenderness of the ___ muscles" },
  { lead: /(?:^|\s)trigger points were identified in the$/, short: "trigger points in the ___ muscles" },
  { lead: /(?:^|\s)spasms were felt in the$/, short: "spasms in the ___ muscles" },
];

/**
 * Built-in defaults: a Musculature finding sentence such as
 * "...tenderness of the [[x]] muscles." Matched by its words, so every region
 * (Cervical, Thoracic, Lumbar, Shoulder, Upper/Lower Extremity, ...) is covered.
 */
export function builtInDropBlank(template: string, questionId: string): DropBlankSettings | null {
  const at = singleTokenIndex(template, questionId);
  if (!at) return null;
  const before = plainText(template.slice(Math.max(0, at.index - 160), at.index));
  const after = plainText(template.slice(at.index + at.length, at.index + at.length + 80));
  if (!/^muscles\b/.test(after)) return null;
  for (const entry of BUILT_IN_LEADS) {
    if (entry.lead.test(before)) return { drop: true, short: entry.short };
  }
  return null;
}

/** What the macro editor shows and what insert uses: saved value, else built-in. */
export function effectiveDropBlank(
  question: Pick<MacroQuestion, "id" | "dropIfBlank" | "shortVersion">,
  template: string,
): DropBlankSettings {
  const builtIn = builtInDropBlank(template, question.id);
  return {
    drop: typeof question.dropIfBlank === "boolean" ? question.dropIfBlank : builtIn?.drop === true,
    short: typeof question.shortVersion === "string" ? question.shortVersion : (builtIn?.short ?? ""),
  };
}

/** True when at least one question in this macro will be dropped when blank. */
export function macroHasDropBlank(template: string, questions: readonly MacroQuestion[]): boolean {
  return questions.some((question) => effectiveDropBlank(question, template).drop && !!singleTokenIndex(template, question.id));
}

interface Piece {
  id: string;
  /** Start of the piece (after the lead-in when it has one). */
  start: number;
  end: number;
  sentenceStart: number;
  blank: boolean;
  short: string;
  tokenHtml: string;
}

function sentenceStartBefore(template: string, index: number): number {
  const re = new RegExp(
    `(?<=[.!?])(?=\\s|&nbsp;|<|$)|<br\\s*\\/?>|<\\/?${BLOCK_TAG}\\b[^>]*>`,
    "gi",
  );
  const head = template.slice(0, index);
  let at = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(head))) {
    at = match.index + match[0].length;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  const skip = new RegExp(`^(?:\\s|&nbsp;|<\\/(?:${INLINE_TAGS})>)+`, "i");
  for (;;) {
    const m = skip.exec(template.slice(at, index));
    if (!m) break;
    at += m[0].length;
  }
  return at;
}

function inlineBalanced(fragment: string): boolean {
  const counts = new Map<string, number>();
  for (const m of fragment.matchAll(new RegExp(`<(\\/?)(${INLINE_TAGS})\\b[^>]*>`, "gi"))) {
    const name = m[2].toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + (m[1] ? -1 : 1));
  }
  return [...counts.values()].every((n) => n === 0);
}

/** Where the lead-in ends and the finding itself begins, inside the first sentence. */
function pieceStart(template: string, sentenceStart: number, tokenIndex: number, short: string): number {
  const pre = plainText(short.split(DROP_BLANK_SLOT)[0] ?? "");
  if (pre) {
    for (let k = tokenIndex - 1; k > sentenceStart; k -= 1) {
      const prev = template[k - 1];
      if (!/[A-Za-z0-9]/.test(template[k]) || !(/\s/.test(prev) || prev === ";" || prev === ">")) continue;
      if (plainText(template.slice(k, tokenIndex)) === pre) return k;
    }
  }
  const lead = template.slice(sentenceStart, tokenIndex);
  const verbs = /\b(?:revealed|showed|demonstrated|elicited|reveals|shows)(?:\s|&nbsp;)+/gi;
  let cut = -1;
  let match: RegExpExecArray | null;
  while ((match = verbs.exec(lead))) cut = match.index + match[0].length;
  return cut > 0 && sentenceStart + cut < tokenIndex ? sentenceStart + cut : sentenceStart;
}

function findPiece(template: string, question: MacroQuestion, answers: MacroAnswerMap): Piece | null {
  const settings = effectiveDropBlank(question, template);
  if (!settings.drop) return null;
  const at = singleTokenIndex(template, question.id);
  if (!at) return null;
  const tokenEnd = at.index + at.length;
  const tail = new RegExp(`^(?:<\\/(?:${INLINE_TAGS})>|[^<>\\[\\]{}.!?])*?[.!?]`, "i").exec(template.slice(tokenEnd));
  if (!tail || tail[0].length > 90) return null;
  const end = tokenEnd + tail[0].length;
  const sentenceStart = sentenceStartBefore(template, at.index);
  const start = pieceStart(template, sentenceStart, at.index, settings.short);
  if (start >= at.index) return null;
  if (!inlineBalanced(template.slice(start, end))) return null;
  const natural = template.slice(start, end);
  const wrapped = new RegExp(
    `((?:<(?:u|b|i|strong|em)>)*)${tokenRegExp(question.id, "").source}((?:<\\/(?:u|b|i|strong|em)>)*)`,
    "i",
  ).exec(natural);
  const tokenHtml = wrapped && inlineBalanced(wrapped[0]) ? wrapped[0] : template.slice(at.index, tokenEnd);
  return {
    id: question.id,
    start,
    end,
    sentenceStart,
    blank: isBlankAnswer(answers[question.id]),
    short: settings.short,
    tokenHtml,
  };
}

function shortText(piece: Piece, natural: string): string | null {
  if (!piece.short.trim()) return null;
  if (/\[\[|\{\{/.test(natural.replace(tokenRegExp(piece.id), ""))) return null;
  const slot = piece.short.indexOf(DROP_BLANK_SLOT);
  const pre = slot >= 0 ? piece.short.slice(0, slot) : `${piece.short.trimEnd()} `;
  const post = slot >= 0 ? piece.short.slice(slot + DROP_BLANK_SLOT.length) : "";
  const punct = /[.!?]$/.test(natural) ? natural.slice(-1) : "";
  const body = `${escapeText(pre)}${piece.tokenHtml}${escapeText(post)}`.trimEnd().replace(/[.!?]$/, "");
  return `${body}${punct}`;
}

function normalizedNatural(piece: Piece, natural: string): string {
  return plainText(natural.replace(tokenRegExp(piece.id), DROP_BLANK_SLOT));
}

const HEADING = `(?:<(?:${INLINE_TAGS})\\b[^>]*>\\s*)*Musculature\\s*:?(?:&nbsp;|\\s)*(?:<br\\s*\\/?>)?(?:\\s*<\\/(?:${INLINE_TAGS})>)*(?:<br\\s*\\/?>)?`;

/**
 * Cut [start, end) out of the template. When that leaves an empty line, drop
 * it, and drop a "Musculature" heading that only labelled the removed line.
 */
function cutLine(template: string, start: number, end: number): string {
  let head = template.slice(0, start);
  let tail = template.slice(end);
  const open = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*$`, "i").exec(head);
  const close = new RegExp(`^(?:\\s|&nbsp;|<br\\s*\\/?>)*<\\/(${BLOCK_TAG})>`, "i").exec(tail);
  if (open && close && open[1].toLowerCase() === close[1].toLowerCase()) {
    head = head.slice(0, open.index);
    tail = tail.slice(close[0].length);
    const own = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*${HEADING}\\s*<\\/\\1>\\s*$`, "i").exec(head);
    if (!own) return head + tail;
    return removeSpacer(head.slice(0, own.index)) + tail;
  }
  const sameBlock = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*${HEADING}$`, "i").exec(head);
  const tailClose = new RegExp(`^(?:\\s|&nbsp;|<br\\s*\\/?>)*<\\/(${BLOCK_TAG})>`, "i").exec(tail);
  if (sameBlock && tailClose && sameBlock[1].toLowerCase() === tailClose[1].toLowerCase()) {
    head = head.slice(0, sameBlock.index);
    tail = tail.slice(tailClose[0].length);
    return removeSpacer(head) + tail;
  }
  const lineHeading = new RegExp(`${HEADING}$`, "i").exec(head);
  if (lineHeading && tailClose) {
    head = head.slice(0, lineHeading.index).replace(/(?:\s|&nbsp;|<br\s*\/?>)+$/i, "");
    return head + tail.replace(/^(?:\s|&nbsp;|<br\s*\/?>)+(?=<\/)/i, "");
  }
  return head.replace(/[ \t]+$/, "") + tail.replace(/^[ \t]+(?=<)/, "");
}

function removeSpacer(head: string): string {
  const spacer = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>(?:\\s|&nbsp;|<br\\s*\\/?>)*<\\/\\1>\\s*$`, "i").exec(head);
  return spacer ? head.slice(0, spacer.index) : head;
}

/**
 * Apply "drop if blank" to a macro body for one insert. Returns the template
 * unchanged when no question is set to drop. Answers are not changed: a
 * dropped finding simply has no token left in the text.
 */
export function applyDropBlankFindings(
  template: string,
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
): string {
  const pieces: Piece[] = [];
  for (const question of questions) {
    const piece = findPiece(template, question, answers);
    if (piece) pieces.push(piece);
  }
  if (!pieces.length) return template;
  pieces.sort((a, b) => a.start - b.start);

  const groups: Piece[][] = [];
  for (const piece of pieces) {
    const group = groups[groups.length - 1];
    const last = group?.[group.length - 1];
    if (last && last.end <= piece.start && /^(?:\s|&nbsp;)*$/.test(template.slice(last.end, piece.start))) {
      group.push(piece);
    } else {
      groups.push([piece]);
    }
  }

  let out = template;
  for (const group of [...groups].reverse()) {
    if (!group.some((piece) => piece.blank)) continue;
    const first = group[0];
    const last = group[group.length - 1];
    const hasLeadIn = first.start > first.sentenceStart;
    const kept = group.filter((piece) => !piece.blank);
    if (!kept.length) {
      out = cutLine(out, hasLeadIn ? first.sentenceStart : first.start, last.end);
      continue;
    }
    let text = "";
    kept.forEach((piece, index) => {
      const natural = template.slice(piece.start, piece.end);
      let next = natural;
      if (index === 0 && hasLeadIn && piece.short.trim()) {
        const short = shortText(piece, natural);
        if (short && plainText(short) !== normalizedNatural(piece, natural)) next = short;
      }
      text += next;
      if (index < kept.length - 1) {
        const at = group.indexOf(piece);
        const following = group[at + 1];
        text += template.slice(piece.end, following.start) || " ";
      }
    });
    out = out.slice(0, first.start) + text + out.slice(last.end);
  }
  return out;
}
