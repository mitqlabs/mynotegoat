/**
 * Automatic clinical ordering for a patient's diagnosis code list
 * (casemate.patient-diagnoses.v1) as used by the G.O.A.T.+ diagnosis tools.
 * Pure and deterministic — no I/O.
 *
 * Mike's rule (2026-12-22): every code, including manually added ones, lands
 * in its right spot instead of being tacked onto the bottom.
 *
 *  1. Top-down by region:
 *     Vehicle/MVA → Headaches/Head → Cervical → Thoracic → Lumbar/Lumbosacral →
 *     Shoulder → Elbow → Wrist/Hand → Hip → Knee → Ankle/Foot → other.
 *  2. Within a region:
 *     S codes (sprains/strains/injuries) first, then structural/specific M
 *     pathology (disc M50/M51, M23, M75, effusion M25.4x, stenosis M48,
 *     radiculopathy M54.1x/M54.4), then other M codes, then general pain
 *     (M25.5x, M54.2, M54.5, M54.6), then segmental dysfunction (M99.0x).
 *  3. Stable: codes with the same region and tier keep their original order.
 *     Unrecognized codes keep their relative order at the end.
 *     Nothing is dropped or duplicated.
 */

export const DIAGNOSIS_REGION_ORDER = [
  "vehicle",
  "head",
  "cervical",
  "thoracic",
  "lumbar",
  "shoulder",
  "elbow",
  "wrist_hand",
  "hip",
  "knee",
  "ankle_foot",
  "other",
] as const;

export type DiagnosisRegion = (typeof DIAGNOSIS_REGION_ORDER)[number];

const OTHER_REGION = DIAGNOSIS_REGION_ORDER.indexOf("other");

function normalizeCode(code: string): string {
  return (code ?? "").replace(/[\s.]/g, "").toUpperCase();
}

/** S-code block number, e.g. S93.492A -> 93. Returns null for non-S codes. */
function sBlock(key: string): number | null {
  const m = /^S(\d\d)/.exec(key);
  return m ? Number(m[1]) : null;
}

/** Region digit of spine M codes: M47.x2, M51.x6, M48.06, M99.01 ... the last digit of the code's numeric body. */
function spineRegionDigit(key: string, prefix: string): string | null {
  if (!key.startsWith(prefix)) return null;
  const body = key.slice(prefix.length).replace(/[A-Z]+$/, "");
  return body.length ? body[body.length - 1] : null;
}

function regionFromCode(code: string): DiagnosisRegion | null {
  const key = normalizeCode(code);
  if (!key) return null;

  if (/^V\d\d/.test(key)) return "vehicle";
  if (key.startsWith("G44") || key.startsWith("R51") || key.startsWith("S06")) return "head";

  const s = sBlock(key);
  if (s !== null) {
    if (s <= 9) return "head";
    if (s <= 19) return "cervical";
    if (s <= 29) return "thoracic";
    if (s <= 39) return "lumbar";
    if (s <= 49) return "shoulder";
    if (s <= 59) return "elbow";
    if (s <= 69) return "wrist_hand";
    if (s <= 79) return "hip";
    if (s <= 89) return "knee";
    if (s <= 99) return "ankle_foot";
  }

  if (key.startsWith("M50")) return "cervical";

  if (key.startsWith("M51")) {
    const d = spineRegionDigit(key, "M51");
    if (d === "4" || d === "5") return "thoracic";
    if (d === "6" || d === "7") return "lumbar";
    return null;
  }

  if (key.startsWith("M54")) {
    const rest = key.slice(3);
    if (rest.startsWith("2")) return "cervical";
    if (rest.startsWith("6")) return "thoracic";
    if (rest.startsWith("5") || rest.startsWith("4") || rest.startsWith("3")) return "lumbar";
    if (rest.startsWith("1")) {
      const d = rest[1];
      if (d === "2" || d === "3") return "cervical";
      if (d === "4" || d === "5") return "thoracic";
      if (d === "6" || d === "7" || d === "8") return "lumbar";
    }
    return null;
  }

  if (key.startsWith("M47")) {
    const d = spineRegionDigit(key, "M47");
    if (d === "1" || d === "2" || d === "3") return "cervical";
    if (d === "4" || d === "5") return "thoracic";
    if (d === "6" || d === "7" || d === "8") return "lumbar";
    return null;
  }

  if (key.startsWith("M48")) {
    // M48.0x spinal stenosis: 1-3 cervical, 4-5 thoracic, 6-8 lumbar/sacral
    const d = spineRegionDigit(key, "M48");
    if (d === "1" || d === "2" || d === "3") return "cervical";
    if (d === "4" || d === "5") return "thoracic";
    if (d === "6" || d === "7" || d === "8") return "lumbar";
    return null;
  }

  if (key.startsWith("M99")) {
    // M99.0x segmental dysfunction / M99.5x disc stenosis of neural canal:
    // 1 cervical, 2 thoracic, 3 lumbar, 4 sacral
    const d = spineRegionDigit(key, "M99");
    if (d === "1") return "cervical";
    if (d === "2") return "thoracic";
    if (d === "3" || d === "4") return "lumbar";
    return null;
  }

  if (key.startsWith("M53")) {
    // Dorsopathies: M53.0 cervicocranial, M53.1 cervicobrachial, M53.82 other dorsopathies cervical ...
    const d = spineRegionDigit(key, "M53");
    if (key.startsWith("M530") || key.startsWith("M531")) return "cervical";
    if (d === "2" || d === "3") return "cervical";
    if (d === "4" || d === "5") return "thoracic";
    if (d === "6" || d === "7" || d === "8") return "lumbar";
    return null;
  }

  if (key.startsWith("M75")) return "shoulder";
  if (key.startsWith("M770") || key.startsWith("M771")) return "elbow";
  if (key.startsWith("M23")) return "knee";

  if (key.startsWith("M25") && key.length >= 6) {
    const site = key[4];
    if (site === "1") return "shoulder";
    if (site === "2") return "elbow";
    if (site === "3" || site === "4") return "wrist_hand";
    if (site === "5") return "hip";
    if (site === "6") return "knee";
    if (site === "7") return "ankle_foot";
    return null;
  }

  if (key.startsWith("M24") && key.length >= 6) {
    const site = key[4];
    if (site === "1") return "shoulder";
    if (site === "2") return "elbow";
    if (site === "3" || site === "4") return "wrist_hand";
    if (site === "5") return "hip";
    if (site === "6") return "knee";
    if (site === "7") return "ankle_foot";
    return null;
  }

  return null;
}

const DESCRIPTION_REGIONS: Array<[DiagnosisRegion, RegExp]> = [
  ["vehicle", /\b(motor vehicle|vehicle|mva|car driver|car passenger|traffic accident|collision)\b/i],
  ["head", /\b(headache|headaches|migraine|concussion|head injury|postconcussional)\b/i],
  ["lumbar", /\b(lumbar|lumbosacral|low back|sacral|sacrum|sciatica)\b/i],
  ["thoracic", /\b(thoracic|mid back|midback|upper back)\b/i],
  ["cervical", /\b(cervical|neck)\b/i],
  ["shoulder", /\bshoulder\b/i],
  ["elbow", /\belbow\b/i],
  ["wrist_hand", /\b(wrist|hand|finger|fingers|thumb)\b/i],
  ["hip", /\bhip\b/i],
  ["knee", /\bknee\b/i],
  ["ankle_foot", /\b(ankle|foot|feet|toe|toes)\b/i],
];

function regionFromDescription(description?: string): DiagnosisRegion | null {
  const d = (description ?? "").trim();
  if (!d) return null;
  for (const [region, re] of DESCRIPTION_REGIONS) {
    if (re.test(d)) return region;
  }
  return null;
}

export function diagnosisRegionOf(item: { code: string; description?: string; group?: string }): DiagnosisRegion {
  // Code first; then the proposal's region group (e.g. a Cervical bundle's "M62.838"
  // muscle spasm, whose own code/description carry no region); then description.
  const fromGroup = item.group && !/^(existing|additional|specialist report.*)$/i.test(item.group.trim())
    ? regionFromDescription(item.group)
    : null;
  return regionFromCode(item.code) ?? fromGroup ?? regionFromDescription(item.description) ?? "other";
}

/**
 * Within-region tier:
 *  0 S codes
 *  1 structural / specific M pathology
 *  2 other M codes and G/R codes (e.g. muscle spasm M62.83x, G44 headaches)
 *  3 general pain
 *  4 segmental dysfunction M99.0x
 *  5 anything else
 */
function tierOf(item: { code: string; description?: string }): number {
  const key = normalizeCode(item.code);
  if (key.startsWith("S")) return 0;
  if (key.startsWith("M")) {
    if (/^M99[05]/.test(key)) return key.startsWith("M990") ? 4 : 1;
    if (
      key.startsWith("M50") ||
      key.startsWith("M51") ||
      key.startsWith("M23") ||
      key.startsWith("M75") ||
      key.startsWith("M48") ||
      key.startsWith("M47") ||
      /^M254/.test(key) ||
      /^M541/.test(key) ||
      /^M54[34]/.test(key) ||
      key.startsWith("M770") ||
      key.startsWith("M771")
    ) {
      return 1;
    }
    if (/^M255/.test(key) || /^M54[256]/.test(key)) return 3;
    return 2;
  }
  if (key.startsWith("G") || key.startsWith("R")) return 2;
  if (key.startsWith("V")) return 0;
  return 5;
}

/**
 * New array ordered top-down by region, then by within-region tier, stable
 * for ties. Never drops or duplicates entries.
 */
export function sortDiagnosisCodes<T extends { code: string; description?: string }>(items: readonly T[]): T[] {
  const decorated = items.map((item, index) => {
    const region = DIAGNOSIS_REGION_ORDER.indexOf(diagnosisRegionOf(item));
    return { item, index, region, tier: region === OTHER_REGION ? 0 : tierOf(item) };
  });
  decorated.sort((a, b) => a.region - b.region || a.tier - b.tier || a.index - b.index);
  return decorated.map((d) => d.item);
}

function rankOf(item: { code: string; description?: string; group?: string }): [number, number] {
  const region = DIAGNOSIS_REGION_ORDER.indexOf(diagnosisRegionOf(item));
  return [region, region === OTHER_REGION ? 0 : tierOf(item)];
}

/**
 * Insert `additions` into an already clinically ordered list, each at its
 * correct spot, WITHOUT reordering the existing entries relative to each
 * other (existing entries may carry region context, e.g. bundle grouping,
 * that their bare code/description no longer shows).
 */
export function insertDiagnosesInOrder<T extends { code: string; description?: string; group?: string }>(
  ordered: readonly T[],
  additions: readonly T[],
): T[] {
  const out = [...ordered];
  for (const add of additions) {
    const [r, t] = rankOf(add);
    if (r === OTHER_REGION) {
      out.push(add);
      continue;
    }
    let at = out.length;
    for (let i = 0; i < out.length; i++) {
      const [ri, ti] = rankOf(out[i]);
      if (ri > r || (ri === r && ti > t)) {
        at = i;
        break;
      }
    }
    // Place after existing entries of the same region and tier (stable).
    while (at < out.length) {
      const [ri, ti] = rankOf(out[at]);
      if (ri === r && ti === t) at++;
      else break;
    }
    out.splice(at, 0, add);
  }
  return out;
}
