/**
 * G.O.A.T. Connector: a per-person rate limit and one Activity Log row per
 * tool call.
 *
 * Rate limit: kept in memory on each server instance (no table). It stops a
 * runaway AI client from hammering NoteGoat; it is not a hard global quota.
 *
 * Activity Log: one row in the existing audit_log table, written with the
 * person's own sign-in (the database only allows a row as themselves, in an
 * office they belong to). Category "log" so it shows under Log on the
 * Dashboard Activity Log. Never includes note text, balances or search words.
 */
import { roleLabel } from "@/lib/mcp/access";
import type { McpCaller } from "@/lib/mcp/session";

export const RATE_LIMIT_PER_MINUTE = 60;
/** Heavier tools (briefing, case lists, totals) count as this many calls. */
export const HEAVY_TOOL_COST = 5;
const WINDOW_MS = 60_000;

const hits = new Map<string, number[]>();

export function resetRateLimits(): void {
  hits.clear();
}

/** true = allowed (and counted). */
export function takeRateLimit(userId: string, cost: number, nowMs: number): boolean {
  const recent = (hits.get(userId) ?? []).filter((t) => nowMs - t < WINDOW_MS);
  if (recent.length + cost > RATE_LIMIT_PER_MINUTE) {
    hits.set(userId, recent);
    return false;
  }
  for (let i = 0; i < cost; i += 1) recent.push(nowMs);
  hits.set(userId, recent);
  if (hits.size > 5000) {
    // Drop people with nothing in the last minute (in-memory Map only).
    const live = [...hits].filter(([, times]) => times.some((t) => nowMs - t < WINDOW_MS));
    hits.clear();
    for (const [key, times] of live) hits.set(key, times);
  }
  return true;
}

export const RATE_LIMIT_REFUSAL =
  "G.O.A.T. is getting a lot of requests from you right now. Please wait a minute and ask again. Nothing was changed.";

export interface ActivityFacts {
  tool: string;
  title: string;
  ok: boolean;
  refused?: string;
  /** "confirm" tools say "(Not Saved)" instead of "(Not Answered)" when nothing was saved. */
  kind?: "read" | "prepare" | "confirm";
  /** Confirm tools: opaque id of the saved record. Never a name. */
  recordId?: string;
  /** Confirm tools: the same preview was confirmed again and nothing new was written. */
  repeat?: boolean;
}

/** Build the audit_log row (pure; tested). */
export function activityRow(caller: McpCaller, facts: ActivityFacts) {
  return {
    workspace_id: caller.workspaceId,
    actor_user_id: caller.userId,
    actor_email: caller.email,
    actor_label: caller.label,
    actor_role: caller.access.roleTier,
    action: `connector.${facts.tool}`,
    target: `G.O.A.T.+: ${facts.title}${facts.ok ? (facts.repeat ? " (Already Saved)" : "") : facts.kind === "confirm" ? " (Not Saved)" : " (Not Answered)"}`,
    category: "log",
    // No patient: a G.O.A.T.+ line says where it came from and the kind of
    // lookup only, never a patient or an answer.
    patient_id: "",
    patient_name: "",
    details: {
      source: "G.O.A.T.+",
      tool: facts.tool,
      ok: facts.ok,
      ...(facts.kind && facts.kind !== "read" ? { kind: facts.kind } : {}),
      ...(facts.refused ? { refused: facts.refused } : {}),
      ...(facts.recordId ? { recordId: facts.recordId } : {}),
      ...(caller.clientId ? { clientId: caller.clientId } : {}),
      role: roleLabel(caller.access.roleTier),
    },
  };
}

/**
 * Best effort: the log write never blocks or changes the answer. Inside a Next.js
 * request it runs after the response is sent (after()); outside one (tests,
 * scripts) it runs in the background. Failures are swallowed.
 */
export async function recordActivity(caller: McpCaller, facts: ActivityFacts): Promise<void> {
  const write = async () => {
    try {
      await Promise.race([caller.audit.append(activityRow(caller, facts)), new Promise((r) => setTimeout(r, 1500))]);
    } catch {
      // never surface
    }
  };
  try {
    const { after } = await import("next/server");
    after(write);
  } catch {
    void write();
  }
}
