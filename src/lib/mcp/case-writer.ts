/**
 * G.O.A.T.+ MRI referral saves: the ONLY changes the connector can make to an
 * existing record, pinned by scripts/tests/mcp-connector.test.ts.
 *
 *   - patients: update ONE case's mri_referrals + matrix + last_update, and
 *     only if the row hasn't changed since it was read (updated_at check), so a
 *     save made meanwhile in the app is never overwritten.
 *   - workspace_kv: replace one shared list (the files index, the Notes log)
 *     only if it hasn't changed since it was read (same updated_at check), or
 *     add it when the office has none yet.
 *   - storage: upload one NEW file (never overwrites) and hand out a short-lived
 *     signed link to it.
 *
 * No delete, no upsert, no rpc. Runs with the signed-in person's own token
 * (anon key), so Row Level Security keeps it inside their own office.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lookup } from "@/lib/mcp/reader";

export const FILES_BUCKET = "user-files";

export type SaveResult = { ok: true } | { ok: false; error: string; /** Changed since it was read: read again and retry. */ conflict?: boolean };

export interface CaseForUpdate {
  row: Record<string, unknown>;
  updatedAt: string;
}

export interface KvSnapshot {
  value: unknown;
  /** null = the office has no row for this key yet. */
  updatedAt: string | null;
}

export interface McpCaseWriter {
  caseForUpdate(workspaceId: string, patientId: string): Promise<Lookup<CaseForUpdate | null>>;
  updateCaseImaging(
    workspaceId: string,
    patientId: string,
    expectedUpdatedAt: string,
    patch: { mri_referrals: unknown[]; matrix: Record<string, string>; last_update: string },
  ): Promise<SaveResult>;
  kvSnapshot(workspaceId: string, key: string): Promise<Lookup<KvSnapshot>>;
  kvReplace(workspaceId: string, key: string, value: unknown, expectedUpdatedAt: string | null): Promise<SaveResult>;
  uploadPdf(path: string, bytes: Uint8Array): Promise<SaveResult>;
  signedUrl(path: string, seconds: number): Promise<string | null>;
}

function failed(e: unknown): SaveResult {
  return { ok: false, error: e instanceof Error ? e.message : "save failed" };
}

export function supabaseCaseWriter(db: SupabaseClient): McpCaseWriter {
  return {
    async caseForUpdate(workspaceId, patientId) {
      const { data, error } = await db.from("patients").select("*").eq("workspace_id", workspaceId).eq("id", patientId).limit(1).maybeSingle();
      if (error) return { ok: false, error: error.message };
      if (!data) return { ok: true, data: null };
      const row = data as Record<string, unknown>;
      return { ok: true, data: { row, updatedAt: String(row.updated_at ?? "") } };
    },
    async updateCaseImaging(workspaceId, patientId, expectedUpdatedAt, patch) {
      try {
        const { data, error } = await db
          .from("patients")
          .update({ mri_referrals: patch.mri_referrals, matrix: patch.matrix, last_update: patch.last_update })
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
    async kvSnapshot(workspaceId, key) {
      const { data, error } = await db.from("workspace_kv").select("value, updated_at").eq("workspace_id", workspaceId).eq("key", key).limit(1).maybeSingle();
      if (error) return { ok: false, error: error.message };
      if (!data) return { ok: true, data: { value: null, updatedAt: null } };
      const row = data as { value: unknown; updated_at: string | null };
      return { ok: true, data: { value: row.value, updatedAt: row.updated_at ?? "" } };
    },
    async kvReplace(workspaceId, key, value, expectedUpdatedAt) {
      try {
        if (expectedUpdatedAt === null) {
          const { error } = await db.from("workspace_kv").insert({ workspace_id: workspaceId, key, value });
          if (error) return { ok: false, error: error.message, conflict: error.code === "23505" };
          return { ok: true };
        }
        const { data, error } = await db
          .from("workspace_kv")
          .update({ value })
          .eq("workspace_id", workspaceId)
          .eq("key", key)
          .eq("updated_at", expectedUpdatedAt)
          .select("key");
        if (error) return { ok: false, error: error.message };
        if (!Array.isArray(data) || data.length !== 1) return { ok: false, error: "changed since it was read", conflict: true };
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async uploadPdf(path, bytes) {
      try {
        const { error } = await db.storage.from(FILES_BUCKET).upload(path, bytes, { contentType: "application/pdf", cacheControl: "3600", upsert: false });
        return error ? { ok: false, error: error.message } : { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async signedUrl(path, seconds) {
      try {
        const { data, error } = await db.storage.from(FILES_BUCKET).createSignedUrl(path, seconds, { download: true });
        return error || !data?.signedUrl ? null : data.signedUrl;
      } catch {
        return null;
      }
    },
  };
}

/** Used when the backend has no case writer (tests of the read tools): every save refuses. */
export const NO_CASE_WRITER: McpCaseWriter = {
  async caseForUpdate() {
    return { ok: false, error: "saving is off" };
  },
  async updateCaseImaging() {
    return { ok: false, error: "saving is off" };
  },
  async kvSnapshot() {
    return { ok: false, error: "saving is off" };
  },
  async kvReplace() {
    return { ok: false, error: "saving is off" };
  },
  async uploadPdf() {
    return { ok: false, error: "saving is off" };
  },
  async signedUrl() {
    return null;
  },
};
