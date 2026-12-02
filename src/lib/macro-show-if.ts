import type { MacroAnswerMap, MacroAnswerValue, MacroQuestion } from "@/lib/macro-templates";

/**
 * Optional rule on a macro question: show it only when an earlier question
 * in the same macro is answered with one of these option labels.
 * Saved on the question inside the macro library (workspace_kv), not in
 * the browser alone. Missing means the question always shows.
 */
export interface MacroShowIf {
  questionId: string;
  answers: string[];
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function questionsHaveShowIf(questions: readonly Pick<MacroQuestion, "showIf">[]): boolean {
  return questions.some((question) => (question.showIf?.answers.length ?? 0) > 0);
}

/**
 * Option text used for tying, plus a copy without trailing punctuation
 * so "was seen at an emergency/urgent care Adventist" still matches
 * an option that ends with a comma.
 */
function optionMatchStems(option: string): string[] {
  const trimmed = option.trim();
  if (!trimmed) return [];
  const stripped = trimmed.replace(/[\s,.;:!?]+$/g, "");
  return stripped && stripped !== trimmed ? [trimmed, stripped] : [trimmed];
}

/**
 * True when `text` is the option, starts with it, or contains it.
 * A match must land on a non-letter boundary so "Yes" does not
 * latch onto "Yesterday".
 */
export function textMatchesMacroOption(text: string, option: string): boolean {
  const haystack = text.trim();
  if (!haystack) return false;
  for (const stem of optionMatchStems(option)) {
    if (haystack === stem) return true;
    let from = 0;
    while (from <= haystack.length - stem.length) {
      const index = haystack.indexOf(stem, from);
      if (index < 0) break;
      const beforeOk = index === 0 || !/[A-Za-z0-9]/.test(haystack[index - 1]);
      const afterOk =
        index + stem.length === haystack.length || !/[A-Za-z0-9]/.test(haystack[index + stem.length]);
      if (beforeOk && afterOk) return true;
      from = index + 1;
    }
  }
  return false;
}

/**
 * Which option an Other / edit answer is still tied to. Exact or
 * longest start/contains match wins, so typing a hospital name after
 * "was seen at an emergency/urgent care," keeps that option. Empty
 * text is tied to nothing.
 */
export function macroAnswerTiedOption(
  value: MacroAnswerValue | undefined,
  options: readonly string[],
): string | undefined {
  const picks = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? [value]
      : [];
  const pool = options.map((option) => option.trim()).filter((option) => option.length > 0);
  const ranked = [...pool].sort((left, right) => right.length - left.length);
  for (const pick of picks) {
    const text = pick.trim();
    if (!text) continue;
    const exact = pool.find((option) => option === text);
    if (exact) return exact;
    const tied = ranked.find((option) => textMatchesMacroOption(text, option));
    if (tied) return tied;
  }
  return undefined;
}

/**
 * True when the stored answer is still one of the rule's option labels,
 * including an Other / edit that starts with or contains a label.
 * When `options` is passed (the parent question's options), the answer
 * is tied to the longest matching option first, then checked against
 * the rule, so "was not seen..." is not treated as "was seen...".
 */
export function answerMatchesShowIf(
  value: MacroAnswerValue | undefined,
  expected: readonly string[],
  options?: readonly string[],
): boolean {
  const wanted = new Set(expected.map((entry) => entry.trim()).filter((entry) => entry.length > 0));
  if (!wanted.size) return false;
  const pool = (options?.length ? options : expected)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const picks = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return picks.some((pick) => {
    const text = pick.trim();
    if (!text) return false;
    if (wanted.has(text)) return true;
    const tied = macroAnswerTiedOption(text, pool);
    if (tied) return wanted.has(tied);
    return [...wanted].some((label) => textMatchesMacroOption(text, label));
  });
}

/**
 * A question with no rule is always visible. A question whose parent is
 * hidden is hidden too (chains). A rule that points at a missing or later
 * question is ignored so older macros keep showing every question.
 * `seen` stops a circular rule from looping; that question stays hidden.
 */
export function isMacroQuestionVisible(
  question: MacroQuestion,
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
  seen?: ReadonlySet<string>,
): boolean {
  const rule = question.showIf;
  if (!rule || !rule.questionId || rule.answers.length === 0) return true;
  const selfIndex = questions.findIndex((entry) => entry.id === question.id);
  const parentIndex = questions.findIndex((entry) => entry.id === rule.questionId);
  if (selfIndex < 0 || parentIndex < 0 || parentIndex >= selfIndex) return true;
  if (seen?.has(question.id)) return false;
  const parent = questions[parentIndex];
  const nextSeen = new Set(seen);
  nextSeen.add(question.id);
  if (!isMacroQuestionVisible(parent, questions, answers, nextSeen)) return false;
  return answerMatchesShowIf(answers[parent.id], rule.answers, parent.options);
}

export function visibleMacroQuestions(
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
): MacroQuestion[] {
  return questions.filter((question) => isMacroQuestionVisible(question, questions, answers));
}

/** Hidden questions contribute an empty answer so their text is not inserted. */
export function answersOmittingHidden(
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
): MacroAnswerMap {
  if (!questionsHaveShowIf(questions)) return answers;
  let changed = false;
  const next: MacroAnswerMap = { ...answers };
  for (const question of questions) {
    if (isMacroQuestionVisible(question, questions, answers)) continue;
    if (next[question.id] !== "") {
      next[question.id] = "";
      changed = true;
    }
  }
  return changed ? next : answers;
}

/**
 * Drop [[questionId]] tokens for hidden questions. The original template
 * is returned unchanged when nothing is hidden, so macros without rules
 * render exactly as before.
 */
export function templateOmittingHidden(
  template: string,
  questions: readonly MacroQuestion[],
  answers: MacroAnswerMap,
): string {
  if (!questionsHaveShowIf(questions)) return template;
  let next = template;
  for (const question of questions) {
    if (isMacroQuestionVisible(question, questions, answers)) continue;
    next = omitHiddenMacroToken(next, question.id);
  }
  if (next === template) return template;
  return tidyOmittedMacroTemplate(next);
}

/**
 * Remove a hidden [[token]] and the short lead-in that only exists to
 * introduce it ("They", "Medications were", "Taken by ambulance:").
 * Stops at the previous token, auto-field, tag, or sentence end so the
 * rest of the paragraph is left alone. A leftover period after that
 * lead-in is removed too.
 */
function omitHiddenMacroToken(template: string, questionId: string): string {
  const token = new RegExp(`\\[\\[\\s*${escapeRegExp(questionId)}\\s*\\]\\]`, "g");
  let out = "";
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(template))) {
    const tokenStart = match.index;
    const tokenEnd = tokenStart + match[0].length;
    const prefixStart = hiddenTokenPrefixStart(template, last, tokenStart);
    const beforePrefix = prefixStart > 0 ? template[prefixStart - 1] : "";
    const startedAfterBreak = prefixStart === 0 || /[.!?>]/.test(beforePrefix);
    let end = tokenEnd;
    const trailing = template.slice(tokenEnd).match(/^\s*\./);
    if (trailing && startedAfterBreak) {
      end = tokenEnd + trailing[0].length;
    }
    out += template.slice(last, prefixStart);
    last = end;
  }
  return out + template.slice(last);
}

/** First character of a short word prefix immediately before a hidden token. */
function hiddenTokenPrefixStart(template: string, floor: number, tokenStart: number): number {
  const gap = template.slice(floor, tokenStart);
  const markers = ["]]", "}}", ">", ".", "!", "?"];
  let cut = -1;
  for (const marker of markers) {
    const at = gap.lastIndexOf(marker);
    if (at > cut) cut = at + marker.length - 1;
  }
  const lead = gap.slice(cut + 1);
  if (lead.length > 80) return tokenStart;
  if (!/^\s*(?:[A-Za-z0-9'’&/:,-]+(?:\s+[A-Za-z0-9'’&/:,-]+)*:?\s*)?$/.test(lead)) {
    return tokenStart;
  }
  return floor + cut + 1;
}

/** Remove the empty blocks left behind when a hidden token was the whole line. */
export function tidyOmittedMacroTemplate(value: string): string {
  return value
    .replace(/<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, "")
    .replace(/<div>(?:\s|&nbsp;|<br\s*\/?>)*<\/div>/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

function withoutShowIf(question: MacroQuestion): MacroQuestion {
  if (!question.showIf) return question;
  const rest = { ...question };
  delete rest.showIf;
  return rest;
}

/**
 * Keep a rule only when it points at an earlier question and names one
 * or more of that question's current options. A rule cannot point forward
 * or at itself, so a circle cannot be saved. Anything else is removed and
 * the question always shows.
 */
export function sanitizeMacroShowIf(questions: MacroQuestion[]): MacroQuestion[] {
  const firstIndex = new Map<string, number>();
  questions.forEach((question, index) => {
    if (!firstIndex.has(question.id)) firstIndex.set(question.id, index);
  });
  return questions.map((question, index) => {
    const rule = question.showIf;
    if (!rule) return question;
    if (firstIndex.get(question.id) !== index) return withoutShowIf(question);
    const parentIndex = firstIndex.get(rule.questionId);
    if (parentIndex === undefined || parentIndex >= index) return withoutShowIf(question);
    const parent = questions[parentIndex];
    const allowed = new Set(parent.options.map((option) => option.trim()).filter((option) => option.length > 0));
    const answers: string[] = [];
    const seenAnswers = new Set<string>();
    for (const answer of rule.answers) {
      const trimmed = answer.trim();
      if (!trimmed || !allowed.has(trimmed) || seenAnswers.has(trimmed)) continue;
      seenAnswers.add(trimmed);
      answers.push(trimmed);
    }
    if (!answers.length) return withoutShowIf(question);
    const sameAnswers =
      rule.answers.length === answers.length && rule.answers.every((answer, answerIndex) => answer === answers[answerIndex]);
    if (sameAnswers && rule.questionId === question.showIf?.questionId) return question;
    return { ...question, showIf: { questionId: parent.id, answers } };
  });
}

/** Read a show-if block off raw JSON. Invalid shapes are dropped. */
export function readMacroShowIf(value: unknown): MacroShowIf | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const questionId = typeof row.questionId === "string" ? row.questionId.trim() : "";
  if (!questionId) return undefined;
  if (!Array.isArray(row.answers)) return undefined;
  const answers: string[] = [];
  const seen = new Set<string>();
  for (const answer of row.answers) {
    if (typeof answer !== "string") continue;
    const trimmed = answer.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    answers.push(trimmed);
  }
  if (!answers.length) return undefined;
  return { questionId, answers };
}

const EMERGENCY_VISIT_LABEL = /seen at (?:an )?emergency\s*\/\s*urgent care/i;
const AMBULANCE_LABEL = /taken by ambulance/i;
const MEDICATIONS_LABEL = /medications prescribed/i;

function isEmergencyVisitQuestion(question: MacroQuestion): boolean {
  return (
    EMERGENCY_VISIT_LABEL.test(question.label) ||
    /seen_urgent_care|seen_at_an_emergency/i.test(question.id)
  );
}

function isAmbulanceQuestion(question: MacroQuestion): boolean {
  return AMBULANCE_LABEL.test(question.label) || /(?:^|_)(?:taken_)?ambulance$/i.test(question.id);
}

function isMedicationsQuestion(question: MacroQuestion): boolean {
  return MEDICATIONS_LABEL.test(question.label) || /medications_prescribed/i.test(question.id);
}

/**
 * Options that mean the patient was seen at emergency or urgent care.
 * "was not seen" is excluded. A plain Yes counts when the question is Yes/No.
 */
export function emergencyVisitSeenAnswers(question: Pick<MacroQuestion, "options">): string[] {
  const options = question.options.map((option) => option.trim()).filter((option) => option.length > 0);
  const hasYes = options.some((option) => /^yes$/i.test(option));
  const hasNo = options.some((option) => /^no$/i.test(option));
  const seen: string[] = [];
  const used = new Set<string>();
  for (const option of options) {
    if (used.has(option)) continue;
    const notSeen = /\bnot\s+seen\b/i.test(option);
    const wasSeen = /\b(?:was|were)\s+seen\b/i.test(option);
    if (wasSeen && !notSeen) {
      used.add(option);
      seen.push(option);
      continue;
    }
    if (hasYes && hasNo && /^yes$/i.test(option)) {
      used.add(option);
      seen.push(option);
    }
  }
  return seen;
}

/**
 * Show ambulance and medications questions only when an earlier
 * emergency/urgent care question is answered with a "was seen" option
 * (or Yes). Existing show-if rules are left alone. Option text is not
 * rewritten. Questions with no matching "was seen" option stay as they are.
 */
export function applyEmergencyVisitShowIf(questions: MacroQuestion[]): MacroQuestion[] {
  const erIndex = questions.findIndex(isEmergencyVisitQuestion);
  if (erIndex < 0) return questions;
  const er = questions[erIndex];
  const answers = emergencyVisitSeenAnswers(er);
  if (!answers.length) return questions;
  let changed = false;
  const next = questions.map((question, index) => {
    if (index <= erIndex) return question;
    if (question.showIf) return question;
    if (!isAmbulanceQuestion(question) && !isMedicationsQuestion(question)) return question;
    changed = true;
    return { ...question, showIf: { questionId: er.id, answers: [...answers] } };
  });
  return changed ? next : questions;
}

/** Apply the emergency-visit rule on every macro. Unchanged libraries are returned as-is. */
export function mergeEmergencyVisitShowIf<T extends { templates: Array<{ questions: MacroQuestion[] }> }>(
  library: T,
): T {
  let changed = false;
  const templates = library.templates.map((template) => {
    const questions = applyEmergencyVisitShowIf(template.questions);
    if (questions === template.questions) return template;
    changed = true;
    return { ...template, questions };
  });
  return changed ? { ...library, templates } : library;
}
