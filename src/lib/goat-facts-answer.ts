/**
 * Quick plain answers from file facts (regular G.O.A.T., no AI):
 *  - imaging: "when was the xray and what did it show"
 *  - a specialist's visit with ROM / recommendations: "when was the pm appt, rom and recs"
 * and splitting two-part questions.
 */
import type { GoatAnswer, GoatAnswerGroup, GoatContext } from "@/lib/goat";
import { regionLevelFindings } from "@/lib/imaging-levels";
import type { FileFacts } from "@/lib/goat-facts";
import { findReferralFacts, SPECIALTIES } from "@/lib/goat-referrals";
import { sortByRegion } from "@/lib/goat-region-order";
import { groupsInQuestion } from "@/lib/goat-terms";

const firstName = (p: string) => {
  const s = (p ?? "").trim();
  const w = s.includes(",") ? s.split(",")[1].trim().split(/\s+/)[0] : s.split(/\s+/)[0];
  return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : "The patient";
};
const isoToMdy = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : (d ?? "").trim();
};
const MOD: Array<{ key: "xray" | "mri" | "ct"; label: string; ask: RegExp; box: RegExp }> = [
  { key: "xray", label: "X-ray", ask: /\b(x[\s-]?rays?|xrs?|radiographs?)\b/i, box: /x/i },
  { key: "mri", label: "MRI", ask: /\bmris?\b/i, box: /mri/i },
  { key: "ct", label: "CT", ask: /\bct\b|\bcat scan\b/i, box: /^ct/i },
];

/** The panel's (MRI / X-ray Section) record that is this report's study: same date, or the only one. */
function boxFor(f: FileFacts, box: GoatContext["imaging"], files: FileFacts[]) {
  const done = box.filter((x) => x.doneDate || (x.findings ?? "").trim());
  const byDate = done.find((x) => x.doneDate && isoToMdy(x.doneDate) === f.mainDate);
  if (byDate) return byDate;
  return files.length === 1 && done.length === 1 ? done[0] : undefined;
}

const UNREAD = new Set(["unread", "needsOcr", "reading", "failed"]);

/** "When was the X-ray and what did it show?" — every region and level in full, from the report(s) and the Section. */
export function imagingFactsAnswer(ctx: GoatContext, question: string, facts: FileFacts[]): GoatAnswer | null {
  const mod = MOD.find((m) => m.ask.test(question));
  if (!mod) return null;
  const asksWhen = /\b(when|date|day)\b/i.test(question);
  const asksFind = /\b(find\w*|show\w*|impression\w*|result\w*|read|say|said|reveal\w*|reports?)\b/i.test(question);
  if (!asksWhen && !asksFind) return null;
  const files = facts.filter((f) => f.docType === mod.key).sort((a, b) => (b.mainDate > a.mainDate ? 1 : -1));
  const box = (ctx.imaging ?? []).filter((i) => mod.box.test(i.modality) && !i.refused);
  if (!files.length && !box.length) return null;
  const who = firstName(ctx.patientName);
  const lines: string[] = [];
  const groups: GoatAnswerGroup[] = [];
  const sources: Array<{ fileId: string; name: string }> = [];
  const sectionName = `${mod.label} Section`;
  const showFindings = asksFind || !asksWhen;
  const usedBox = new Set<GoatContext["imaging"][number]>();
  const regionsFound = new Set<string>();
  const toBlocks = (regions: ReturnType<typeof regionLevelFindings>) => {
    for (const r of regions) regionsFound.add(r.region);
    return regions.map((r) => ({ heading: r.region, items: r.items, plain: true }));
  };
  if (files.length > 1) lines.push(`${files.length} ${mod.label} reports on file — latest first.`);
  for (const f of files) {
    const region = f.regions.filter((r) => /Cervical|Thoracic|Lumbar|Shoulder|Knee|Hip|Wrist/.test(r));
    // A report's date is its OWN date. The panel's done date fills in only when it is the same study.
    const b = boxFor(f, box, files);
    if (b) usedBox.add(b);
    const date = f.mainDate || (b?.doneDate && files.length === 1 && box.filter((x) => x.doneDate).length === 1 ? isoToMdy(b.doneDate) : "");
    if (showFindings) {
      // The office's filled-in Section first (it is what they reviewed), then the report's impression and findings.
      const regions = regionLevelFindings([b?.findings ?? "", f.impressions, f.findings], region.length === 1 ? region : []);
      for (const r of regions) if (!region.includes(r.region) && r.region !== "General") region.push(r.region);
      lines.push(`${who}'s ${region.length ? `${sortByRegion(region, (x) => x, ctx.recFormat?.regionOrder).join(", ")} ` : ""}${mod.label} was ${date ? `done on ${date}` : "done (no date found in the report)"}.`);
      if (regions.length) {
        groups.push({
          lead: `${date ? `${date} · ` : ""}${f.fileName}${(b?.findings ?? "").trim() ? ` + ${sectionName}` : ""}`,
          blocks: toBlocks(regions),
          original: [...f.impressions, ...f.findings].join("\n") || undefined,
        });
      } else lines.push("I didn't find an impression or findings section in the report.");
    } else {
      lines.push(`${who}'s ${region.length ? `${region.join(", ")} ` : ""}${mod.label} was ${date ? `done on ${date}` : "done (no date found in the report)"}.`);
    }
    sources.push({ fileId: f.fileId, name: f.fileName });
  }
  for (const b of box) {
    if (usedBox.has(b)) continue;
    if (files.length && !(b.findings ?? "").trim()) continue;
    const date = isoToMdy(b.doneDate) || "";
    const regions = showFindings && (b.findings ?? "").trim() ? regionLevelFindings([b.findings], b.regions.length === 1 ? b.regions : []) : [];
    const named = regions.length ? regions.map((r) => r.region).filter((r) => r !== "General") : b.regions;
    lines.push(`${who}'s ${named.join(", ")} ${mod.label} ${date ? `was done on ${date}` : b.scheduledDate ? `is scheduled for ${isoToMdy(b.scheduledDate)}` : "hasn't been done yet"}${b.center ? ` at ${b.center}` : ""}.`);
    if (showFindings) {
      if (regions.length) groups.push({ lead: `${date ? `${date} · ` : ""}${sectionName}`, blocks: toBlocks(regions), original: (b.findings ?? "").trim() });
      else if (!files.length) lines.push("No findings entered yet, and no report file was found.");
    }
  }
  if (showFindings) {
    // Regions the study was ordered for that have no findings anywhere on file.
    const ordered = [...new Set(box.filter((b) => b.doneDate).flatMap((b) => b.regions))];
    const missing = ordered.filter((r) => ![...regionsFound].some((f) => f.replace(/^(Left|Right|Bilateral) /, "") === r));
    if (missing.length && groups.length) lines.push(`No ${missing.join(" or ")} findings in ${files.length ? "the report or " : ""}the ${sectionName}.`);
  }
  // Unread imaging files: say so, never answer as if they were read.
  const looksLikeThis = mod.key === "xray" ? /x[\s_-]?rays?|\bxr\b|radiograph/i : mod.key === "mri" ? /mri/i : /\bct\b|cat[\s_-]?scan/i;
  const unread = (ctx.files ?? []).filter((f) => UNREAD.has(f.status) && looksLikeThis.test(f.name) && !/refer|order|request|rx\b/i.test(f.name));
  if (unread.length) lines.push(`${unread.length === 1 ? "1 " + mod.label + " file isn't" : `${unread.length} ${mod.label} files aren't`} read yet (${unread.map((f) => f.name).join(", ")}), so ${unread.length === 1 ? "it isn't" : "they aren't"} in this answer. Use Read Files to include ${unread.length === 1 ? "it" : "them"}.`);
  return {
    title: `${mod.label}`,
    lines,
    ...(groups.length ? { groups } : {}),
    source: sources.length ? `Patient Files — ${sources.map((s) => s.name).join(", ")}${usedBox.size && [...usedBox].some((b) => (b.findings ?? "").trim()) ? ` + ${sectionName}` : ""}` : sectionName,
    section: mod.key === "xray" ? "xray" : "mri",
    fileId: sources[0]?.fileId,
    sources: sources.length ? sources : undefined,
  };
}

/** The specialist asked about (specialty, term group, or name) and that doctor's report facts. */
export function specialistReports(ctx: GoatContext, question: string, facts: FileFacts[]): { label: string; doctor: string; reports: FileFacts[] } | null {
  const groupText = groupsInQuestion(question, ctx.termGroups ?? []).map((g) => g.terms.join(" ")).join(" ");
  const spec = SPECIALTIES.find((s) => s.ask.test(question) || (groupText && s.ask.test(groupText)));
  const people = ctx.people ?? [];
  const last = (n: string) => n.replace(/\b(dr|md|do)\b\.?/gi, " ").split(/[^A-Za-z'-]+/).filter((w) => w.length >= 4).pop()?.toLowerCase() ?? "";
  // Doctors come from the reports themselves (file name / Provider line); Contacts only confirm their specialty.
  const all = facts.filter((f) => f.docType === "specialist report" && f.doctor);
  const contactOf = (d: string) => people.find((p) => last(p.name) && last(p.name) === last(d));
  const q = question.toLowerCase();
  let reports = all.filter((f) => last(f.doctor) && (q.includes(last(f.doctor)) || groupText.toLowerCase().includes(last(f.doctor))));
  if (!reports.length && spec) {
    reports = all.filter((f) => spec.match.test(contactOf(f.doctor)?.specialty ?? "") || f.specialty === spec.label);
    if (!reports.length) {
      const docs = [...new Set(all.map((f) => f.doctor))];
      if (docs.length === 1 && !(contactOf(docs[0])?.specialty ?? "").trim()) reports = all;
    }
  }
  if (!spec && !reports.length) return null;
  const doc = reports[0]?.doctor ?? "";
  return { label: spec?.label ?? contactOf(doc)?.specialty?.toLowerCase() ?? "", doctor: doc, reports: reports.sort((a, b) => (a.mainDate < b.mainDate ? 1 : -1)) };
}

/** "When was the PM appt, what was the ROM and recs?" — date + ROM + recommendations from the report. */
export function specialistVisitFactsAnswer(ctx: GoatContext, question: string, facts: FileFacts[]): GoatAnswer | null {
  const asksWhen = /\b(when|date|appt|appointment|visit|seen|go|went)\b/i.test(question);
  const asksRom = /\brom\b|range of motion/i.test(question);
  const asksRecs = /\b(recs?|recommend\w*|plan)\b/i.test(question);
  if (!(asksWhen && (asksRom || asksRecs)) && !(asksRom && !/\b(our|my|chiro|today|encounter)\b/i.test(question) && /\b(pm|pain|ortho|neuro|dr\.?)\b/i.test(question))) return null;
  const sr = specialistReports(ctx, question, facts);
  if (!sr || !sr.reports.length) return null;
  const r = sr.reports[0];
  const who = firstName(ctx.patientName);
  const doc = sr.doctor || r.doctor;
  const to = [sr.label, doc ? `(${doc})` : ""].filter(Boolean).join(" ") || "the specialist";
  // Referral date: the Specialist box, else the referral file to the same doctor ("Date of Referral").
  const ref = findReferralFacts(ctx, /\brefer/i.test(question) ? question : `when was ${who} referred to ${sr.label || "the specialist"} and when seen`);
  const lastName = (doc.replace(/\b(dr|md|do)\b\.?/gi, " ").split(/[^A-Za-z'-]+/).filter((w) => w.length >= 4).pop() ?? "").toLowerCase();
  const refFile = facts.find((f) => f.docType === "referral" && lastName.length >= 4 && (f.fileName.toLowerCase().includes(lastName) || f.doctor.toLowerCase().includes(lastName)) && f.dates.some((d) => d.label === "referral"));
  const referredOn = ref?.referredOn || refFile?.dates.find((d) => d.label === "referral")?.date || "";
  const asksReferral = /\brefer/i.test(question);
  const lines = [
    referredOn
      ? `${who} was referred to ${to} on ${referredOn} and was seen on ${r.mainDate || "a date I couldn't find in the report"}.`
      : `${who} saw ${to} on ${r.mainDate || "an undated visit"}.${asksReferral ? " I didn't find the referral date." : ""}`,
  ];
  const groups = [] as NonNullable<GoatAnswer["groups"]>;
  const order = ctx.recFormat?.regionOrder;
  if (asksRom) groups.push({ lead: "Range of motion", blocks: [{ heading: "", items: r.rom.length ? sortByRegion(r.rom, (x) => x, order) : ["Not found in the report."], plain: true }] });
  if (asksRecs) {
    const recs = [...r.recommendations, ...r.procedures.filter((p) => !r.recommendations.includes(p)), ...r.followUp.filter((p) => !r.recommendations.includes(p))];
    groups.push({ lead: "Recommendations", blocks: [{ heading: "", items: recs.length ? (recs.every((x) => /\b(cervical|thoracic|lumbar|shoulder|knee|hip|elbow|wrist|hand|ankle|foot|neck|back)\b/i.test(x)) ? sortByRegion(recs.slice(0, 12), (x) => x, order) : recs.slice(0, 12)) : ["Not found in the report."], plain: true }] });
  }
  return {
    title: "Specialist visit",
    lines,
    groups,
    source: `Patient Files — ${r.fileName}`,
    section: "specialist",
    fileId: r.fileId,
    sources: [...(refFile ? [{ fileId: refFile.fileId, name: refFile.fileName }] : ref?.referralFile ? [ref.referralFile] : []), { fileId: r.fileId, name: r.fileName }],
    copyText: [lines[0], ...groups.flatMap((g) => [g.lead + ":", ...g.blocks.flatMap((b) => b.items.map((i) => `- ${i}`))])].join("\n"),
  };
}

/** "when was the last visit and what's the balance?" → two questions. Single questions come back as one. */
export function splitQuestion(question: string): string[] {
  const parts = question
    .split(/\?\s+(?=\S)|\s*;\s*|\s+(?:and|also|plus)\s+(?=(?:when|what|what's|whats|where|who|how|did|does|do|is|was|has|have|show|list|any|tell)\b)/i)
    .map((p) => p.trim().replace(/\?$/, ""))
    .filter((p) => p.split(/\s+/).length >= 2);
  // "when was the xray and what did it show": the second part leans on the first, so it's one question.
  if (parts.slice(1).some((p) => /\b(it|that|this|they|those|them|he|she|him|her|his|there|then)\b/i.test(p) && !/\b(x[\s-]?ray|xr|mri|ct|visit|appointment|appt|bill|balance|referr\w*|dr\.?|doctor|pm|ortho)\b/i.test(p))) return [question];
  return parts.length > 1 ? parts : [question];
}
