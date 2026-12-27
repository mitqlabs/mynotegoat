/**
 * IMG-01 / IMG-02 for MRI / CT and X-Ray findings typed into NoteGoat.
 *  - ALL CAPS radiology lines become sentence case (same words; levels like
 *    C5-6 / L5-S1 and terms like MRI stay capitalized, units stay lowercase).
 *  - "MRI OF THE LUMBAR SPINE ..." / "X-RAY OF CERVICAL SPINE (...)" headers
 *    become "Lumbar:" / "Cervical:".
 * Lines that are already mixed case are left exactly as written. Pure.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";

const HEADER =
  /^[ \t]*(?:MRI|MRA|CT|X[- ]?RAYS?)(?:[ \t]+SCAN)?[ \t]+OF[ \t]+(?:THE[ \t]+)?((?:LEFT|RIGHT|BILATERAL)[ \t]+)?(CERVICAL|THORACIC|LUMBOSACRAL|LUMBAR|SACRUM|COCCYX|BRAIN|HEAD|SHOULDER|ELBOW|WRIST|HAND|HIP|KNEE|ANKLE|FOOT|CHEST|PELVIS)(?:[ \t]+(?:SPINE|JOINT))?(?![ \t]*(?:,|&|AND\b))[^\n]*$/i;

const KEEP_UPPER = ["MRI", "MRA", "CT", "ACL", "PCL", "MCL", "LCL", "TFCC", "SLAP", "AP", "STIR"];
const PROPER = ["Schmorl", "Baker", "Tarlov", "Modic", "Hoffa", "Bankart", "Hill-Sachs"];

function titleWords(text: string): string {
  return text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function isAllCaps(line: string): boolean {
  const letters = line.replace(/\b[CTLS]\d{1,2}(?:\s*-\s*[CTLS]?\d{1,2})?\b/g, "").replace(/[^A-Za-z]/g, "");
  return letters.length >= 6 && letters === letters.toUpperCase();
}

function sentenceCaseLine(line: string): string {
  let out = line.toLowerCase().replace(/(^\s*(?:\d+[.)]\s*|[-•*]\s*)?|[.!?]\s+|:\s+)([a-z])/g, (_m, lead: string, ch: string) => lead + ch.toUpperCase());
  out = out.replace(/\b([ctls])(\d{1,2})((?:\s*-\s*)([ctls]?)(\d{1,2}))?\b/gi, (m) => m.toUpperCase());
  for (const word of KEEP_UPPER) out = out.replace(new RegExp("\\b" + word + "\\b", "gi"), word);
  for (const word of PROPER) out = out.replace(new RegExp("\\b" + word + "\\b", "gi"), word);
  out = out.replace(/\b(i{2,3}|iv)\b/gi, (m) => m.toUpperCase());
  return out.replace(/(\d)\s*(MM|CM)\b/gi, (m, d: string, unit: string) => m.slice(0, m.length - unit.length) + unit.toLowerCase());
}

export function normalizeImagingFindingsText(text: string): string {
  let headerChanged = false;
  let caseChanged = false;
  const out = (text ?? "")
    .split("\n")
    .map((line) => {
      const header = HEADER.exec(line);
      if (header) {
        headerChanged = true;
        return titleWords(`${header[1] ?? ""}${header[2]}`.replace(/\s+/g, " ")) + ":";
      }
      if (!isAllCaps(line)) return line;
      const next = sentenceCaseLine(line);
      if (next !== line) caseChanged = true;
      return next;
    })
    .join("\n");
  if (caseChanged) noteTitsRule("IMG-01");
  if (headerChanged) noteTitsRule("IMG-02");
  return out;
}
