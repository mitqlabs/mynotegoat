/**
 * G.O.A.T.+ short-lived server-side store, shared by every Vercel instance.
 *
 * Holds two kinds of temporary objects in one private folder of the office's
 * own user-files bucket:
 *   - confirm previews behind a short confirm_id (the signed confirm token)
 *   - report PDF previews behind a short-lived signed download link
 *
 * Path: <owner id>/goat-mcp-temp/<login id>/<confirm|pdf>-<uuid>.<json|pdf>
 * Nothing here is listed in Patient Files. Removal only ever touches objects
 * whose names match that exact pattern. Supabase Storage is used instead of
 * workspace_kv because every workspace_kv change is copied into 30-day history.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const TEMP_FOLDER = "goat-mcp-temp";
const BUCKET = "user-files";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const TEMP_ID = new RegExp(`^${UUID}$`, "i");
const TEMP_NAME = new RegExp(`^(?:confirm-${UUID}\\.json|pdf-${UUID}\\.pdf)$`, "i");

export type TempKind = "confirm" | "pdf";

export interface TempScope {
  ownerId: string;
  userId: string;
}

export interface McpTempStore {
  put(scope: TempScope, kind: TempKind, id: string, bytes: Uint8Array): Promise<boolean>;
  /** null = missing or unreadable. */
  get(scope: TempScope, kind: TempKind, id: string): Promise<Uint8Array | null>;
  drop(scope: TempScope, kind: TempKind, id: string): Promise<void>;
  link(scope: TempScope, kind: TempKind, id: string, seconds: number, downloadName: string): Promise<string | null>;
  /** Remove this login's temporary objects created before cutoffMs. */
  prune(scope: TempScope, cutoffMs: number): Promise<void>;
}

export function tempFolderFor(scope: TempScope): string {
  return `${scope.ownerId}/${TEMP_FOLDER}/${scope.userId}`;
}

export function tempNameFor(kind: TempKind, id: string): string {
  return kind === "confirm" ? `confirm-${id}.json` : `pdf-${id}.pdf`;
}

function tempPath(scope: TempScope, kind: TempKind, id: string): string | null {
  if (!TEMP_ID.test(id) || !scope.ownerId || !scope.userId) return null;
  return `${tempFolderFor(scope)}/${tempNameFor(kind, id)}`;
}

export function supabaseTempStore(db: SupabaseClient): McpTempStore {
  const bucket = () => db.storage.from(BUCKET);
  const removeNames = async (scope: TempScope, names: string[]) => {
    const paths = names.filter((n) => TEMP_NAME.test(n)).map((n) => `${tempFolderFor(scope)}/${n}`);
    if (paths.length) await bucket().remove(paths);
  };
  return {
    async put(scope, kind, id, bytes) {
      const path = tempPath(scope, kind, id);
      if (!path) return false;
      try {
        const { error } = await bucket().upload(path, bytes, {
          contentType: kind === "pdf" ? "application/pdf" : "application/json",
          cacheControl: "0",
          upsert: false,
        });
        return !error;
      } catch {
        return false;
      }
    },
    async get(scope, kind, id) {
      const path = tempPath(scope, kind, id);
      if (!path) return null;
      try {
        const { data, error } = await bucket().download(path);
        if (error || !data) return null;
        return new Uint8Array(await data.arrayBuffer());
      } catch {
        return null;
      }
    },
    async drop(scope, kind, id) {
      if (!TEMP_ID.test(id)) return;
      try {
        await removeNames(scope, [tempNameFor(kind, id)]);
      } catch {
        // Pruned later.
      }
    },
    async link(scope, kind, id, seconds, downloadName) {
      const path = tempPath(scope, kind, id);
      if (!path) return null;
      try {
        const { data, error } = await bucket().createSignedUrl(path, seconds, { download: downloadName || true });
        return error || !data?.signedUrl ? null : data.signedUrl;
      } catch {
        return null;
      }
    },
    async prune(scope, cutoffMs) {
      try {
        const { data, error } = await bucket().list(tempFolderFor(scope), {
          limit: 100,
          sortBy: { column: "created_at", order: "asc" },
        });
        if (error || !data) return;
        const old = data
          .filter((o) => {
            const at = Date.parse(o.created_at ?? "");
            return Number.isFinite(at) && at < cutoffMs;
          })
          .map((o) => o.name);
        await removeNames(scope, old);
      } catch {
        // Best effort.
      }
    },
  };
}
