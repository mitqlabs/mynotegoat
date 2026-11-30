import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { openShortcutToken, saveShortcutToken } from "@/lib/reminder-server";
import { generateDeviceToken, hashDeviceToken } from "@/lib/reminder-automation";
import { planDeviceCode } from "@/lib/shortcut-code";
import { isDeviceToken } from "@/lib/shortcut-ticket";
import {
  genericShortcutLinks,
  readSignedNoteGoatShortcut,
  signedShortcutHeaders,
  UNSIGNED_SHORTCUT_ERROR,
} from "@/lib/shortcut-import";
import { DEMO_NOT_SENT, isDemoWorkspaceId } from "@/lib/demo-office";

export const dynamic = "force-dynamic";

function serverKeys(): { url: string; anon: string; service: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  return url && anon && service ? { url, anon, service } : null;
}

async function canUseWorkspace(admin: SupabaseClient, userId: string, workspaceId: string): Promise<boolean> {
  const ownerId = workspaceId.split(":")[0];
  if (ownerId === userId) return true;
  const { data: member } = await admin
    .from("workspace_members")
    .select("workspace_owner_id")
    .eq("member_user_id", userId)
    .eq("workspace_owner_id", ownerId)
    .limit(1)
    .maybeSingle();
  return Boolean(member);
}

/** The signed-in office downloads a shortcut that already has its code. */
export async function POST(request: NextRequest) {
  const keys = serverKeys();
  if (!keys) return NextResponse.json({ error: "Server not configured." }, { status: 500 });
  const access = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
  if (!access) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const authClient = createClient(keys.url, keys.anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await authClient.auth.getUser(access);
  if (error || !data.user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as {
    token?: unknown;
    deviceId?: unknown;
    ruleId?: unknown;
    name?: unknown;
    replaceCode?: unknown;
  };
  const replaceCode = body.replaceCode === true;
  const token = typeof body.token === "string" ? body.token.trim() : "";
  let deviceCode: string | null = null;
  let needsCode = false;
  const admin = createClient(keys.url, keys.service, { auth: { persistSession: false, autoRefreshToken: false } });
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";

  if (deviceId) {
    const { data: device } = await admin
      .from("reminder_devices")
      .select("id, workspace_id, revoked_at, token_hash, pending_token_hash")
      .eq("id", deviceId)
      .maybeSingle();
    if (!device || device.revoked_at) return NextResponse.json({ error: "That Device was removed." }, { status: 404 });
    if (!(await canUseWorkspace(admin, data.user.id, device.workspace_id))) {
      return NextResponse.json({ error: "Not signed in." }, { status: 403 });
    }
    if (isDemoWorkspaceId(device.workspace_id)) {
      return NextResponse.json({ error: DEMO_NOT_SENT, message: DEMO_NOT_SENT, demo: true }, { status: 403 });
    }
    if (replaceCode) {
      const fresh = generateDeviceToken();
      const hash = await hashDeviceToken(fresh);
      const updated = await admin.from("reminder_devices").update({ pending_token_hash: hash }).eq("id", device.id);
      if (updated.error) return NextResponse.json({ error: "Couldn't save the code." }, { status: 500 });
      await saveShortcutToken(admin, device.workspace_id, device.id, fresh, keys.service);
      const confirmed = await openShortcutToken(admin, device.workspace_id, device.id, keys.service);
      if (confirmed !== fresh) return NextResponse.json({ error: "Couldn't save the code." }, { status: 500 });
      deviceCode = confirmed;
    } else {
      const saved = await openShortcutToken(admin, device.workspace_id, device.id, keys.service);
      const postedHash = isDeviceToken(token) ? await hashDeviceToken(token) : "";
      const hashMatches = Boolean(postedHash) && (postedHash === device.token_hash || postedHash === device.pending_token_hash);
      const plan = planDeviceCode({ saved, posted: token, hashMatches });
      if (plan.savePosted) {
        await saveShortcutToken(admin, device.workspace_id, device.id, token, keys.service);
        deviceCode = await openShortcutToken(admin, device.workspace_id, device.id, keys.service);
        if (!deviceCode) return NextResponse.json({ error: "Couldn't save the code." }, { status: 500 });
      } else {
        deviceCode = plan.show;
        needsCode = plan.needsCode;
      }
    }
  } else if (token && !isDeviceToken(token)) {
    return NextResponse.json({ error: "Bad device code." }, { status: 400 });
  }

  // Always the signed NoteGoat shortcut. The per-device plist is unsigned, and
  // iOS 26 imports its "If send is yes" comparison blank and will not let you type it.
  const links = genericShortcutLinks(request.nextUrl.origin, process.env.NOTEGOAT_SHORTCUT_ICLOUD_URL);
  if (!links.importUrl) {
    return NextResponse.json({ error: links.error || UNSIGNED_SHORTCUT_ERROR, fileUrl: links.fileUrl, deviceCode, needsCode }, { status: 422 });
  }
  return NextResponse.json({ importUrl: links.importUrl, fileUrl: links.fileUrl, deviceCode, needsCode });
}

/** Shortcuts downloads the signed NoteGoat file. The per-device plist is not served. */
export async function GET() {
  const signed = readSignedNoteGoatShortcut();
  if (!signed) return NextResponse.json({ error: UNSIGNED_SHORTCUT_ERROR }, { status: 422 });
  return new NextResponse(new Uint8Array(signed), { headers: signedShortcutHeaders(signed.length) });
}
