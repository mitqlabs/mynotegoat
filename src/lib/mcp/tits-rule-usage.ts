/**
 * Rule usage counter: per workspace, per permanent Rule ID, a count and the
 * first / last time it fired. Rule IDs and timestamps only, never patient data.
 * Best effort: it runs after the answer and every failure is swallowed.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TITS_RULES } from "@/lib/mcp/tits-rules-registry";
import { setTitsRuleSink } from "@/lib/tits-rule-hits";

export const TITS_RULE_USAGE_KEY = "goat.tits-rule-usage.v1";

export interface TitsRuleUse {
  count: number;
  first_used_at: string;
  last_used_at: string;
}
export type TitsRuleUsage = Record<string, TitsRuleUse>;

export interface TitsRuleUsageStore {
  read(workspaceId: string): Promise<{ usage: TitsRuleUsage; updatedAt: string | null } | null>;
  /** Compare-and-swap on updatedAt (null = no row yet). False = someone else wrote first or it failed. */
  write(workspaceId: string, usage: TitsRuleUsage, updatedAt: string | null): Promise<boolean>;
}

const KNOWN = new Set(TITS_RULES.filter((r) => r.counted).map((r) => r.id));
const collector = new AsyncLocalStorage<Set<string>>();
const sink = (id: string) => {
  if (KNOWN.has(id)) collector.getStore()?.add(id);
};

/** Run one tool call and collect the rules that fired in it (each counted once per call). */
export async function collectTitsRules<T>(run: () => Promise<T>): Promise<{ result: T; fired: string[] }> {
  setTitsRuleSink(sink);
  const fired = new Set<string>();
  const result = await collector.run(fired, run);
  return { result, fired: [...fired] };
}

export function addUses(usage: TitsRuleUsage, fired: readonly string[], nowIso: string): TitsRuleUsage {
  const next: TitsRuleUsage = { ...usage };
  for (const id of fired) {
    if (!KNOWN.has(id)) continue;
    const before = next[id];
    next[id] = { count: (before?.count ?? 0) + 1, first_used_at: before?.first_used_at ?? nowIso, last_used_at: nowIso };
  }
  return next;
}

export async function saveTitsRuleUses(store: TitsRuleUsageStore, workspaceId: string, fired: readonly string[], nowIso: string): Promise<void> {
  if (!fired.length) return;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await store.read(workspaceId);
      if (!current) return;
      if (await store.write(workspaceId, addUses(current.usage, fired, nowIso), current.updatedAt)) return;
    }
  } catch {
    // counting never affects the tool call
  }
}

/** After the response inside Next.js, in the background elsewhere. Never awaited for the write itself. */
export async function recordTitsRuleUses(store: TitsRuleUsageStore | undefined, workspaceId: string, fired: readonly string[], nowIso: string): Promise<void> {
  if (!store || !fired.length) return;
  const write = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000);
      void saveTitsRuleUses(store, workspaceId, fired, nowIso).finally(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  try {
    const { after } = await import("next/server");
    after(write);
  } catch {
    void write();
  }
}

/** The counter lives in one workspace_kv row, read and written with the person's own token. */
export function supabaseTitsRuleUsageStore(db: SupabaseClient): TitsRuleUsageStore {
  return {
    async read(workspaceId) {
      const { data, error } = await db.from("workspace_kv").select("value, updated_at").eq("workspace_id", workspaceId).eq("key", TITS_RULE_USAGE_KEY).limit(1).maybeSingle();
      if (error) return null;
      const row = data as { value: unknown; updated_at: string | null } | null;
      const value = row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? (row.value as TitsRuleUsage) : {};
      return { usage: value, updatedAt: row ? (row.updated_at ?? "") : null };
    },
    async write(workspaceId, usage, updatedAt) {
      if (updatedAt === null) {
        const { error } = await db.from("workspace_kv").insert({ workspace_id: workspaceId, key: TITS_RULE_USAGE_KEY, value: usage });
        return !error;
      }
      const { data, error } = await db.from("workspace_kv").update({ value: usage }).eq("workspace_id", workspaceId).eq("key", TITS_RULE_USAGE_KEY).eq("updated_at", updatedAt).select("key");
      return !error && Array.isArray(data) && data.length === 1;
    },
  };
}
