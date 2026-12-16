import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { renderReferralPdf } from "@/lib/referral-pdf-server";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_HTML_BYTES = 8 * 1024 * 1024;

/**
 * Referral card "Email" button: turns the referral's Generate PDF HTML into a
 * real PDF file. Reads and writes NOTHING in the database or storage; the
 * browser saves the returned PDF into Patient Files with the normal upload.
 * Only signed-in users may call it.
 */
export async function POST(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return NextResponse.json({ error: "Server not configured." }, { status: 500 });

  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const {
    data: { user },
    error: authError,
  } = await authClient.auth.getUser(token);
  if (authError || !user) return NextResponse.json({ error: "Invalid session." }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { html?: unknown } | null;
  const html = typeof body?.html === "string" ? body.html : "";
  if (!html.trim() || !/<html[\s>]/i.test(html)) {
    return NextResponse.json({ error: "Missing document." }, { status: 400 });
  }
  if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
    return NextResponse.json({ error: "Document too large." }, { status: 413 });
  }

  try {
    const pdf = await renderReferralPdf(html);
    return new NextResponse(Buffer.from(pdf), {
      status: 200,
      headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("referral-pdf failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not make the PDF." }, { status: 500 });
  }
}
