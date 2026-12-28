/**
 * Confirm tokens for the G.O.A.T.+ two-step writes.
 *
 * A "prepare" tool returns a preview plus a confirm token. The token carries the
 * exact record that was previewed, signed (HMAC-SHA256) with a server secret,
 * so the matching "confirm" tool saves EXACTLY what the person saw and nothing
 * else: the AI can't edit the record between preview and confirm. The server
 * keeps no state (every request is a fresh handler), so the token is the state.
 *
 * A token is bound to one tool, one signed-in login, one office, and expires
 * after 15 minutes. It carries the record's id, so confirming twice can't save
 * twice. A tampered, expired, wrong-tool, or other-person's token is refused.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const CONFIRM_TTL_MS = 15 * 60 * 1000;

export type ConfirmKind = "patient" | "booking" | "add_referral" | "referral_sent_date" | "referral_pdf" | "referral_signature" | "general_note" | "referral_status_dates" | "patient_file_upload" | "referral_findings" | "specialist_suggestion" | "copy_forward_reexam" | "reexam_findings" | "mri_reviewed" | "specialist_sent_macro" | "report_pdf" | "treatment_plan" | "patient_diagnoses" | "case_status" | "bulk_check_in" | "bulk_close_and_checkout" | "finish_treatment_block" | "edit_signed_encounters" | "letter_pdf" | "advance_report_phase" | "add_contact" | "add_todo" | "update_todo" | "finish_discharge";

export interface ConfirmClaims<P> {
  /** Which tool pair made it. */
  k: ConfirmKind;
  /** Login (auth user id). */
  u: string;
  /** Office (workspace id). */
  w: string;
  /** Issued at / expires at, epoch ms. */
  iat: number;
  exp: number;
  /** The exact previewed record. */
  p: P;
}

function b64(buf: Buffer): string {
  return buf.toString("base64url");
}

function sign(secret: string, body: string): Buffer {
  return createHmac("sha256", secret).update(`goat-confirm.v1.${body}`).digest();
}

export function mintConfirmToken<P>(secret: string, claims: Omit<ConfirmClaims<P>, "iat" | "exp">, nowMs: number): string {
  if (!secret) throw new Error("no confirm secret");
  const full: ConfirmClaims<P> = { ...claims, iat: nowMs, exp: nowMs + CONFIRM_TTL_MS };
  const body = b64(Buffer.from(JSON.stringify(full), "utf8"));
  return `${body}.${b64(sign(secret, body))}`;
}

export type TokenCheck<P> =
  | { ok: true; claims: ConfirmClaims<P> }
  | { ok: false; why: "bad" | "expired" | "wrong-tool" | "wrong-person" | "wrong-office" };

export function openConfirmToken<P>(secret: string, token: string, expect: { k: ConfirmKind; u: string; w: string }, nowMs: number): TokenCheck<P> {
  if (!secret || typeof token !== "string") return { ok: false, why: "bad" };
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, why: "bad" };
  const [body, sig] = parts;
  const want = sign(secret, body);
  let got: Buffer;
  try {
    got = Buffer.from(sig, "base64url");
  } catch {
    return { ok: false, why: "bad" };
  }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, why: "bad" };
  let claims: ConfirmClaims<P>;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ConfirmClaims<P>;
  } catch {
    return { ok: false, why: "bad" };
  }
  if (!claims || typeof claims !== "object" || typeof claims.exp !== "number" || typeof claims.iat !== "number") return { ok: false, why: "bad" };
  if (claims.k !== expect.k) return { ok: false, why: "wrong-tool" };
  if (claims.u !== expect.u) return { ok: false, why: "wrong-person" };
  if (claims.w !== expect.w) return { ok: false, why: "wrong-office" };
  if (nowMs >= claims.exp || nowMs < claims.iat - 60_000) return { ok: false, why: "expired" };
  return { ok: true, claims };
}

export const TOKEN_REFUSAL: Record<Exclude<TokenCheck<unknown>, { ok: true }>["why"], string> = {
  bad: "That confirmation code isn't valid, so nothing was saved. Ask for a new preview first.",
  expired: "That preview has expired (they last 15 minutes), so nothing was saved. Ask for a new preview and confirm again.",
  "wrong-tool": "That confirmation code is for a different kind of save, so nothing was saved. Ask for a new preview first.",
  "wrong-person": "That confirmation code belongs to a different NoteGoat login, so nothing was saved.",
  "wrong-office": "That confirmation code belongs to a different office, so nothing was saved.",
};
