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
  // Keep the non-breaking spaces the macro puts around the answer.
  const nbspBefore = /(?:&nbsp;|\u00a0)\s*(?:<[^>]*>\s*)*\[\[[^\]]*\]\]/.test(natural);
  const nbspAfter = /\[\[[^\]]*\]\]\s*(?:<\/[^>]*>\s*)*(?:&nbsp;|\u00a0)/.test(natural);
  const escapedPre = nbspBefore ? escapeText(pre).replace(/ $/, "&nbsp;") : escapeText(pre);
  const escapedPost = nbspAfter ? escapeText(post).replace(/^ /, "&nbsp;") : escapeText(post);
  const body = `${escapedPre}${piece.tokenHtml}${escapedPost}`.trimEnd().replace(/[.!?]$/, "");
  return `${body}${punct}`;
}

function normalizedNatural(piece: Piece, natural: string): string {
  return plainText(natural.replace(tokenRegExp(piece.id), DROP_BLANK_SLOT));
}

const HEADING = `(?:<(?:${INLINE_TAGS})\\b[^>]*>\\s*)*Musculature\\s*:?(?:&nbsp;|\\s)*(?:<br\\s*\\/?>)?(?:\\s*<\\/(?:${INLINE_TAGS})>)*(?:<br\\s*\\/?>)?`;

/** Invisible marker (attribute on an empty span; never saved: the editor consumes it). */
export const DROP_BLANK_CARET_ATTR = "data-drop-blank-caret";
const CARET_MARK = `<span ${DROP_BLANK_CARET_ATTR}="1"></span>`;

/**
 * Take only the finding sentences [start, end) out. When that leaves the line
 * empty, the "Musculature" heading above it STAYS (bold + underlined, as
 * today) so the user can type "Resolved" after it. An empty marker span marks
 * the spot right after the heading for the caret; the editor removes it.
 */
function cutLine(template: string, start: number, end: number): string {
  let head = template.slice(0, start);
  let tail = template.slice(end);

  // The sentences are the whole contents of their own block (Cervical style:
  // heading in the block before). Drop that empty block, keep the heading.
  const open = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*$`, "i").exec(head);
  const close = new RegExp(`^(?:\\s|&nbsp;|<br\\s*\\/?>)*<\\/(${BLOCK_TAG})>`, "i").exec(tail);
  if (open && close && open[1].toLowerCase() === close[1].toLowerCase()) {
    // The block stays, empty but for a <br>, so the line under the heading is
    // still there for the user to type on.
    const before = head.slice(0, open.index);
    head = head.slice(0, open.index + open[0].length);
    tail = "<br>" + tail.slice(close.index);
    const own = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*${HEADING}\\s*<\\/\\1>\\s*$`, "i").exec(before);
    if (!own) return before + tail.slice("<br>".length + close[0].length);
    return head + CARET_MARK + tail;
  }

  // The heading shares the block with the sentences (Shoulder style).
  const sameBlock = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>\\s*${HEADING}$`, "i").exec(head);
  const tailClose = new RegExp(`^(?:\\s|&nbsp;|<br\\s*\\/?>)*<\\/(${BLOCK_TAG})>`, "i").exec(tail);
  if (sameBlock && tailClose && sameBlock[1].toLowerCase() === tailClose[1].toLowerCase()) {
    // Keep the heading and its <br> (the next line). A second <br> after the
    // marker gives the caret a spot on that next line: with the caret right
    // after a single trailing <br>, Chrome types back on the heading line,
    // inside the bold underline. Typing replaces the extra <br>.
    return keepHeading(head, sameBlock[0]) + CARET_MARK + "<br>" + tail;
  }
  const lineHeading = new RegExp(`${HEADING}$`, "i").exec(head);
  if (lineHeading && tailClose) {
    return keepHeading(head, lineHeading[0]) + CARET_MARK + "<br>" + tail;
  }
  return head.replace(/[ \t]+$/, "") + tail.replace(/^[ \t]+(?=<)/, "");
}

/**
 * Keep the heading as it renders today: a <br> that sits inside the bold /
 * underline tags is moved after them, so text typed on the next line is not
 * bold or underlined.
 */
function keepHeading(head: string, heading: string): string {
  const br = /<br\s*\/?>/i.exec(heading);
  const closeAfterBr = br ? /^\s*<\//.test(heading.slice(br.index + br[0].length)) : false;
  if (!br || !closeAfterBr) return head;
  const start = head.length - heading.length;
  const fixed = heading.slice(0, br.index) + heading.slice(br.index + br[0].length) + "<br>";
  return head.slice(0, start) + fixed;
}

interface FindingGroup {
  pieces: Piece[];
  leadStart: number;
  hasLeadIn: boolean;
  anyBlank: boolean;
  /** Replacement for [pieces[0].start, last.end). Null when every finding is blank. */
  text: string | null;
}

function findingGroups(template: string, questions: readonly MacroQuestion[], answers: MacroAnswerMap): FindingGroup[] {
  const pieces: Piece[] = [];
  for (const question of questions) {
    const piece = findPiece(template, question, answers);
    if (piece) pieces.push(piece);
  }
  pieces.sort((a, b) => a.start - b.start);

  const grouped: Piece[][] = [];
  for (const piece of pieces) {
    const group = grouped[grouped.length - 1];
    const last = group?.[group.length - 1];
    if (last && last.end <= piece.start && /^(?:\s|&nbsp;)*$/.test(template.slice(last.end, piece.start))) {
      group.push(piece);
    } else {
      grouped.push([piece]);
    }
  }

  return grouped.map((group) => {
    const first = group[0];
    const hasLeadIn = first.start > first.sentenceStart;
    const kept = group.filter((piece) => !piece.blank);
    let text: string | null = null;
    if (kept.length) {
      text = "";
      kept.forEach((piece, index) => {
        const natural = template.slice(piece.start, piece.end);
        let next = natural;
        if (index === 0 && hasLeadIn && piece.short.trim()) {
          const short = shortText(piece, natural);
          if (short && plainText(short.replace(tokenRegExp(piece.id), DROP_BLANK_SLOT)) !== normalizedNatural(piece, natural)) next = short;
        }
        text += next;
        if (index < kept.length - 1) {
          const following = group[group.indexOf(piece) + 1];
          text += template.slice(piece.end, following.start) || " ";
        }
      });
    }
    return {
      pieces: group,
      leadStart: hasLeadIn ? first.sentenceStart : first.start,
      hasLeadIn,
      anyBlank: group.some((piece) => piece.blank),
      text,
    };
  });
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
  let out = template;
  for (const group of findingGroups(template, questions, answers).reverse()) {
    if (!group.anyBlank) continue;
    const first = group.pieces[0];
    const last = group.pieces[group.pieces.length - 1];
    if (group.text === null) {
      out = cutLine(out, group.leadStart, last.end);
    } else {
      out = out.slice(0, first.start) + group.text + out.slice(last.end);
    }
  }
  return out;
}

const INLINE_ANY = "(?:<\\/?(?:u|b|i|strong|em)\\b[^>]*>|<span(?![^>]*macro-prompt)[^>]*>|<\\/span>)*";
const SPACE_ANY = "(?:&nbsp;|\\u00a0|\\s)+";

/** A macro template fragment as a pattern that finds the same text in a saved note (pills, any spacing). */
function fragmentPattern(fragment: string, runId: string): string {
  const pill = (id: string) =>
    `<span[^>]*data-macro-run-id=["']${escapeRegExp(runId)}["'][^>]*data-prompt-id=["']${escapeRegExp(id)}["'][^>]*>[^<]*<\\/span>`;
  let out = "";
  for (const m of fragment.matchAll(/\[\[\s*([A-Za-z0-9_-]+)\s*\]\]|(<[^>]*>)|((?:&nbsp;|\u00a0|\s)+)|([^<\s&[]+|.)/g)) {
    if (m[1]) out += pill(m[1]);
    else if (m[2]) out += INLINE_ANY;
    else if (m[3]) out += SPACE_ANY + INLINE_ANY;
    else out += escapeRegExp(m[4]);
  }
  return out;
}

/**
 * Re-apply "drop if blank" inside a note that already holds the macro as
 * answer pills (re-edit from Inserted Macro Inputs, including notes copied
 * from an earlier visit, where the saved text no longer matches the macro
 * byte for byte). Each finding sentence is found by its wording and its pills,
 * then rebuilt from the macro and the answers: blank ones dropped, a left-out
 * one put back when it now has a value. A sentence that cannot be found (it
 * was edited by hand, or every finding was already left out) is not touched.
 */
export function rebuildDropBlankInHtml(
  html: string,
  runId: string,
  template: string,
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
  pill: (questionId: string) => string,
): string {
  let out = html;
  const groups = findingGroups(template, questions, answers);
  for (const group of groups) {
    const first = group.pieces[0];
    const last = group.pieces[group.pieces.length - 1];
    if (/\{\{/.test(template.slice(group.leadStart, last.end))) continue;
    const lead = template.slice(group.leadStart, first.start);
    const forms = group.pieces.map((piece) => {
      const natural = template.slice(piece.start, piece.end);
      const short = shortText(piece, natural);
      const options = [fragmentPattern(natural, runId)];
      if (short) options.push(fragmentPattern(short, runId));
      return `(?:${options.join("|")})`;
    });
    // The sentence group must start at a boundary and end at a tag, so a
    // line that was edited by hand after the findings is never half cut.
    const pattern =
      "(?<=^|>|\\s|;)" +
      (lead ? fragmentPattern(lead, runId) : "") +
      forms.map((form, index) => `(?:${index ? `(?:${SPACE_ANY})?` : ""}${form})?`).join("") +
      "(?=\\s*(?:<|$))";
    const ownPill = new RegExp(`data-macro-run-id=["']${escapeRegExp(runId)}["']`);
    let found: { index: number; length: number } | null = null;
    for (const m of out.matchAll(new RegExp(pattern, "gi"))) {
      if (!m[0] || !ownPill.test(m[0])) continue;
      found = { index: m.index ?? 0, length: m[0].length };
      break;
    }
    if (!found) continue;
    const end = found.index + found.length;
    if (group.text === null) {
      out = cutLine(out, found.index, end);
      continue;
    }
    const rebuilt = (lead + group.text).replace(/\[\[\s*([A-Za-z0-9_-]+)\s*\]\]/g, (_m, id: string) => pill(id));
    out = out.slice(0, found.index) + rebuilt + out.slice(end);
  }
  return out;
}

/** Remove the caret marker from HTML that is not shown in the SOAP editor (previews, imports). */
export function stripDropBlankCaretMark(html: string): string {
  return html.replace(/<span data-drop-blank-caret="1"><\/span>/g, "");
}
