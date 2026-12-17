/**
 * G.O.A.T.+ referral saves (add a referral, change a referral's Sent Date).
 * The ONLY change: update ONE case's referral list (specialist_referrals,
 * mri_referrals or xray_referrals) + matrix + last_update, and only if the row
 * hasn't changed since it was read (updated_at check), so a save made meanwhile
 * in the app is never overwritten. Same compare-and-swap as the draft MRI
 * referral save (#359).
 *
 * No insert, no delete, no upsert, no rpc, no files. Runs with the signed-in
 * person's own token (anon key), so Row Level Security keeps it inside their
 * own office. Only reachable from the referral write tools, which are off
 * unless MCP_CONNECTOR_REFERRAL_WRITES_ENABLED is on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lookup } from "@/lib/mcp/reader";

export type ReferralColumn = "specialist_referrals" | "mri_referrals" | "xray_referrals";

export type SaveResult = { ok: true } | { ok: false; error: string; /** Changed since it was read: read again and retry. */ conflict?: boolean };

export interface CaseForUpdate {
  row: Record<string, unknown>;
  updatedAt: string;
}

export interface McpReferralWriter {
  caseForUpdate(workspaceId: string, patientId: string): Promise<Lookup<CaseForUpdate | null>>;
  updateCaseReferrals(
    workspaceId: string,
    patientId: string,
    expectedUpdatedAt: string,
    patch: { column: ReferralColumn; referrals: unknown[]; matrix: Record<string, unknown>; last_update: string },
  ): Promise<SaveResult>;
}

function failed(e: unknown): SaveResult {
  return { ok: false, error: e instanceof Error ? e.message : "save failed" };
}

const COLUMNS: ReferralColumn[] = ["specialist_referrals", "mri_referrals", "xray_referrals"];

export function supabaseReferralWriter(db: SupabaseClient): McpReferralWriter {
  return {
    async caseForUpdate(workspaceId, patientId) {
      try {
        const { data, error } = await db.from("patients").select("*").eq("workspace_id", workspaceId).eq("id", patientId).limit(1).maybeSingle();
        if (error) return { ok: false, error: error.message };
        if (!data) return { ok: true, data: null };
        const row = data as Record<string, unknown>;
        return { ok: true, data: { row, updatedAt: String(row.updated_at ?? "") } };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "read failed" };
      }
    },
    async updateCaseReferrals(workspaceId, patientId, expectedUpdatedAt, patch) {
      if (!COLUMNS.includes(patch.column)) return { ok: false, error: "bad column" };
      if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
      try {
        const { data, error } = await db
          .from("patients")
          .update({ [patch.column]: patch.referrals, matrix: patch.matrix, last_update: patch.last_update })
          .eq("workspace_id", workspaceId)
          .eq("id", patientId)
          .eq("updated_at", expectedUpdatedAt)
          .select("id");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) return { ok: false, error: "changed since it was read", conflict: true };
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
  };
}

/** Used when the backend has no referral writer (tests of other tools): every save refuses. */
export const NO_REFERRAL_WRITER: McpReferralWriter = {
  async caseForUpdate() {
    return { ok: false, error: "saving is off" };
  },
  async updateCaseReferrals() {
    return { ok: false, error: "saving is off" };
  },
};
