import assert from "node:assert/strict";
import fixtures from "./fixtures/mike-musculature-macros.json";
import { applyDropBlankFindings, builtInDropBlank, effectiveDropBlank, macroHasDropBlank } from "../../src/lib/macro-drop-blank";
import {
  getDefaultMacroLibrary,
  macroInsertParts,
  normalizeMacroLibrary,
  renderMacroTemplate,
  renderMacroTemplateWithPromptSpans,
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
      assert.ok(!/musculature/i.test(plain(on)), `${label}: heading dropped too`);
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
  // Cervical all blank: the heading, its blank spacer and the sentence block are all gone.
  const html = build("Cervical", {}, true);
  assert.ok(!html.includes("Musculature"));
  assert.ok(html.trimEnd().endsWith("encroachment.&nbsp;</blockquote></blockquote></blockquote></blockquote>"), html.slice(-200));
  // Shoulder all blank: heading shares the line with the sentence; both go.
  const sh = build("Shoulder", { which_shoulder: "left" }, true);
  assert.ok(!sh.includes("Musculature"));
  assert.ok(!sh.includes("shoulder musculature"));
  assert.ok(!sh.includes("<blockquote>&nbsp;</blockquote></blockquote>"), "spacer before the heading is gone");
  // Lower Extremity all blank: heading and its <br> go, the exam line stays.
  const le = build("Lower Extremity", { which_lower_extremity: "left" }, true);
  assert.ok(!le.includes("Musculature"));
  assert.ok(le.includes("Bruising: Unremarkable</blockquote>"), le);
  // Underlined chip keeps its underline when it moves up.
  const lu = build("Lower Extremity", { which_lower_extremity: "left", lower_extremity_spasms: ["hamstrings"] }, true);
  assert.ok(lu.includes("revealed spasms in the <u>hamstrings</u> muscles."), lu);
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

console.log("macro-drop-blank tests passed");
