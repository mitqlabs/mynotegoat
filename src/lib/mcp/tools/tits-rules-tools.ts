/**
 * goat_get_tits_rules: which rule governs a behaviour, where its code is, and
 * how often it has fired. Read-only; no patient data.
 */
import { z } from "zod";
import { TITS_DROPPED_DOC_RULES, TITS_RULES } from "@/lib/mcp/tits-rules-registry";
import type { ToolDef, ToolResult } from "@/lib/mcp/tools/shared";

export const getTitsRulesTool: ToolDef = {
  name: "goat_get_tits_rules",
  title: "T.I.T.S. Rules and Usage",
  logTitle: "Looked up T.I.T.S. rules",
  kind: "read",
  area: null,
  description:
    "Read-only. The master rules list with permanent IDs (CARD-01, ROM-02, TREAT-06 ...), which layer enforces each, the code that enforces it, and how often it has fired. Use when Mike says something did not work (search by word or ID) or asks which rules are unused. Filters: search, code (rule ID), layer, unused_only.",
  input: z.object({
    search: z.string().trim().max(120).optional().describe("Words or a Word-doc rule number to look for."),
    code: z.string().trim().max(20).optional().describe("A permanent Rule ID such as ROM-02."),
    layer: z.enum(["tits_code", "goat_plus_workflow", "office_process"]).optional(),
    unused_only: z.boolean().optional().describe("Only counted rules that have never fired. Workflow and office rules are not counted."),
  }),
  async run(caller, rawArgs): Promise<ToolResult> {
    const a = rawArgs as { search?: string; code?: string; layer?: string; unused_only?: boolean };
    const stored = caller.ruleUsage ? await caller.ruleUsage.read(caller.workspaceId).catch(() => null) : null;
    if (a.unused_only && !stored) return { ok: false, reason: "error", refusal: "Rule usage counts can't be read right now, so unused rules can't be listed." };
    const words = (a.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const rules = TITS_RULES.filter((r) => {
      if (a.code && r.id.toLowerCase() !== a.code.toLowerCase()) return false;
      if (a.layer && r.layer !== a.layer) return false;
      if (a.unused_only && (!r.counted || stored?.usage[r.id])) return false;
      if (!words.length) return true;
      if (words.length === 1 && /^(s0-)?\d+$/.test(words[0])) return r.doc_rules.some((d) => d.toLowerCase() === words[0]);
      const hay = [r.id, r.title, r.summary, ...r.code].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    }).map((r) => ({
      ...r,
      usage: !r.counted || !stored ? null : (stored.usage[r.id] ?? { count: 0, first_used_at: null, last_used_at: null }),
    }));
    return {
      ok: true,
      data: {
        total_rules: TITS_RULES.length,
        matched: rules.length,
        usage_available: Boolean(stored),
        rules,
        dropped_doc_rules: TITS_DROPPED_DOC_RULES,
        note: "usage is null for rules that are not counted (bot behaviour and office process). Counts are G.O.A.T. tool calls, not website clicks.",
      },
    };
  },
};
