import { NextResponse } from "next/server";
import { readSignedNoteGoatShortcut, signedShortcutHeaders, UNSIGNED_SHORTCUT_ERROR } from "@/lib/shortcut-import";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ file: string }> };

/** Signed NoteGoat shortcut. The per-device plist is not served. */
export async function GET(_request: Request, context: Ctx) {
  const { file } = await context.params;
  if (!file.toLowerCase().endsWith(".shortcut")) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const signed = readSignedNoteGoatShortcut();
  if (!signed) return NextResponse.json({ error: UNSIGNED_SHORTCUT_ERROR }, { status: 422 });
  return new NextResponse(new Uint8Array(signed), { headers: signedShortcutHeaders(signed.length) });
}
