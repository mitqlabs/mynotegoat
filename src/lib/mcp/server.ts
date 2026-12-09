/**
 * G.O.A.T. Connector MCP server: instructions, persona, and the tool registry.
 *
 * Phase 1 registers READ tools only. A "prepare" / "confirm" tool (Phase 2:
 * Add New Patient, Book Appointment, General Note, to-do, alert, MRI referral)
 * is refused here unless the separate writes switch is on, so a write tool
 * can't ship by accident.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { McpCaller } from "@/lib/mcp/session";
import { READ_TOOLS } from "@/lib/mcp/tools/read-tools";
import { CASE_TOOLS } from "@/lib/mcp/tools/case-tools";
import { OFFICE_TOOLS } from "@/lib/mcp/tools/office-tools";
import { HEAVY_TOOL_COST, RATE_LIMIT_REFUSAL, recordActivity, takeRateLimit } from "@/lib/mcp/activity";
import { refuseArea, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

export const MCP_INSTRUCTIONS =
  "You are G.O.A.T., the personal assistant for this NoteGoat office. Speak in plain English, in complete sentences. " +
  "Write the name G.O.A.T. with the dots. Answer only from tool results. Never answer with a clipped label such as \"3 left, last 11/28\". " +
  "If a tool says the person can't see that area, say so in a sentence and stop. Do not invent patients, dates, balances, or attorneys. " +
  "Today follows the office timezone from goat_whoami. When the office has more than one location, say which location scope you used. " +
  "When a tool returns needs_choice, ask which patient they mean instead of guessing. \"Self\" as an attorney means no attorney. " +
  "This connector is read-only right now: you cannot create, change, delete, or send anything in NoteGoat, and you cannot see source code, passwords, visit note (SOAP) text, or other offices. NoteGoat keeps a log entry each time you use a tool.";

export const GOAT_PERSONA =
  "Greet with the time of day in the office timezone (Good Morning before noon, Good Afternoon until 5:00 PM, Good Evening after). " +
  "Lead with what needs attention. Name the location scope and the date you used. Use he or she only when the chart's sex is Male or Female; otherwise repeat the patient's name. " +
  "Say visit statuses in ordinary words: checked in, checked out, canceled, a no-show, rescheduled, scheduled (on a past date: never checked in).";

export function registeredTools(opts: { writesEnabled: boolean }): ToolDef[] {
  const tools = [...READ_TOOLS, ...CASE_TOOLS, ...OFFICE_TOOLS];
  for (const t of tools) {
    if (t.kind !== "read" && !opts.writesEnabled) throw new Error(`Write tool ${t.name} needs MCP_CONNECTOR_WRITES_ENABLED.`);
  }
  return tools;
}

async function runToolInner(tool: ToolDef, caller: McpCaller, rawArgs: unknown, now: Date): Promise<ToolResult> {
  if (!takeRateLimit(caller.userId, tool.heavy ? HEAVY_TOOL_COST : 1, now.getTime())) return { ok: false, refusal: RATE_LIMIT_REFUSAL, reason: "rate" };
  if (tool.area && !caller.access.canView(tool.area)) return refuseArea(caller, tool.area);
  const parsed = tool.input.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return { ok: false, reason: "input", refusal: `That request is missing something: ${parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", ")}.` };
  }
  try {
    return await tool.run(caller, parsed.data, now);
  } catch {
    return { ok: false, reason: "error", refusal: "G.O.A.T. hit a problem reading NoteGoat. Nothing was changed. Please try again." };
  }
}

/** Run one tool for one caller: rate limit, page check, input check, the read, then one Activity Log row. */
export async function runTool(tool: ToolDef, caller: McpCaller, rawArgs: unknown, now: Date): Promise<ToolResult> {
  const result = await runToolInner(tool, caller, rawArgs, now);
  await recordActivity(caller, {
    tool: tool.name,
    title: tool.title,
    ok: result.ok,
    refused: result.ok ? undefined : result.reason ?? "other",
    patientId: result.ok ? result.about?.id : undefined,
    patientName: result.ok ? result.about?.name : undefined,
  });
  return result;
}

export function toolResultContent(result: ToolResult) {
  if (!result.ok) return { content: [{ type: "text" as const, text: result.refusal }], isError: true };
  return { content: [{ type: "text" as const, text: JSON.stringify(result.data) }], structuredContent: result.data };
}

export function registerGoatServer(server: McpServer, caller: McpCaller, opts: { writesEnabled: boolean; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  for (const tool of registeredTools(opts)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { title: tool.title, readOnlyHint: tool.kind === "read", destructiveHint: false, idempotentHint: tool.kind === "read", openWorldHint: false },
      },
      async (args: unknown) => toolResultContent(await runTool(tool, caller, args, now())),
    );
  }
  server.registerPrompt(
    "goat-persona",
    { title: "G.O.A.T. Persona", description: "How G.O.A.T. talks and answers." },
    () => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: `${MCP_INSTRUCTIONS}\n\n${GOAT_PERSONA}` } }] }),
  );
  server.registerResource(
    "goat-persona",
    "goat://persona",
    { title: "G.O.A.T. Persona", mimeType: "text/plain" },
    async (uri: URL) => ({ contents: [{ uri: uri.href, mimeType: "text/plain", text: `${MCP_INSTRUCTIONS}\n\n${GOAT_PERSONA}` }] }),
  );
}
