import { NextResponse } from "next/server";
import {
  readSignedNoteGoatShortcut,
  SIGNED_SHORTCUT_PUBLIC_PATH,
  signedShortcutHeaders,
  UNSIGNED_SHORTCUT_ERROR,
} from "@/lib/shortcut-import";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Raw signed shortcut. A static file under /shortcuts is Brotli-compressed. */
export async function GET(_request: Request, context: { params: Promise<{ file: string }> }) {
  const { file } = await context.params;
  if (`/api/shortcuts/${file}` !== SIGNED_SHORTCUT_PUBLIC_PATH) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const bytes = readSignedNoteGoatShortcut();
  if (!bytes) {
    return NextResponse.json({ error: UNSIGNED_SHORTCUT_ERROR }, { status: 422 });
  }
  return new NextResponse(new Uint8Array(bytes), { headers: signedShortcutHeaders(bytes.length) });
}
