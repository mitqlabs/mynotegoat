import assert from "node:assert/strict";
import fixtures from "./fixtures/mike-musculature-macros.json";
import kneeFixture from "./fixtures/mike-knee-macro.json";
import { applyDropBlankFindings, builtInDropBlank, effectiveDropBlank, macroHasDropBlank, rebuildDropBlankInHtml } from "../../src/lib/macro-drop-blank";
import {
  getDefaultMacroLibrary,
  macroInsertParts,
  normalizeMacroLibrary,
  renderMacroPromptSpan,
  renderMacroTemplate,
  renderMacroTemplateWithPromptSpans,
  formatMacroAnswerValue,
  type MacroAnswerMap,
  type MacroQuestion,
} from "../../src/lib/macro-templates";

// Real Cervical, Thoracic, Lumbar, Shoulder, Upper and Lower Extremity macro
// layouts, read (read-only) from the office's macro library.
type Fixture = { id: string; body: string; questions: MacroQuestion[] };
const macros = fixtures as unknown as Record<string, Fixture>;

const plain = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:blockquote|p|div)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

function blankAnswers(macro: Fixture): MacroAnswerMap {
  const out: MacroAnswerMap = {};
  for (const q of macro.questions) out[q.id] = q.multiSelect ? [] : "";
  return out;
}

function build(name: string, picks: MacroAnswerMap, dropBlank: boolean) {
  const macro = macros[name];
  const answers = { ...blankAnswers(macro), ...picks };
  const parts = macroInsertParts(macro.body, macro.questions, answers, { dropBlank });
  return renderMacroTemplate(parts.template, parts.answers, {});
}

/** The Musculature sentence(s) as plain text, or "" when there are none. */
function musculature(html: string): string {
  const text = plain(html);
  const at = text.search(/Palpation of the [a-z ]*musculature/);
  return at < 0 ? "" : text.slice(at).trim();
}

const cerv = { t: "cervical_muscle_tenderness", p: "cervical_muscle_trigger_points", s: "cervical_muscle_spasms" };

// --- the agreed examples -------------------------------------------------
{
  const html = build("Shoulder", { which_shoulder: "left", shoulder_trigger_points: ["supraspinatus"] }, true);
  assert.equal(
    musculature(html),
    "Palpation of the left shoulder musculature revealed trigger points in the supraspinatus muscles.",
  );
}
{
  const html = build(
    "Cervical",
    { [cerv.p]: ["cervical paraspinal"], [cerv.s]: ["cervical paraspinal"] },
    true,
  );
  assert.equal(
    musculature(html),
    "Palpation of the cervical musculature revealed trigger points in the cervical paraspinal muscles. Spasms were felt in the cervical paraspinal muscles.",
  );
}

// --- every combination, every region -------------------------------------
const regions: Array<{ name: string; word: string; ids: [string, string, string]; fixed: MacroAnswerMap; lead: string }> = [
  { name: "Cervical", word: "cervical", ids: [cerv.t, cerv.p, cerv.s], fixed: {}, lead: "Palpation of the cervical musculature revealed" },
  {
    name: "Thoracic",
    word: "thoracic",
    ids: ["thoracic_muscle_tenderness", "thoracic_muscle_trigger_points", "thoracic_muscle_spasms"],
    fixed: {},
    lead: "Palpation of the thoracic musculature revealed",
  },
  {
    name: "Lumbar",
    word: "lumbar",
    ids: ["lumbar_muscle_tenderness", "lumbar_muscle_trigger_points", "lumbar_muscle_spasms"],
    fixed: {},
    lead: "Palpation of the lumbar musculature revealed",
  },
  {
    name: "Shoulder",
    word: "shoulder",
    ids: ["shoulder_tenderness", "shoulder_trigger_points", "shoulder_spasms"],
    fixed: { which_shoulder: "right" },
    lead: "Palpation of the right shoulder musculature revealed",
  },
  {
    name: "Upper Extremity",
    word: "upper extremity",
    ids: ["upper_extremity_tenderness", "upper_extremity_trigger_points", "upper_extremity_spasms"],
    fixed: { which_upper_extremity: "left" },
    lead: "Palpation of the left upper extremity musculature revealed",
  },
  {
    name: "Lower Extremity",
    word: "lower extremity",
    ids: ["lower_extremity_tenderness", "lower_extremity_trigger_points", "lower_extremity_spasms"],
    fixed: { which_lower_extremity: "right" },
    lead: "Palpation of the right lower extremity musculature revealed",
  },
];

for (const region of regions) {
  const muscle = "gluteus medius";
  const full = [
    (v: string) => `tenderness of the ${v} muscles.`,
    (v: string) => `Trigger points were identified in the ${v} muscles.`,
    (v: string) => `Spasms were felt in the ${v} muscles.`,
  ];
  const short = [
    (v: string) => `tenderness of the ${v} muscles.`,
    (v: string) => `trigger points in the ${v} muscles.`,
    (v: string) => `spasms in the ${v} muscles.`,
  ];
  for (let mask = 0; mask < 8; mask += 1) {
    const picks: MacroAnswerMap = { ...region.fixed };
    const kept: number[] = [];
    region.ids.forEach((id, i) => {
      if (mask & (1 << i)) {
        picks[id] = [muscle];
        kept.push(i);
      }
    });
    const on = build(region.name, picks, true);
    const off = build(region.name, picks, false);
    const label = `${region.name} mask ${mask}`;
    if (!kept.length) {
      assert.equal(musculature(on), "", `${label}: whole line dropped`);
      assert.ok(/Musculature/.test(plain(on)), `${label}: heading stays`);
      assert.ok(/Musculature[\s\S]*Resolved\./.test(plain(on)), `${label}: writes Resolved. under heading`);
      assert.ok(on.includes('data-drop-blank-caret="1"'), `${label}: caret marker after the heading`);
      assert.ok(!/\[\[/.test(on), `${label}: no token left`);
      assert.ok(plain(on).includes("Abrasions"), `${label}: the rest of the macro stays`);
      continue;
    }
    const sentence = kept
      .map((i, n) => (n === 0 ? short[i](muscle) : full[i](muscle)))
      .join(" ");
    assert.equal(musculature(on), `${region.lead} ${sentence}`, label);
    // Nothing else in the macro changes: remove the Musculature sentences from
    // both and the rest must match.
    const strip = (html: string) => plain(html).split(/Palpation of the [a-z ]*musculature/)[0];
    assert.equal(strip(on), strip(off), `${label}: text before the sentence is the same`);
    // All three filled in: byte-identical to the setting being off.
    if (mask === 7) assert.equal(on, off, `${label}: all filled is unchanged`);
  }
}

// --- layout details (real HTML) -------------------------------------------
{
  // Cervical all blank: the sentences go, the heading (own block) and the empty
  // line under it stay, with the caret marker on that line.
  const html = build("Cervical", {}, true);
  assert.ok(html.includes('<span style="font-weight: bolder;"><u>Musculature</u></span></blockquote><blockquote>Resolved.<span data-drop-blank-caret="1"></span></blockquote>'), html.slice(-300));
  assert.ok(!html.includes("Palpation of the cervical musculature"));
  // Shoulder all blank: heading shares the block with the sentences. The heading
  // stays bold + underlined; its <br> moves after the formatting so the next
  // line (where the caret goes) is plain.
  const sh = build("Shoulder", { which_shoulder: "left" }, true);
  assert.ok(sh.includes('<strong><u>Musculature</u></strong><br>Resolved.<span data-drop-blank-caret="1"></span></blockquote>'), sh.slice(-300));
  assert.ok(!sh.includes("shoulder musculature revealed"));
  assert.ok(sh.includes("<blockquote>&nbsp;</blockquote><blockquote><strong><u>Musculature"), "spacer before the heading stays");
  // Lower Extremity all blank: heading and its <br> stay, the exam line stays.
  const le = build("Lower Extremity", { which_lower_extremity: "left" }, true);
  assert.ok(le.includes(`<strong><u>Musculature</u></strong><br>Resolved.<span data-drop-blank-caret="1"></span>`), le);
  assert.ok(le.includes("Bruising: Unremarkable"), le);
  // Underlined chip keeps its underline when it moves up.
  const lu = build("Lower Extremity", { which_lower_extremity: "left", lower_extremity_spasms: ["hamstrings"] }, true);
  assert.ok(lu.includes("revealed spasms in the&nbsp;<u>hamstrings</u>&nbsp;muscles."), lu);
}

// --- setting off / no rule -> exact same text as before -------------------
for (const name of Object.keys(macros)) {
  const macro = macros[name];
  const answers = { ...blankAnswers(macro) };
  const off = macroInsertParts(macro.body, macro.questions, answers);
  assert.equal(off.template, macro.body, `${name}: off leaves the body alone`);
  assert.equal(
    macroInsertParts(macro.body, macro.questions, answers, { dropBlank: false }).template,
    macro.body,
  );
}
{
  // A macro with no Musculature sentence is untouched even with the setting on.
  const lib = getDefaultMacroLibrary();
  for (const t of lib.templates) {
    assert.equal(macroInsertParts(t.body, t.questions, {}, { dropBlank: true }).template, t.body);
  }
}

// --- built-in defaults and overrides --------------------------------------
{
  const cervical = macros.Cervical;
  const q = cervical.questions.find((x) => x.id === cerv.p)!;
  assert.deepEqual(effectiveDropBlank(q, cervical.body), { drop: true, short: "trigger points in the ___ muscles" });
  assert.deepEqual(builtInDropBlank(cervical.body, cerv.t), { drop: true, short: "tenderness of the ___ muscles" });
  assert.deepEqual(builtInDropBlank(cervical.body, cerv.s), { drop: true, short: "spasms in the ___ muscles" });
  assert.equal(builtInDropBlank(cervical.body, "foraminal_compression"), null);
  assert.ok(macroHasDropBlank(cervical.body, cervical.questions));
  // The fixture macros carry no saved drop fields: the defaults come from code.
  for (const m of Object.values(macros)) {
    for (const x of m.questions) {
      assert.equal(x.dropIfBlank, undefined);
      assert.equal(x.shortVersion, undefined);
    }
  }
  // Override: Drop if blank turned off on Trigger Points keeps its chip (Spasms still drops).
  const off = cervical.questions.map((x) => (x.id === cerv.p ? { ...x, dropIfBlank: false } : x));
  const offAnswers = { ...blankAnswers(cervical), [cerv.t]: ["suboccipital"] };
  const html = renderMacroTemplate(applyDropBlankFindings(cervical.body, off, offAnswers), offAnswers, {});
  assert.equal(
    musculature(html),
    "Palpation of the cervical musculature revealed tenderness of the suboccipital muscles. Trigger points were identified in the muscles.",
  );
  // Override: custom short wording.
  const custom = cervical.questions.map((x) =>
    x.id === cerv.s ? { ...x, shortVersion: "muscle spasms of the ___" } : x,
  );
  const customAnswers = { ...blankAnswers(cervical), [cerv.s]: ["levator scapulae"] };
  const html2 = renderMacroTemplate(applyDropBlankFindings(cervical.body, custom, customAnswers), customAnswers, {});
  assert.equal(
    musculature(html2),
    "Palpation of the cervical musculature revealed muscle spasms of the levator scapulae.",
  );
}

// --- typed (Other / edit) values and multi picks count as filled ---------
{
  const html = build("Cervical", { [cerv.t]: ["suboccipital", "levator scapulae"], [cerv.p]: "tender band at C3" }, true);
  assert.equal(
    musculature(html),
    "Palpation of the cervical musculature revealed tenderness of the suboccipital and levator scapulae muscles. Trigger points were identified in the tender band at C3 muscles.",
  );
  // Whitespace-only counts as blank.
  const blank = build("Cervical", { [cerv.t]: ["  "], [cerv.s]: ["  "] }, true);
  assert.equal(musculature(blank), "");
}

// --- re-edit: the same body and new answers rebuild the same way ----------
{
  const macro = macros.Cervical;
  const first = macroInsertParts(macro.body, macro.questions, { ...blankAnswers(macro), [cerv.s]: ["suboccipital"] }, { dropBlank: true });
  const again = macroInsertParts(macro.body, macro.questions, { ...blankAnswers(macro), [cerv.t]: ["suboccipital"], [cerv.s]: ["suboccipital"] }, { dropBlank: true });
  const spans = (t: string) => renderMacroTemplateWithPromptSpans(t, {}, {}, "run1");
  assert.ok(plain(spans(first.template)).includes("revealed spasms in the"));
  assert.ok(plain(spans(again.template)).includes("revealed tenderness of the"));
  assert.ok(plain(spans(again.template)).includes("Spasms were felt in the"));
  // Pills carry the question id, so a pill edit still finds its question.
  assert.ok(spans(again.template).includes('data-prompt-id="cervical_muscle_tenderness"'));
}

// --- the setting: off by default, saved with the macro library ------------
{
  assert.equal(getDefaultMacroLibrary().saltDefaults.dropBlankFindings, false);
  assert.equal(normalizeMacroLibrary({}).saltDefaults.dropBlankFindings, false);
  const lib = getDefaultMacroLibrary();
  const on = normalizeMacroLibrary({ ...lib, saltDefaults: { ...lib.saltDefaults, dropBlankFindings: true } });
  assert.equal(on.saltDefaults.dropBlankFindings, true);
  // A saved library from before this setting existed loads as off.
  const legacy = { ...lib, saltDefaults: { enabled: true, sections: lib.saltDefaults.sections } };
  assert.equal(normalizeMacroLibrary(legacy).saltDefaults.dropBlankFindings, false);
  // Saved overrides survive normalize; absent ones stay absent.
  const withOverride = normalizeMacroLibrary({
    ...lib,
    templates: [
      {
        id: "m1",
        section: "objective",
        buttonName: "X",
        body: "[[a]]",
        active: true,
        questions: [
          { id: "a", label: "A", options: [], dropIfBlank: true, shortVersion: "hello ___" },
          { id: "b", label: "B", options: [] },
        ],
      },
    ],
  });
  const [qa, qb] = withOverride.templates[0].questions;
  assert.equal(qa.dropIfBlank, true);
  assert.equal(qa.shortVersion, "hello ___");
  assert.equal("dropIfBlank" in qb, false);
  assert.equal("shortVersion" in qb, false);
}


// --- re-edit in a saved note: copied notes and notes saved before the setting ---
{
  const run = "emr-copied-1";
  const pillOf = (macro: Fixture, answers: MacroAnswerMap) => (id: string) =>
    renderMacroPromptSpan(run, id, formatMacroAnswerValue(answers[id]));
  const rebuild = (name: string, html: string, picks: MacroAnswerMap) => {
    const macro = macros[name];
    const answers = { ...blankAnswers(macro), ...picks };
    return rebuildDropBlankInHtml(html, run, macro.body, macro.questions, answers, pillOf(macro, answers));
  };
  const pill = (id: string, value: string) => renderMacroPromptSpan(run, id, value);
  const shoulderLine = (t: string, p: string, sp: string) =>
    `<blockquote><strong><u>Musculature<br></u></strong>Palpation of the&nbsp;${pill("which_shoulder", "right")}&nbsp;shoulder musculature revealed tenderness of the&nbsp;${pill("shoulder_tenderness", t)}&nbsp;muscles. Trigger points were identified in the&nbsp;${pill("shoulder_trigger_points", p)}&nbsp;muscles. Spasms were felt in the&nbsp;${pill("shoulder_spasms", sp)}&nbsp;muscles.</blockquote>`;
  // The editor rewrote this note, so the saved macro text is not found verbatim:
  // other macro blocks and a different tag layout sit around the line.
  const around = (line: string) =>
    `<p>Other text</p><blockquote><strong><u>Shoulder Range of Motion</u></strong></blockquote><blockquote>&nbsp;</blockquote>${line}<blockquote><strong><u>Knee Exam-</u></strong></blockquote>`;

  // Mike's case: Tenderness unchecked in a copied note -> its sentence goes, the next one moves up.
  const copied = around(shoulderLine("deltoid", "supraspinatus", "supraspinatus"));
  const out = rebuild("Shoulder", copied, { which_shoulder: "right", shoulder_trigger_points: ["supraspinatus"], shoulder_spasms: ["supraspinatus"] });
  assert.equal(
    plain(out).split("\n").find((l) => l.startsWith("Palpation")),
    "Palpation of the right shoulder musculature revealed trigger points in the supraspinatus muscles. Spasms were felt in the supraspinatus muscles.",
  );
  assert.ok(out.includes('data-prompt-id="shoulder_trigger_points"') && !out.includes('data-prompt-id="shoulder_tenderness"'));
  assert.ok(out.startsWith("<p>Other text</p>") && out.endsWith("<blockquote><strong><u>Knee Exam-</u></strong></blockquote>"));
  // A note saved before the setting: the blank chip is already there ("tenderness of the [ ] muscles.").
  const old = around(shoulderLine("", "supraspinatus", "supraspinatus"));
  const fixed = rebuild("Shoulder", old, { which_shoulder: "right", shoulder_trigger_points: ["supraspinatus"], shoulder_spasms: ["supraspinatus"] });
  assert.equal(fixed, out);
  // Put it back: a left-out finding gets its sentence again, in order, full wording.
  const again = rebuild("Shoulder", out, { which_shoulder: "right", shoulder_tenderness: ["deltoid"], shoulder_trigger_points: ["supraspinatus"], shoulder_spasms: ["supraspinatus"] });
  assert.equal(again, copied);
  // Only Spasms left: short wording; a full line collapses.
  const one = rebuild("Shoulder", copied, { which_shoulder: "right", shoulder_spasms: ["supraspinatus"] });
  assert.ok(plain(one).includes("revealed spasms in the supraspinatus muscles."));
  // Everything blank: the sentences go; the Musculature heading (and the spacer above it) stays.
  const none = rebuild("Shoulder", copied, { which_shoulder: "right" });
  assert.equal(none, `<p>Other text</p><blockquote><strong><u>Shoulder Range of Motion</u></strong></blockquote><blockquote>&nbsp;</blockquote><blockquote><strong><u>Musculature</u></strong><br>Resolved.<span data-drop-blank-caret="1"></span></blockquote><blockquote><strong><u>Knee Exam-</u></strong></blockquote>`);
  // Side chip changes through the same path.
  const left = rebuild("Shoulder", copied, { which_shoulder: "left", shoulder_tenderness: ["deltoid"], shoulder_trigger_points: ["supraspinatus"], shoulder_spasms: ["supraspinatus"] });
  assert.ok(plain(left).includes("Palpation of the left shoulder musculature revealed tenderness of the deltoid"));
  // Another run's line, or a hand-edited sentence, is left alone.
  const other = copied.replace(/emr-copied-1/g, "emr-other");
  assert.equal(rebuild("Shoulder", other, { which_shoulder: "right" }), other);
  const edited = copied.replace("Spasms were felt in", "Spasms were noted in");
  assert.equal(rebuild("Shoulder", edited, { which_shoulder: "right" }), edited);
  // Setting-off style note (no matching group in the macro) is untouched.
  assert.equal(rebuild("Cervical", copied, {}), copied);

  // Cervical (heading in its own block) and the rest of the regions.
  const cervLine = (t: string, p: string, sp: string) =>
    `<blockquote><br></blockquote><blockquote><span style="font-weight: bolder;"><u>Musculature</u></span></blockquote><blockquote>Palpation of the cervical musculature revealed tenderness of the ${pill(cerv.t, t)} muscles. Trigger points were identified in the ${pill(cerv.p, p)} muscles. Spasms were felt in the ${pill(cerv.s, sp)} muscles.</blockquote>`;
  const c = `<p>X</p>${cervLine("suboccipital", "cervical paraspinal", "levator scapulae")}<p>Y</p>`;
  const c2 = rebuild("Cervical", c, { [cerv.p]: ["cervical paraspinal"], [cerv.s]: ["levator scapulae"] });
  assert.ok(plain(c2).includes("Palpation of the cervical musculature revealed trigger points in the cervical paraspinal muscles. Spasms were felt in the levator scapulae muscles."));
  assert.equal(rebuild("Cervical", c, {}), `<p>X</p><blockquote><br></blockquote><blockquote><span style="font-weight: bolder;"><u>Musculature</u></span></blockquote><blockquote>Resolved.<span data-drop-blank-caret="1"></span></blockquote><p>Y</p>`);
  for (const [name, ids, word] of [
    ["Thoracic", ["thoracic_muscle_tenderness", "thoracic_muscle_trigger_points", "thoracic_muscle_spasms"], "thoracic"],
    ["Lumbar", ["lumbar_muscle_tenderness", "lumbar_muscle_trigger_points", "lumbar_muscle_spasms"], "lumbar"],
  ] as const) {
    const line = `<blockquote>Palpation of the ${word} musculature revealed tenderness of the ${pill(ids[0], "x")} muscles. Trigger points were identified in the ${pill(ids[1], "x")} muscles. Spasms were felt in the ${pill(ids[2], "x")} muscles.</blockquote>`;
    const res = rebuild(name, `<p>A</p>${line}`, { [ids[2]]: ["x"] });
    assert.ok(plain(res).includes(`Palpation of the ${word} musculature revealed spasms in the x muscles.`), name);
  }
  // Knee has no finding sentences: inserting and re-editing change nothing.
  const knee = (kneeFixture as unknown as Record<string, Fixture>).Knee;
  assert.equal(macroHasDropBlank(knee.body, knee.questions), false);
  assert.equal(applyDropBlankFindings(knee.body, knee.questions, blankAnswers(knee)), knee.body);
  const kneeHtml = renderMacroTemplateWithPromptSpans(knee.body, { ...blankAnswers(knee), which_knee: "right" }, {}, run);
  assert.equal(
    rebuildDropBlankInHtml(kneeHtml, run, knee.body, knee.questions, { ...blankAnswers(knee), which_knee: "right" }, () => "X"),
    kneeHtml,
  );
}

console.log("macro-drop-blank tests passed");
