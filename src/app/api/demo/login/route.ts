import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isDemoPrincipal } from "@/lib/demo-office";
import {
  clearWrongTries,
  demoPasscodeConfigured,
  passcodeMatches,
  recordWrongTry,
  tooManyWrongTries,
} from "@/lib/demo-passcode";

export const dynamic = "force-dynamic";

/**
 * Demo sign-in behind a passcode. The visitor sends the passcode; the server
 * checks it against DEMO_PASSCODE. Only then does the server sign in to the
 * demo account with DEMO_USER_EMAIL / DEMO_USER_PASSWORD, which stay in
 * server environment variables. The account must already be marked
 * demo_office in app_metadata, so this route cannot hand out a session for a
 * real office.
 */
function callerKey(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  return forwarded.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

export async function POST(request: NextRequest) {
  const expected = process.env.DEMO_PASSCODE;
  if (!demoPasscodeConfigured(expected)) {
    return NextResponse.json({ error: "The demo is not open right now." }, { status: 503 });
  }

  const key = callerKey(request);
  if (tooManyWrongTries(key)) {
    return NextResponse.json({ error: "Too many tries. Please wait 15 minutes." }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as { passcode?: unknown };
  if (!passcodeMatches(body.passcode, expected)) {
    recordWrongTry(key);
    return NextResponse.json({ error: "That passcode is not right." }, { status: 401 });
  }
  clearWrongTries(key);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const email = process.env.DEMO_USER_EMAIL?.trim();
  const password = process.env.DEMO_USER_PASSWORD;
  if (!url || !anon || !email || !password) {
    return NextResponse.json({ error: "Demo login is not set up yet." }, { status: 503 });
  }
  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.session || !data.user) {
    return NextResponse.json({ error: "Demo login failed." }, { status: 401 });
  }
  if (!isDemoPrincipal(data.user)) {
    return NextResponse.json({ error: "That account is not the demo office." }, { status: 403 });
  }
  return NextResponse.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
}
