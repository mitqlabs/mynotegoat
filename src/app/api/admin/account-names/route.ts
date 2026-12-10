import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdminClient } from "@/lib/supabase-admin";
import { isDemoPrincipal } from "@/lib/demo-office";
import { signupProfileFromMetadata, type SignupProfile } from "@/lib/signup-profile";

/**
 * GET /api/admin/account-names
 *
 * Full Name and Practice Name each account gave at sign-up (auth user
 * metadata), so /admin can show who is waiting. Admins only. Read-only.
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

  const names: Record<string, SignupProfile> = {};
  const perPage = 1000;
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const users = data?.users ?? [];
    for (const u of users) {
      const profile = signupProfileFromMetadata(u.user_metadata);
      if (profile.fullName || profile.practiceName) names[u.id] = profile;
    }
    if (users.length < perPage) break;
  }
  return NextResponse.json({ names });
}
