"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { displayFileName } from "@/lib/file-display-name";

/**
 * Shared helpers for the referral card "Email" action (X-Ray, MRI/CT and
 * Specialist all use these, via ContactEmailLine).
 */

/** Characters that can't be in a file name, turned into spaces. */
export function referralPdfFileName(title: string): string {
  const base = (title || "Referral")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.pdf$/i, "")
    .trim();
  return `${base || "Referral"}.pdf`;
}

/** Email subject: the file name without ".pdf" (same as the name shown in Patient Files). */
export function referralEmailSubject(fileName: string): string {
  return displayFileName(fileName).trim();
}

/**
 * mailto: link. The referred place/specialist goes in To; the attorney on
 * file (if it has an email) goes in CC.
 */
export function referralMailtoHref(to: string, cc: string, subject: string): string {
  const addr = (s: string) => encodeURIComponent(s.trim()).replace(/%40/g, "@");
  const params: string[] = [];
  const ccClean = cc.trim();
  if (ccClean && ccClean.toLowerCase() !== to.trim().toLowerCase()) params.push(`cc=${addr(ccClean)}`);
  if (subject.trim()) params.push(`subject=${encodeURIComponent(subject.trim())}`);
  return `mailto:${addr(to)}${params.length ? `?${params.join("&")}` : ""}`;
}

/** Ask the server to print the Generate PDF HTML into a PDF file. */
export async function renderReferralPdfFile(html: string, fileName: string): Promise<File> {
  const supabase = getSupabaseBrowserClient();
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (!session?.access_token) throw new Error("Not signed in.");
  const res = await fetch("/api/referral-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ html }),
  });
  if (!res.ok) throw new Error(`PDF failed (${res.status})`);
  const blob = await res.blob();
  if (!blob.size) throw new Error("PDF was empty.");
  return new File([blob], fileName, { type: "application/pdf" });
}

/** Download a file to this computer under its own name. */
export function downloadLocalFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Open the email in the user's mail app (same as clicking a mailto link). */
export function openMailto(href: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
