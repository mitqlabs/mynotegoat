/**
 * G.O.A.T.+ referral PDF (and the saved Referral email signature): the ONLY
 * changes this file can make, pinned by scripts/tests/mcp-connector.test.ts.
 *
 *   - storage: upload one NEW PDF into the office's files bucket (never
 *     overwrites: upsert off) and hand out a short-lived signed link to it.
 *   - workspace_kv: replace one shared list (the files index, the saved
 *     signatures) only if it hasn't changed since it was read (updated_at
 *     check), or add it when the office has none yet.
 *
 * No delete, no upsert, no rpc, no change to any case. Runs with the
 * signed-in person's own token (anon key), so Row Level Security keeps it
 * inside their own office. Same compare-and-swap as the draft MRI referral
 * save (#359).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Lookup } from "@/lib/mcp/reader";

export const FILES_BUCKET = "user-files";

export type FileSaveResult = { ok: true } | { ok: false; error: string; /** Changed since it was read: read again and retry. */ conflict?: boolean };

export interface KvSnapshot {
  value: unknown;
  /** null = the office has no row for this key yet. */
  updatedAt: string | null;
}

export interface McpFileWriter {
  kvSnapshot(workspaceId: string, key: string): Promise<Lookup<KvSnapshot>>;
  kvReplace(workspaceId: string, key: string, value: unknown, expectedUpdatedAt: string | null): Promise<FileSaveResult>;
  uploadPdf(path: string, bytes: Uint8Array, contentType?: string): Promise<FileSaveResult>;
  signedUrl(path: string, seconds: number, downloadName: string): Promise<string | null>;
}

/** The two shared lists this writer may replace. */
export const FILE_WRITER_KEYS = ["casemate.files.v1", "casemate.goat-email-signatures.v1", "casemate.patient-diagnoses.v1", "casemate.contact-directory.v1", "casemate.tasks.v1"] as const;

function failed(e: unknown): FileSaveResult {
  return { ok: false, error: e instanceof Error ? e.message : "save failed" };
}

export function supabaseFileWriter(db: SupabaseClient): McpFileWriter {
  return {
    async kvSnapshot(workspaceId, key) {
      try {
        const { data, error } = await db.from("workspace_kv").select("value, updated_at").eq("workspace_id", workspaceId).eq("key", key).limit(1).maybeSingle();
        if (error) return { ok: false, error: error.message };
        if (!data) return { ok: true, data: { value: null, updatedAt: null } };
        const row = data as { value: unknown; updated_at: string | null };
        return { ok: true, data: { value: row.value, updatedAt: row.updated_at ?? "" } };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "read failed" };
      }
    },
    async kvReplace(workspaceId, key, value, expectedUpdatedAt) {
      if (!(FILE_WRITER_KEYS as readonly string[]).includes(key)) return { ok: false, error: "not an allowed list" };
      try {
        if (expectedUpdatedAt === null) {
          const { error } = await db.from("workspace_kv").insert({ workspace_id: workspaceId, key, value });
          if (error) return { ok: false, error: error.message, conflict: error.code === "23505" };
          return { ok: true };
        }
        if (!expectedUpdatedAt) return { ok: false, error: "no updated_at to compare" };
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
    async uploadPdf(path, bytes, contentType = "application/pdf") {
      try {
        const { error } = await db.storage.from(FILES_BUCKET).upload(path, bytes, { contentType, cacheControl: "3600", upsert: false });
        return error ? { ok: false, error: error.message } : { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
    async signedUrl(path, seconds, downloadName) {
      try {
        const { data, error } = await db.storage.from(FILES_BUCKET).createSignedUrl(path, seconds, { download: downloadName || true });
        return error || !data?.signedUrl ? null : data.signedUrl;
      } catch {
        return null;
      }
    },
  };
}

/** Used when the backend has no file writer (tests of other tools): every save refuses. */
export const NO_FILE_WRITER: McpFileWriter = {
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
