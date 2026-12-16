#!/usr/bin/env node
/**
 * Builds public/medications/rxterms-names.json, the bundled "common medications"
 * list behind the Medication Names type-ahead (src/components/medication-input.tsx).
 *
 * Source: NIH / National Library of Medicine RxTerms (public domain, no license
 * needed): https://lhncbc.nlm.nih.gov/MOR/RxTerms/  The monthly release zip holds
 * RxTerms<YYYYMM>.txt and RxTermsIngredients<YYYYMM>.txt.
 *
 *   node scripts/build-medications.mjs <folder with the two RxTerms txt files> [out.json]
 *
 * Output: { source, release, count, names: string[] }. Names are generic
 * (ingredient) names and brand names of prescribable products, in Title Case,
 * ordered most-common first (by how many RxTerms products carry the name) so the
 * type-ahead can rank ties. Retired and suppressed products are skipped.
 * No patient data and no network at runtime: the app only reads the built file.
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node scripts/build-medications.mjs <RxTerms folder> [out.json]");
  process.exit(1);
}
const out = process.argv[3] ?? "public/medications/rxterms-names.json";
const files = readdirSync(dir);
const termsFile = files.find((f) => /^RxTerms\d{6}\.txt$/.test(f));
const ingFile = files.find((f) => /^RxTermsIngredients\d{6}\.txt$/.test(f));
if (!termsFile || !ingFile) throw new Error("RxTerms and RxTermsIngredients txt files not found in " + dir);
const release = termsFile.match(/(\d{6})/)[1];

const rows = (f) => readFileSync(join(dir, f), "utf8").split(/\r?\n/).filter(Boolean).slice(1).map((l) => l.split("|"));

const ingredients = new Map();
for (const [rxcui, name] of rows(ingFile)) {
  const key = name.trim().toLowerCase();
  if (!key) continue;
  const list = ingredients.get(rxcui) ?? [];
  if (!list.includes(key)) list.push(key);
  ingredients.set(rxcui, list);
}

const SMALL = new Set(["and", "of", "in", "with", "for", "the"]);
function title(s) {
  return s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^|[\s\/(\-])([a-z])/g, (m, p, c, i) => {
      const word = s.toLowerCase().slice(i + p.length).split(/[\s\/)]/)[0];
      return i > 0 && SMALL.has(word) ? m : p + c.toUpperCase();
    });
}

const counts = new Map();
// Injectables count a quarter as much so everyday pills, liquids and creams rank first.
const bump = (name, route) => counts.set(name, (counts.get(name) ?? 0) + (route === "Injectable" ? 0.25 : 1));
for (const r of rows(termsFile)) {
  const [rxcui, , tty, , , , brand, , route, , , suppress, , retired] = r;
  if (retired === "Y" || suppress) continue;
  if (tty === "SCD" || tty === "SBD") {
    const ings = ingredients.get(rxcui);
    if (ings?.length && ings.length <= 4) bump(title([...ings].sort().join(" / ")), route);
  }
  if ((tty === "SBD" || tty === "BPCK") && brand && brand.trim()) bump(title(brand), route);
}

// Medications a chiropractic office sees all the time are ranked first (and kept even
// if RxTerms no longer lists the brand). Everything else follows by product count.
const COMMON = [
  "Ibuprofen", "Naproxen", "Meloxicam", "Acetaminophen", "Aspirin", "Diclofenac", "Celecoxib", "Etodolac", "Ketorolac", "Nabumetone",
  "Cyclobenzaprine", "Methocarbamol", "Tizanidine", "Baclofen", "Carisoprodol", "Metaxalone", "Orphenadrine", "Gabapentin", "Pregabalin",
  "Tramadol", "Hydrocodone / Acetaminophen", "Oxycodone", "Oxycodone / Acetaminophen", "Prednisone", "Methylprednisolone", "Dexamethasone",
  "Lisinopril", "Amlodipine", "Losartan", "Metoprolol", "Atorvastatin", "Simvastatin", "Rosuvastatin", "Hydrochlorothiazide", "Metformin",
  "Levothyroxine", "Omeprazole", "Pantoprazole", "Famotidine", "Sertraline", "Escitalopram", "Fluoxetine", "Citalopram", "Bupropion",
  "Trazodone", "Duloxetine", "Amitriptyline", "Alprazolam", "Lorazepam", "Clonazepam", "Zolpidem", "Albuterol", "Montelukast", "Cetirizine",
  "Loratadine", "Diphenhydramine", "Clopidogrel", "Warfarin", "Apixaban", "Rivaroxaban", "Insulin Glargine", "Semaglutide", "Tirzepatide",
  "Vitamin D", "Cholecalciferol", "Vitamin B12", "Melatonin", "Magnesium", "Fish Oil", "Turmeric", "Glucosamine / Chondroitin",
  "Advil", "Motrin", "Aleve", "Tylenol", "Mobic", "Flexeril", "Skelaxin", "Soma", "Zanaflex", "Robaxin", "Norco", "Percocet", "Ultram", "Neurontin",
  "Lyrica", "Celebrex", "Voltaren", "Toradol", "Medrol", "Lipitor", "Zocor", "Crestor", "Synthroid", "Zoloft", "Lexapro", "Xanax", "Ativan",
  "Klonopin", "Ambien", "Ozempic", "Mounjaro", "Eliquis", "Xarelto", "Plavix", "Coumadin", "Prilosec", "Nexium", "Zyrtec", "Claritin", "Benadryl",
];
for (const n of COMMON) if (!counts.has(n)) counts.set(n, 0.01);
const commonRank = new Map(COMMON.map((n, i) => [n, i]));
const names = [...counts.entries()]
  .filter(([n]) => n.length >= 3 && n.length <= 80 && !/[{}]/.test(n) && !/vaccine|immunoglobulin|antivenom|toxoid|antigen|allergenic/i.test(n))
  .sort((a, b) => (commonRank.get(a[0]) ?? 1e9) - (commonRank.get(b[0]) ?? 1e9) || b[1] - a[1] || a[0].localeCompare(b[0]))
  .map(([n]) => n);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ source: "NIH NLM RxTerms", release, count: names.length, names }) + "\n");
console.log("wrote", out, names.length, "names, release", release);
