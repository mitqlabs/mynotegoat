/**
 * Helpers for chaining one-paragraph Plan macros ("Begin Decompression", then a
 * second-region macro) into the SAME paragraph instead of a new line.
 */

export interface InlineMacroOptions {
  /**
   * The "2nd Region Decompression" macro is saved as nested <blockquote>
   * wrappers around one sentence. Treat those wrappers like a <p> wrapper so
   * the sentence can continue the previous line. Only set for that macro, so
   * other blockquote macros keep inserting as their own block.
   */
  unwrapBlockquotes?: boolean;
}

/** "2nd Region Decompression" (or "Second Region Decompression"). */
export function isSecondRegionDecompressionMacroName(name: string | null | undefined): boolean {
  return /\b(?:2nd|second)\s+region\b/i.test(name ?? "") && /decomp/i.test(name ?? "");
}

const BLOCKQUOTE_TAG = /<(\/?)blockquote\b[^>]*>/gi;

/**
 * Strip <blockquote> wrappers that enclose the WHOLE snippet (one or more
 * nested levels). Returns the snippet unchanged when it isn't fully wrapped.
 */
function unwrapWholeBlockquotes(html: string): string {
  let inner = html.trim();
  for (let guard = 0; guard < 10; guard++) {
    const open = /^<blockquote\b[^>]*>/i.exec(inner);
    if (!open || !/<\/blockquote\s*>$/i.test(inner)) break;
    const closeStart = inner.toLowerCase().lastIndexOf("</blockquote");
    // The first opening tag must close only at the very end, otherwise the
    // snippet holds more than one blockquote block.
    let depth = 0;
    let matchedEnd = -1;
    BLOCKQUOTE_TAG.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BLOCKQUOTE_TAG.exec(inner))) {
      if (m[1]) {
        depth--;
        if (depth === 0) {
          matchedEnd = m.index;
          break;
        }
      } else {
        depth++;
      }
    }
    if (matchedEnd !== closeStart) break;
    inner = inner.slice(open[0].length, closeStart).trim();
  }
  return inner;
}

/** One-paragraph macro HTML → its inline content; null if it has several blocks or real line breaks. */
export function toInlineMacroHtml(html: string, options?: InlineMacroOptions): string | null {
  let inner = html.trim();
  if (options?.unwrapBlockquotes) inner = unwrapWholeBlockquotes(inner);
  const wrapped = /^<(p|div)>([\s\S]*)<\/\1>$/i.exec(inner);
  if (wrapped) inner = wrapped[2].trim();
  inner = inner.replace(/(?:<br\s*\/?>\s*)+$/i, "").trim();
  // A newline in the macro's source text is only whitespace in HTML (a soft-wrapped
  // sentence), not a line break — so it must not stop the macro joining the paragraph.
  inner = inner.replace(/\s*\n\s*/g, " ");
  if (!inner || /<\/?(p|div|ul|ol|li|table|h[1-6]|blockquote)\b|<br\b/i.test(inner)) return null;
  return inner;
}

/**
 * The office's "Begin Decompression" macro is a <blockquote> holding the heading
 * and an inner <blockquote> with the sentence. Find the innermost <blockquote>
 * that closes at the very end of `html`, and return the index of its closing tag.
 */
function innermostTrailingBlockquoteClose(html: string): number | null {
  if (!/<\/blockquote\s*>$/i.test(html)) return null;
  let closeStart = html.toLowerCase().lastIndexOf("</blockquote");
  for (let guard = 0; guard < 10; guard++) {
    const content = html.slice(0, closeStart);
    const trimmed = content.replace(/\s+$/, "");
    if (!/<\/blockquote>$/i.test(trimmed)) break;
    closeStart = trimmed.toLowerCase().lastIndexOf("</blockquote");
  }
  return closeStart;
}

/**
 * Append a one-paragraph snippet inside the LAST paragraph of `existingHtml`, one space
 * after its text. Returns null when that isn't possible (nothing before it, the last
 * block is empty or not a paragraph, or the snippet has several blocks / line breaks),
 * so the caller falls back to stacking it as its own block.
 */
export function appendInlineToLastBlock(
  existingHtml: string,
  snippetHtml: string,
  options?: InlineMacroOptions,
): string | null {
  const inline = toInlineMacroHtml(snippetHtml, options);
  if (inline === null) return null;
  const existing = existingHtml.trim();
  const last = /<(p|div)>((?:(?!<\/?(?:p|div)\b)[\s\S])*)<\/\1>$/i.exec(existing);
  if (!last) {
    if (!options?.unwrapBlockquotes) return null;
    const closeStart = innermostTrailingBlockquoteClose(existing);
    if (closeStart === null) return null;
    const body = existing.slice(0, closeStart);
    const lastOpen = body.toLowerCase().lastIndexOf("<blockquote");
    if (lastOpen < 0) return null;
    const inner = body.slice(body.indexOf(">", lastOpen) + 1);
    const innerText = inner.replace(/<[^>]*>/g, "").replace(/&nbsp;|\s/g, "");
    const hasPrompt = /data-prompt-id|data-macro-run-id/.test(inner);
    if (!innerText && !hasPrompt) return null;
    const kept = body.replace(/(?:<br\s*\/?>\s*)+$/i, "");
    const sep = /(?:\s|&nbsp;)$/.test(kept) ? "" : " ";
    return `${kept}${sep}${inline}${existing.slice(closeStart)}`;
  }
  const lastText = last[2].replace(/<[^>]*>/g, "").replace(/&nbsp;|\s/g, "");
  const hasPrompt = /data-prompt-id|data-macro-run-id/.test(last[2]);
  if (!lastText && !hasPrompt) return null;
  const body = last[2].replace(/(?:<br\s*\/?>\s*)+$/i, "");
  const head = existing.slice(0, existing.length - last[0].length);
  return `${head}<${last[1].toLowerCase()}>${body} ${inline}</${last[1].toLowerCase()}>`;
}
