/**
 * Pure edits for one narrative report template. The Template Creator keeps a
 * working copy, changes it with these, and writes it back only on Save.
 */
import { RECOMMEND_DECOMPRESSION_TOKEN } from "@/lib/narrative-inputs";
import {
  createPromptTokenFromLabel,
  type NarrativePromptInput,
  type NarrativePromptShowWhen,
  type NarrativeReportPrompt,
  type NarrativeReportTemplate,
} from "@/lib/report-templates";

export type PromptPatch = Partial<Pick<NarrativeReportPrompt, "label" | "required" | "options" | "input">> & {
  showWhen?: NarrativePromptShowWhen | null;
};

export function addPromptToTemplate(
  template: NarrativeReportTemplate,
  labelDraft: string,
  options: string[],
  required: boolean,
  input?: NarrativePromptInput,
  id = `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): NarrativeReportTemplate {
  const label = labelDraft.trim();
  if (!label) return template;
  const tokenBase = createPromptTokenFromLabel(label);
  const used = new Set(template.prompts.map((entry) => entry.token));
  let token = tokenBase;
  for (let sequence = 2; used.has(token); sequence += 1) token = `${tokenBase}_${sequence}`;
  const prompt: NarrativeReportPrompt = {
    id,
    label,
    token,
    options: input === "yesno" && options.length === 0 ? ["Yes", "No"] : options,
    required,
    ...(input ? { input } : {}),
  };
  return { ...template, prompts: [...template.prompts, prompt] };
}

export function updatePromptInTemplate(
  template: NarrativeReportTemplate,
  promptId: string,
  patch: PromptPatch,
): NarrativeReportTemplate {
  const prior = template.prompts.find((prompt) => prompt.id === promptId);
  const nextOptions = patch.options ?? prior?.options ?? [];
  // A renamed choice follows into any "Show Only If" that points at it.
  const renames = new Map<string, string>();
  if (patch.options && prior && prior.options.length === patch.options.length) {
    prior.options.forEach((old, index) => {
      const next = patch.options?.[index];
      if (old && next && old !== next) renames.set(old, next);
    });
  }
  return {
    ...template,
    prompts: template.prompts.map((prompt) => {
      if (prompt.id === promptId) {
        const next: NarrativeReportPrompt = {
          ...prompt,
          label: patch.label === undefined ? prompt.label : patch.label,
          required: patch.required === undefined ? prompt.required : patch.required,
          options: patch.options === undefined ? prompt.options : patch.options,
        };
        if (patch.input) next.input = patch.input;
        if (patch.showWhen === null) delete next.showWhen;
        else if (patch.showWhen) next.showWhen = patch.showWhen;
        return next;
      }
      if (!patch.options || prompt.showWhen?.promptId !== promptId) return prompt;
      const answers = prompt.showWhen.answers
        .map((answer) => renames.get(answer) ?? answer)
        .filter((answer) => nextOptions.includes(answer));
      if (!answers.length) {
        const rest = { ...prompt };
        delete rest.showWhen;
        return rest;
      }
      return { ...prompt, showWhen: { promptId, answers } };
    }),
  };
}

export function movePromptInTemplate(
  template: NarrativeReportTemplate,
  promptId: string,
  direction: -1 | 1,
): NarrativeReportTemplate {
  const index = template.prompts.findIndex((prompt) => prompt.id === promptId);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= template.prompts.length) return template;
  const prompts = [...template.prompts];
  const [row] = prompts.splice(index, 1);
  prompts.splice(nextIndex, 0, row);
  return { ...template, prompts };
}

export function removePromptFromTemplate(
  template: NarrativeReportTemplate,
  promptId: string,
): NarrativeReportTemplate {
  const removed = template.prompts.find((prompt) => prompt.id === promptId);
  // Remember a removed default question so it is not added back on the next load.
  const skipped =
    removed?.token === RECOMMEND_DECOMPRESSION_TOKEN
      ? Array.from(new Set([...(template.skippedDefaultTokens ?? []), removed.token]))
      : template.skippedDefaultTokens;
  return {
    ...template,
    ...(skipped?.length ? { skippedDefaultTokens: skipped } : {}),
    prompts: template.prompts
      .filter((prompt) => prompt.id !== promptId)
      .map((prompt) => {
        if (prompt.showWhen?.promptId !== promptId) return prompt;
        const rest = { ...prompt };
        delete rest.showWhen;
        return rest;
      }),
  };
}

export function isTemplateNameTaken(
  templates: ReadonlyArray<NarrativeReportTemplate>,
  name: string,
  exceptId?: string,
) {
  const wanted = name.trim().toLowerCase();
  return templates.some((entry) => entry.id !== exceptId && entry.name.trim().toLowerCase() === wanted);
}

/** Full copy under a new id and name. Question ids are per template, so they carry over. */
export function copyTemplate(
  source: NarrativeReportTemplate,
  id: string,
  name: string,
): NarrativeReportTemplate {
  return { ...structuredClone(source), id, name: name.trim() };
}

export function sameTemplate(left: NarrativeReportTemplate, right: NarrativeReportTemplate) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Field and rule tokens a template body uses, in first-seen order. */
export function scanTemplateBody(body: string): { fields: string[]; rules: string[] } {
  const fields = new Set<string>();
  const rules = new Set<string>();
  for (const match of body.matchAll(/\{\{\s*(#if\s+)?([A-Za-z0-9_]+)\s*\}\}/g)) {
    const token = match[2].toUpperCase();
    if (match[1]) rules.add(token);
    else if (token !== "ELSE") fields.add(token);
  }
  return { fields: [...fields], rules: [...rules] };
}

function textToTemplateHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

/**
 * HTML for an If / Else block. A blank Otherwise writes a plain {{#if}} block.
 * `showHtml` keeps the formatting of highlighted text that was not retyped.
 */
export function buildRuleHtml(input: {
  token: string;
  show: string;
  otherwise: string;
  showHtml?: string;
}): string {
  const show = input.showHtml ?? textToTemplateHtml(input.show);
  const otherwise = input.otherwise.trim() ? `{{else}}${textToTemplateHtml(input.otherwise)}` : "";
  return `{{#if ${input.token.toUpperCase()}}}${show}${otherwise}{{/if}}`;
}
