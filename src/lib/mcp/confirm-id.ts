/**
 * Short confirm_ids for every G.O.A.T.+ preview / confirm pair.
 *
 * Each tool still mints and checks its own signed confirm token. Around the
 * tool call, the server swaps that token for a short UUID kept in the
 * shared temporary store, and swaps it back when the confirm tool is called.
 * Legacy signed tokens keep working unchanged.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL } from "@/lib/mcp/confirm-token";
import type { McpCaller } from "@/lib/mcp/session";
import { TEMP_ID, type TempScope } from "@/lib/mcp/temp-store";
import type { ToolDef, ToolResult } from "@/lib/mcp/tools/shared";

interface StoredConfirm {
  token: string;
  u: string;
  w: string;
  exp: number;
}

export function tempScopeOf(caller: Pick<McpCaller, "ownerId" | "userId">): TempScope {
  return { ownerId: caller.ownerId || caller.userId, userId: caller.userId };
}

/** Temporary objects outlive their links by a margin before pruning. */
export const TEMP_PRUNE_AFTER_MS = 2 * CONFIRM_TTL_MS;

export function pruneTemp(caller: McpCaller, nowMs: number): Promise<void> {
  return caller.tempStore ? caller.tempStore.prune(tempScopeOf(caller), nowMs - TEMP_PRUNE_AFTER_MS) : Promise.resolve();
}

function isSignedToken(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v);
}

/** Replace a preview's confirm_token with a short confirm_id (also echoed as confirm_token). */
export async function shortenConfirmToken(caller: McpCaller, result: ToolResult, nowMs: number): Promise<ToolResult> {
  const store = caller.tempStore;
  if (!store || !result.ok) return result;
  const token = result.data.confirm_token;
  if (!isSignedToken(token)) return result;
  const id = randomUUID();
  const stored: StoredConfirm = { token, u: caller.userId, w: caller.workspaceId, exp: nowMs + CONFIRM_TTL_MS };
  const [saved] = await Promise.all([
    store.put(tempScopeOf(caller), "confirm", id, new TextEncoder().encode(JSON.stringify(stored))),
    pruneTemp(caller, nowMs),
  ]);
  // Storage trouble must never block a preview: fall back to the signed token.
  if (!saved) return result;
  return { ...result, data: { ...result.data, confirm_id: id, confirm_token: id } };
}

export function takesConfirmToken(tool: ToolDef): boolean {
  return tool.kind === "confirm" && Boolean((tool.input.shape as Record<string, unknown>).confirm_token);
}

/** The schema shown to MCP clients: confirm_id or confirm_token. */
export function advertisedInput(tool: ToolDef): z.ZodObject {
  if (!takesConfirmToken(tool)) return tool.input;
  const original = tool.input.shape.confirm_token as z.ZodType;
  return tool.input.extend({
    confirm_id: z.string().trim().min(1).max(100).optional().describe("The short confirm_id from the preview step."),
    confirm_token: original.optional().describe("Same as confirm_id (also accepts an older signed confirm_token)."),
  });
}

export type ResolvedConfirmArgs =
  | { ok: true; args: unknown; id?: string }
  | { ok: false; result: ToolResult };

/** Turn confirm_id / a short confirm_token back into the tool's signed token. */
export async function resolveConfirmArgs(caller: McpCaller, rawArgs: unknown, nowMs: number): Promise<ResolvedConfirmArgs> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return { ok: true, args: rawArgs };
  const { confirm_id, ...rest } = rawArgs as Record<string, unknown>;
  const idArg = typeof confirm_id === "string" ? confirm_id.trim() : "";
  const tokenArg = typeof rest.confirm_token === "string" ? rest.confirm_token.trim() : "";
  if (idArg && tokenArg && idArg !== tokenArg) {
    return { ok: false, result: { ok: false, reason: "input", refusal: "confirm_id and confirm_token don't match, so nothing was saved. Send just one of them." } };
  }
  const given = idArg || tokenArg;
  if (!given) return { ok: true, args: rest };
  if (!TEMP_ID.test(given)) return { ok: true, args: { ...rest, confirm_token: given } };

  const store = caller.tempStore;
  const scope = tempScopeOf(caller);
  const bytes = store ? await store.get(scope, "confirm", given) : null;
  if (!store || !bytes) {
    return {
      ok: false,
      result: { ok: false, reason: "expired", refusal: "That confirm_id was already used or has expired, so nothing was saved. Ask for a new preview first." },
    };
  }
  let stored: StoredConfirm;
  try {
    stored = JSON.parse(new TextDecoder().decode(bytes)) as StoredConfirm;
  } catch {
    return { ok: false, result: { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad } };
  }
  if (!stored || typeof stored.token !== "string" || typeof stored.exp !== "number") {
    return { ok: false, result: { ok: false, reason: "other", refusal: TOKEN_REFUSAL.bad } };
  }
  if (stored.u !== caller.userId) return { ok: false, result: { ok: false, reason: "other", refusal: TOKEN_REFUSAL["wrong-person"] } };
  if (stored.w !== caller.workspaceId) return { ok: false, result: { ok: false, reason: "other", refusal: TOKEN_REFUSAL["wrong-office"] } };
  if (nowMs >= stored.exp) {
    await store.drop(scope, "confirm", given);
    return { ok: false, result: { ok: false, reason: "expired", refusal: TOKEN_REFUSAL.expired } };
  }
  return { ok: true, args: { ...rest, confirm_token: stored.token }, id: given };
}

/** A confirm_id is single use once its save went through. */
export async function consumeConfirmId(caller: McpCaller, id: string): Promise<void> {
  await caller.tempStore?.drop(tempScopeOf(caller), "confirm", id);
}

/** Park a preview PDF and hand back a short-lived signed link to it. */
export async function previewPdfLink(caller: McpCaller, bytes: Uint8Array, fileName: string, seconds: number, nowMs: number): Promise<string | null> {
  const store = caller.tempStore;
  if (!store) return null;
  const scope = tempScopeOf(caller);
  const id = randomUUID();
  const [saved] = await Promise.all([store.put(scope, "pdf", id, bytes), pruneTemp(caller, nowMs)]);
  if (!saved) return null;
  return store.link(scope, "pdf", id, seconds, fileName);
}
