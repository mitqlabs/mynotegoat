import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import { isDemoPrincipal } from "@/lib/demo-office";
import {
  pickOfficeSettings,
  signupNamesFromMetadata,
  teamLinkFromRow,
  type OfficeDirectory,
} from "@/lib/admin-offices";

/**
 * GET /api/admin/office-directory
 *
 * What /admin needs to group logins by office. Admins only. READ-ONLY: it never writes.
 *  - members: who belongs to which office (workspace_members)
 *  - names: Full Name and Practice Name given at sign-up (auth user metadata), when present
 *  - offices: Office Name and Doctor Name from each office's own settings. Only those two
 *    fields are selected from the office settings row (never the rest of it); nothing from patient or note data.
 * The browser can't read these tables itself (row-level security only shows a user their own
 * team), so this uses the server key, after checking the caller is a site admin.
 */
export async function GET(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return NextResponse.json({ error: "Supabase config missing" }, { status: 500 });

  const authHeader = request.headers.get("authorization");
  if (!authHeader) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const userClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });
  const {
    data: { user },
  } = await userClient.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (isDemoPrincipal(user)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

  const admin = getSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Service role key not configured" }, { status: 500 });

  const { data: account } = await admin.from("account_profiles").select("is_admin").eq("user_id", user.id).single();
  if (!account?.is_admin) return NextResponse.json({ error: "Admin only" }, { status: 403 });

  const { data: memberRows, error: memberError } = await admin
    .from("workspace_members")
    .select("workspace_owner_id, member_user_id, email, label, permissions, created_at");
  if (memberError) return NextResponse.json({ error: memberError.message }, { status: 500 });
  const members = (memberRows ?? [])
    .map((row) => teamLinkFromRow(row as Record<string, unknown>))
    .filter((link): link is NonNullable<typeof link> => link !== null);

  const names: OfficeDirectory["names"] = {};
  const perPage = 1000;
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const users = data?.users ?? [];
    for (const u of users) {
      const signup = signupNamesFromMetadata(u.user_metadata);
      if (signup.fullName || signup.practiceName) names[u.id] = signup;
    }
    if (users.length < perPage) break;
  }

  const { data: settingsRows, error: settingsError } = await admin
    .from("workspace_kv")
    .select("workspace_id, officeName:value->>officeName, doctorName:value->>doctorName")
    .eq("key", "casemate.office-settings.v1");
  if (settingsError) return NextResponse.json({ error: settingsError.message }, { status: 500 });
  const offices = pickOfficeSettings(
    (settingsRows ?? []).map((row) => ({
      workspace_id: String(row.workspace_id ?? ""),
      officeName: typeof row.officeName === "string" ? row.officeName : "",
      doctorName: typeof row.doctorName === "string" ? row.doctorName : "",
    })),
  );

  const directory: OfficeDirectory = { members, names, offices };
  return NextResponse.json(directory, { headers: { "Cache-Control": "no-store" } });
}
