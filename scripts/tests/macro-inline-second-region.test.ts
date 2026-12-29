/** 2nd Region Decompression continues the Begin Decompression sentence. Fake names only. Run: npx tsx scripts/tests/macro-inline-second-region.test.ts */
import assert from "node:assert/strict";
import {
  appendInlineToLastBlock,
  isSecondRegionDecompressionMacroName,
  toInlineMacroHtml,
} from "../../src/lib/macro-inline";
import { appendPlanSnippetsToSoap } from "../../src/lib/treatment-plan-fill";

const pill = (run: string, id: string, value: string) =>
  `<span class="macro-prompt" contenteditable="false" data-macro-run-id="${run}" data-prompt-id="${id}">${value}</span>`;

const begin =
  `<blockquote><strong><u>Non-Surgical Spinal Decompression Treatment<br></u></strong><blockquote>Mr. Sample&nbsp;has been informed of the benefits of non-surgical spinal decompression therapy,&nbsp;${pill("b1", "he_she", "he")} will undergo ${pill("b1", "how_many_treatments", "12")}&nbsp;treatments of their ${pill("b1", "which_region", "cervical spine")}.</blockquote></blockquote>`;
const second =
  `<blockquote><blockquote>Mr. Sample&nbsp;will also undergo ${pill("s1", "how_many_treatments", "12")}&nbsp;treatments of their ${pill("s1", "which_region", "lumbar spine")}.</blockquote></blockquote>`;

assert.equal(isSecondRegionDecompressionMacroName("2nd Region Decompression"), true);
assert.equal(isSecondRegionDecompressionMacroName("Second Region Decompression"), true);
assert.equal(isSecondRegionDecompressionMacroName("Begin Decompression"), false);
assert.equal(isSecondRegionDecompressionMacroName("Evaluation"), false);

// Without the flag, blockquote macros are still not inline (other macros unchanged).
assert.equal(toInlineMacroHtml(second), null);
assert.equal(appendInlineToLastBlock(begin, second), null);

// With the flag, the wrappers come off and the chips stay.
const inline = toInlineMacroHtml(second, { unwrapBlockquotes: true });
assert.ok(inline && !/blockquote/i.test(inline));
assert.ok(inline!.includes('data-macro-run-id="s1"'));

const joined = appendInlineToLastBlock(begin, second, { unwrapBlockquotes: true });
assert.ok(joined, "should join");
assert.equal(
  joined,
  begin.replace(".</blockquote></blockquote>", `. ${inline}</blockquote></blockquote>`),
);
// Still one outer blockquote: the second sentence is inside the sentence's blockquote.
assert.equal((joined!.match(/<blockquote/g) ?? []).length, 2);
assert.ok(joined!.includes('data-macro-run-id="b1"'));
assert.ok(joined!.includes('data-macro-run-id="s1"'));

// A blockquote macro with a line break is still not merged.
assert.equal(
  toInlineMacroHtml("<blockquote>One.<br>Two.</blockquote>", { unwrapBlockquotes: true }),
  null,
);
// Two separate blockquotes are not one paragraph.
assert.equal(
  toInlineMacroHtml("<blockquote>One.</blockquote><blockquote>Two.</blockquote>", { unwrapBlockquotes: true }),
  null,
);

// Treatment Plan fill path (shared with G.O.A.T.+): Begin then 2nd Region end up on one line.
const macro = (id: string, buttonName: string) =>
  ({ id, buttonName, section: "plan", body: "", questions: [], active: true }) as never;
const built = appendPlanSnippetsToSoap([
  { snippetId: "b1", macro: macro("m-begin", "Begin Decompression"), answers: {}, html: begin },
  { snippetId: "s1", macro: macro("m-second", "2nd Region Decompression"), answers: {}, html: second },
] as never);
const text = built.planHtml.replace(/<br\s*\/?>/gi, "\n");
assert.ok(/cervical spine\.\s*(?:&nbsp;)?\s*Mr\. Sample/.test(built.planHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")) || built.planHtml.includes("cervical spine . ") || /cervical spine\s*\.\s+Mr\. Sample/.test(built.planHtml.replace(/<[^>]*>/g, "")), built.planHtml);
assert.equal((built.planHtml.match(/<blockquote/g) ?? []).length, 2, built.planHtml);
void text;

console.log("macro-inline-second-region: ok");
console.log(built.planHtml);
