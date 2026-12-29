import { encounters as seedEncounters } from "@/lib/mock-data";
import { type MacroAnswerMap } from "@/lib/macro-templates";
import { notifyChange } from "@/lib/local-sync";
import { bigCacheUsesIdb } from "@/lib/big-cache";
import { canonicalJson, createNoteWriteQueue, type NoteWriteQueue } from "@/lib/note-write-queue";
import { fullyLoadedNoteIds, isDirectCloudNote, isUnverifiedEmptyNote, noteTextIsEmpty } from "@/lib/encounter-note-load-state";

export const encounterSections = [
  "subjective",
  "objective",
  "assessment",
  "plan",
] as const;

export type EncounterSection = (typeof encounterSections)[number];

export interface EncounterDiagnosisEntry {
  id: string;
  code: string;
  description: string;
  source: string;
}

export interface EncounterChargeEntry {
  id: string;
  treatmentMacroId?: string;
  /**
   * If set, this charge was adopted or created by the option-linked charge
   * pipeline for the referenced macro run. Reconciliation uses this as the
   * signal that it is allowed to delete or update the row when macro-run
   * answers change. Charges without this field are considered "user-owned"
   * (manually added or billing-macro-added) and left untouched by the
   * reconciler. Once reconciliation adopts a charge, the field remains set
   * until the charge is removed.
   */
  linkedMacroRunId?: string;
  name: string;
  procedureCode: string;
  unitPrice: number;
  units: number;
}

export interface EncounterMacroRunRecord {
  id: string;
  section: EncounterSection;
  macroId: string;
  macroName: string;
  body: string;
  answers: MacroAnswerMap;
  generatedText: string;
  createdAt: string;
  updatedAt: string;
}

export interface EncounterNoteRecord {
  id: string;
  patientId: string;
  patientName: string;
  provider: string;
  appointmentType: string;
  encounterDate: string;
  startTime: string;
  /** Stable id of the appointment this encounter was created from
   *  (when applicable). The patient page used to join encounters to
   *  appointments purely by date + type, which orphaned the link any
   *  time the appointment date drifted or got rebuilt. With this set,
   *  the join can match by id first and only fall back to date+type
   *  for legacy encounters (created before this field existed). */
  appointmentId?: string;
  soap: Record<EncounterSection, string>;
  macroRuns: EncounterMacroRunRecord[];
  diagnoses: EncounterDiagnosisEntry[];
  charges: EncounterChargeEntry[];
  signed: boolean;
  signedAt: string;
  createdAt: string;
  updatedAt: string;
  /**
   * False when this record came from the lightweight office-wide summary query
   * (which omits `soap` and `macro_runs` to avoid downloading 3,000+ full SOAP
   * notes on login/boot). Undefined or true means full SOAP & macroRuns are
   * loaded and safe to display and write back to Supabase.
   *
   * IRONCLAD DATA-LOSS RULE: A record with `soapHydrated === false` must NEVER
   * be upserted to Supabase or allowed to overwrite a hydrated copy's SOAP.
   */
  soapHydrated?: boolean;
}

/** True when full `soap` and `macroRuns` are loaded on this record. */
export function isNoteSoapHydrated(
  note: Pick<EncounterNoteRecord, "soapHydrated"> | null | undefined,
): boolean {
  return note != null && note.soapHydrated !== false;
}

/** Max number of patients whose full SOAP/macroRuns stay hydrated in memory/cache. */
export const MAX_HYDRATED_PATIENTS = 10;

/**
 * Strip full `soap` and `macroRuns` from a hydrated note so it becomes a tiny
 * summary-only record (`soapHydrated: false`). Never mutates the input.
 */
export function dehydrateNoteToSummary(note: EncounterNoteRecord): EncounterNoteRecord {
  if (!isNoteSoapHydrated(note)) return note;
  return {
    ...note,
    soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macroRuns: [],
    soapHydrated: false,
  };
}

/**
 * Pure LRU eviction helper: given a list of encounter notes and the ordered
 * list of recently-hydrated patient IDs (oldest first, most-recent last),
 * dehydrate notes belonging to the oldest patients beyond `maxPatients`
 * back to summary-only — SKIPPING any patient that has a note in
 * `protectedNoteIds` (pending/unsaved cloud writes).
 *
 * Returns the updated notes list, the evicted patient IDs, and the trimmed LRU.
 */
export function evictHydratedPatientsLru(
  records: EncounterNoteRecord[],
  recentPatientIds: readonly string[],
  maxPatients = MAX_HYDRATED_PATIENTS,
  protectedNoteIds: ReadonlySet<string> = new Set(),
): {
  records: EncounterNoteRecord[];
  evictedPatientIds: string[];
  nextRecentPatientIds: string[];
} {
  // Deduplicate keeping last occurrence (most recent).
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (let i = recentPatientIds.length - 1; i >= 0; i--) {
    const pid = recentPatientIds[i];
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    deduped.push(pid);
  }
  deduped.reverse();

  if (deduped.length <= maxPatients) {
    return { records, evictedPatientIds: [], nextRecentPatientIds: deduped };
  }

  // Patients with any pending/unsaved note cannot be evicted.
  const protectedPatients = new Set<string>();
  if (protectedNoteIds.size > 0) {
    for (const r of records) {
      if (protectedNoteIds.has(r.id)) protectedPatients.add(r.patientId);
    }
  }

  const evicted = new Set<string>();
  const kept: string[] = [];
  const overage = deduped.length - maxPatients;
  for (const pid of deduped) {
    if (evicted.size < overage && !protectedPatients.has(pid)) {
      evicted.add(pid);
    } else {
      kept.push(pid);
    }
  }

  if (evicted.size === 0) {
    return { records, evictedPatientIds: [], nextRecentPatientIds: kept };
  }

  let changed = false;
  const nextRecords = records.map((rec) => {
    if (evicted.has(rec.patientId) && isNoteSoapHydrated(rec)) {
      changed = true;
      return dehydrateNoteToSummary(rec);
    }
    return rec;
  });

  return {
    records: changed ? nextRecords : records,
    evictedPatientIds: Array.from(evicted),
    nextRecentPatientIds: kept,
  };
}

const STORAGE_KEY = "casemate.encounter-notes.v1";

function toUsDate(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{2}\/\d{2}\/\d{2}$/.test(trimmed)) {
    const [month, day, year] = trimmed.split("/");
    return `${month}/${day}/20${year}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${month}/${day}/${year}`;
  }
  return "";
}

function splitLegacyEncounterDate(raw: string) {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2}\s?(?:AM|PM))$/i);
  if (!match) {
    return {
      encounterDate: toUsDate(trimmed) || "",
      startTime: "",
    };
  }
  return {
    encounterDate: toUsDate(match[1]) || "",
    startTime: "",
  };
}

function nowIso() {
  return new Date().toISOString();
}

function defaultSoapBySection(): Record<EncounterSection, string> {
  return {
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
  };
}

function createSeedRecords(): EncounterNoteRecord[] {
  return seedEncounters.map((entry) => {
    const { encounterDate, startTime } = splitLegacyEncounterDate(entry.encounterDate);
    const timestamp = nowIso();
    return {
      id: entry.id,
      patientId: entry.patientId,
      patientName: entry.patientName,
      provider: entry.provider,
      appointmentType: entry.appointmentType,
      encounterDate,
      startTime,
      soap: defaultSoapBySection(),
      macroRuns: [],
      diagnoses: [],
      charges: [],
      signed: entry.signed,
      signedAt: "",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  });
}

function normalizeDiagnosis(value: unknown): EncounterDiagnosisEntry | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const row = value as Partial<EncounterDiagnosisEntry>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  const code = typeof row.code === "string" ? row.code.trim().toUpperCase() : "";
  const description = typeof row.description === "string" ? row.description.trim() : "";
  const source = typeof row.source === "string" ? row.source.trim() : "Manual";
  if (!id || !code || !description) {
    return null;
  }
  return {
    id,
    code,
    description,
    source,
  };
}

function normalizeCharge(value: unknown): EncounterChargeEntry | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const row = value as Partial<EncounterChargeEntry>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const procedureCode = typeof row.procedureCode === "string" ? row.procedureCode.trim().toUpperCase() : "";
  if (!id || !name || !procedureCode) {
    return null;
  }
  const unitPrice = typeof row.unitPrice === "number" && Number.isFinite(row.unitPrice) ? Math.max(0, row.unitPrice) : 0;
  const units =
    typeof row.units === "number" && Number.isFinite(row.units)
      ? Math.max(1, Math.round(row.units))
      : 1;
  return {
    id,
    treatmentMacroId: typeof row.treatmentMacroId === "string" ? row.treatmentMacroId : undefined,
    linkedMacroRunId: typeof row.linkedMacroRunId === "string" ? row.linkedMacroRunId : undefined,
    name,
    procedureCode,
    unitPrice,
    units,
  };
}

function normalizeSoap(value: unknown) {
  const defaults = defaultSoapBySection();
  if (!value || typeof value !== "object") {
    return defaults;
  }
  const row = value as Partial<Record<EncounterSection, unknown>>;
  return {
    subjective: typeof row.subjective === "string" ? row.subjective : defaults.subjective,
    objective: typeof row.objective === "string" ? row.objective : defaults.objective,
    assessment: typeof row.assessment === "string" ? row.assessment : defaults.assessment,
    plan: typeof row.plan === "string" ? row.plan : defaults.plan,
  };
}

function normalizeMacroRun(value: unknown): EncounterMacroRunRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const row = value as Partial<EncounterMacroRunRecord>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  const section = row.section;
  const macroId = typeof row.macroId === "string" ? row.macroId.trim() : "";
  const macroName = typeof row.macroName === "string" ? row.macroName.trim() : "";
  const body = typeof row.body === "string" ? row.body : "";
  const generatedText = typeof row.generatedText === "string" ? row.generatedText : "";
  const answers =
    row.answers && typeof row.answers === "object"
      ? Object.entries(row.answers).reduce<MacroAnswerMap>((accumulator, [key, rawValue]) => {
          if (typeof rawValue === "string") {
            accumulator[key] = rawValue;
            return accumulator;
          }
          if (Array.isArray(rawValue)) {
            const normalizedValues = rawValue
              .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
              .filter((entry) => entry.length > 0);
            accumulator[key] = normalizedValues;
          }
          return accumulator;
        }, {})
      : {};
  if (
    !id ||
    !macroId ||
    !macroName ||
    !generatedText ||
    !section ||
    !encounterSections.includes(section)
  ) {
    return null;
  }
  return {
    id,
    section,
    macroId,
    macroName,
    body,
    answers,
    generatedText,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : nowIso(),
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : nowIso(),
  };
}

function normalizeRecord(value: unknown): EncounterNoteRecord | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const row = value as Partial<EncounterNoteRecord>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  const patientId = typeof row.patientId === "string" ? row.patientId.trim() : "";
  const patientName = typeof row.patientName === "string" ? row.patientName.trim() : "";
  const provider = typeof row.provider === "string" ? row.provider.trim() : "";
  const appointmentType = typeof row.appointmentType === "string" ? row.appointmentType.trim() : "";
  const encounterDate = typeof row.encounterDate === "string" ? toUsDate(row.encounterDate) : "";
  if (!id || !patientId || !patientName || !provider || !appointmentType || !encounterDate) {
    return null;
  }

  const appointmentId =
    typeof row.appointmentId === "string" ? row.appointmentId.trim() : "";
  return {
    id,
    patientId,
    patientName,
    provider,
    appointmentType,
    encounterDate,
    startTime: "",
    appointmentId: appointmentId || undefined,
    soap: normalizeSoap(row.soap),
    macroRuns: Array.isArray(row.macroRuns)
      ? row.macroRuns.map(normalizeMacroRun).filter((entry): entry is EncounterMacroRunRecord => Boolean(entry))
      : [],
    diagnoses: Array.isArray(row.diagnoses)
      ? row.diagnoses.map(normalizeDiagnosis).filter((entry): entry is EncounterDiagnosisEntry => Boolean(entry))
      : [],
    charges: Array.isArray(row.charges)
      ? row.charges.map(normalizeCharge).filter((entry): entry is EncounterChargeEntry => Boolean(entry))
      : [],
    signed: row.signed === true,
    signedAt: typeof row.signedAt === "string" ? row.signedAt : "",
    createdAt: typeof row.createdAt === "string" ? row.createdAt : nowIso(),
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : nowIso(),
    ...(row.soapHydrated === false ? { soapHydrated: false } : {}),
  };
}

export function loadEncounterNoteRecords() {
  if (typeof window === "undefined") {
    return [];
  }

  // A cache write waiting for idle time: that's the newest local copy.
  if (pendingLocal) {
    for (const rec of pendingLocal) {
      if (isNoteSoapHydrated(rec) && !noteTextIsEmpty(rec)) markEncounterNoteLoaded(rec.id);
    }
    return pendingLocal.slice();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    // Same string as last time (the IndexedDB mirror hands back the same value): skip re-parsing
    // thousands of notes. Every hook instance used to re-parse the whole cache on every save.
    if (raw === parsedMemo.raw) return parsedMemo.records.slice();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const records = parsed
      .map(normalizeRecord)
      .filter((entry): entry is EncounterNoteRecord => Boolean(entry));
    // A hydrated cache copy with text was loaded in full at some point.
    for (const rec of records) {
      if (isNoteSoapHydrated(rec) && !noteTextIsEmpty(rec)) markEncounterNoteLoaded(rec.id);
    }
    parsedMemo = { raw, records };
    return records.slice();
  } catch {
    return [];
  }
}

let parsedMemo: { raw: string | null; records: EncounterNoteRecord[] } = { raw: null, records: [] };
/** Records saved but not yet written to the local cache (IndexedDB mode writes on idle). */
let pendingLocal: EncounterNoteRecord[] | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSince = 0;
const LOCAL_WRITE_DEBOUNCE_MS = 800;
const LOCAL_WRITE_MAX_WAIT_MS = 5000;

/** Write the local cache now: prune, serialize once, store, then clear the saved notes' drafts. */
function writeLocalCache(records: EncounterNoteRecord[], changedIds: Set<string> | null): boolean {
  const localSubset = pruneForLocalStorage(records);
  let ok = true;
  try {
    const raw = JSON.stringify(localSubset);
    window.localStorage.setItem(STORAGE_KEY, raw);
    parsedMemo = { raw, records: localSubset };
  } catch (err) {
    ok = false;
    console.error("[encounter-notes] local cache write failed (cloud save continues):", err);
  }
  // Committed → clear the crash-safe drafts of the notes that changed (not every note on file).
  if (ok) {
    try {
      for (const record of records) {
        if (changedIds && !changedIds.has(record.id)) continue;
        for (const section of encounterSections) {
          const safeId = record.id.replace(/[^a-zA-Z0-9_-]/g, "");
          const safeSection = section.replace(/[^a-zA-Z0-9_-]/g, "");
          window.localStorage.removeItem(`casemate.draft.v1.${safeId}.${safeSection}`);
        }
      }
    } catch {
      // Non-fatal — scanDrafts GC will clean up on next app load.
    }
  }
  return ok;
}

const pendingChanged = new Set<string>();
function flushPendingLocal() {
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  const recs = pendingLocal;
  if (!recs) return;
  const changed = new Set(pendingChanged);
  pendingChanged.clear();
  writeLocalCache(recs, changed);
  pendingLocal = null;
  pendingSince = 0;
}

/** Write any waiting local cache now (page hide, tests). */
export function flushEncounterNotesLocalCache() {
  flushPendingLocal();
}

function scheduleLocalWrite(records: EncounterNoteRecord[], changed: string[]) {
  pendingLocal = records;
  changed.forEach((id) => pendingChanged.add(id));
  if (!pendingSince) pendingSince = Date.now();
  if (pendingTimer) clearTimeout(pendingTimer);
  const wait = Math.max(0, Math.min(LOCAL_WRITE_DEBOUNCE_MS, LOCAL_WRITE_MAX_WAIT_MS - (Date.now() - pendingSince)));
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(flushPendingLocal, { timeout: 2000 });
    else flushPendingLocal();
  }, wait);
  if (!flushHooked) {
    flushHooked = true;
    window.addEventListener("pagehide", flushPendingLocal);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushPendingLocal();
    });
  }
}
let flushHooked = false;

let previousNotesById: Map<string, EncounterNoteRecord> = new Map();

/**
 * Max number of days to keep encounters cached in localStorage.
 * Older encounters are still safe in the cloud — they just won't
 * take up localStorage space.  This prevents the 5 MB quota from
 * filling up as the encounter list grows over months/years.
 */
const LOCAL_CACHE_DAYS_LS = 90;
// Hard byte ceiling on the encounter-notes localStorage blob. The full
// localStorage quota is ~5 MB; we need to leave room for patients,
// appointments, macros, templates, draft-recovery keys, the safety
// backup, and every other casemate.* key. 1.25 MB is generous for
// encounter notes specifically.
const LOCAL_CACHE_MAX_BYTES_LS = 1_250_000;
// Hard ceiling on encounter count regardless of date. Above this we
// keep only the most-recent N. Everything else still lives in the
// cloud table and can be fetched on demand.
const LOCAL_CACHE_MAX_RECORDS_LS = 100;

function encounterDateStamp(r: EncounterNoteRecord): number {
  const match = r.encounterDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return 0;
  return new Date(
    Number(match[3]),
    Number(match[1]) - 1,
    Number(match[2]),
  ).getTime();
}

/**
 * Return only the encounters that are safe to cache locally. Three
 * trimming passes so we never hit QuotaExceededError on a SOAP save:
 *   1. Drop records older than LOCAL_CACHE_DAYS
 *   2. If still more than LOCAL_CACHE_MAX_RECORDS, keep the most
 *      recent LOCAL_CACHE_MAX_RECORDS by encounter date
 *   3. If the serialized size still exceeds LOCAL_CACHE_MAX_BYTES,
 *      trim off the oldest records one-by-one until it fits
 * Dropped records remain in the cloud — only the local cache shrinks.
 */
function pruneForLocalStorage(records: EncounterNoteRecord[]): EncounterNoteRecord[] {
  const kept = pruneByBudget(records);
  // Never evict a note that isn't confirmed in the cloud yet: changed since the
  // last save, or still on the confirmation list. It stays cached until confirmed.
  loadWatch();
  const keptIds = new Set(kept.map((r) => r.id));
  const keep = records.filter((r) => {
    if (keptIds.has(r.id)) return false;
    const prior = previousNotesById.get(r.id);
    return watched.has(r.id) || (previousNotesById.size > 0 && (!prior || prior.updatedAt !== r.updatedAt));
  });
  return keep.length ? [...kept, ...keep] : kept;
}

function pruneByBudget(records: EncounterNoteRecord[]): EncounterNoteRecord[] {
  // In IndexedDB there's room for far more than localStorage's ~5 MB.
  const idb = bigCacheUsesIdb();
  const LOCAL_CACHE_DAYS = idb ? 400 : LOCAL_CACHE_DAYS_LS;
  // IndexedDB has room, but every save serializes this set: keep it a speed cache, not the archive.
  const LOCAL_CACHE_MAX_RECORDS = idb ? 1500 : LOCAL_CACHE_MAX_RECORDS_LS;
  const LOCAL_CACHE_MAX_BYTES = idb ? 12_000_000 : LOCAL_CACHE_MAX_BYTES_LS;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - LOCAL_CACHE_DAYS);
  const cutoffStamp = cutoff.getTime();

  // Pass 1: age-based prune.
  let kept = records.filter((r) => {
    const stamp = encounterDateStamp(r);
    if (stamp === 0) return true; // unparseable dates pass through
    return stamp >= cutoffStamp;
  });

  // Pass 2: count-based prune (most-recent wins).
  if (kept.length > LOCAL_CACHE_MAX_RECORDS) {
    kept = [...kept]
      .sort((a, b) => encounterDateStamp(b) - encounterDateStamp(a))
      .slice(0, LOCAL_CACHE_MAX_RECORDS);
  }

  // Pass 3: byte-budget prune. Serialize; if over budget, strip the
  // oldest record and retry until we fit. Guarantees we never exceed
  // LOCAL_CACHE_MAX_BYTES which means localStorage.setItem won't throw.
  // One serialization per record (the old loop re-serialized the whole set per dropped record).
  const sizes = new Map(kept.map((r) => [r.id, JSON.stringify(r).length + 1]));
  let total = 2;
  for (const n of sizes.values()) total += n;
  if (total <= LOCAL_CACHE_MAX_BYTES) return kept;
  kept = [...kept].sort((a, b) => encounterDateStamp(b) - encounterDateStamp(a));
  while (kept.length > 1 && total > LOCAL_CACHE_MAX_BYTES) {
    const dropped = kept.pop()!; // drop oldest
    total -= sizes.get(dropped.id) ?? 0;
  }
  const serialized = { length: total };
  if (serialized.length > LOCAL_CACHE_MAX_BYTES) {
    // Single record is somehow over budget. Keep it anyway — the caller
    // will see a quota error on setItem, but dropping it entirely means
    // the user can't see their current encounter. Better to fail the
    // write than silently hide their data.
    console.warn(
      `[encounter-notes] Single encounter exceeds localStorage budget (${serialized.length} bytes). ` +
        "The cloud copy is still safe; localStorage write may fail.",
    );
  }
  return kept;
}

export function saveEncounterNoteRecords(records: EncounterNoteRecord[]): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  // ── DATA-LOSS GUARD: refuse to wipe non-empty SOAP with empty SOAP ──
  //
  // This is the exact failure mode that destroyed Rafik's 04/02
  // encounter on 2026-06-15. The encounter had charted content;
  // a save fired with stale empty React state; the dual-write
  // upserted empty SOAP over the real chart note, and we had no
  // history table to undo it. There's no legitimate code path
  // that should turn a fully-charted encounter into a 100% empty
  // shell — if the user actually deletes the content, they do it
  // by typing/cutting in the editor (which leaves SOMETHING behind
  // even mid-edit) or by clicking Delete on the whole encounter
  // (which goes through deleteEncounter, not this path).
  //
  // For each record being saved, check the prior cloud snapshot
  // (previousNotesById). If the prior had ANY non-empty SOAP
  // section but the new record has ALL four sections empty, drop
  // that record from this save batch — keep the existing cloud
  // content intact. Log it so we can see it happen.
  //
  // Side note: this is a defensive backstop. The proper fix is
  // never to call saveEncounterNoteRecords with stale React state
  // in the first place. But until the full cloud-first migration
  // is done, this guard prevents the worst-case outcome.
  // First, preserve hydrated SOAP/macroRuns if an incoming summary-only copy
  // arrives for a note whose hydrated version is already in previousNotesById
  // at the same or newer timestamp.
  const preservedRecords = records.map((rec) => {
    if (isNoteSoapHydrated(rec)) return rec;
    const prior = previousNotesById.get(rec.id);
    if (prior && isNoteSoapHydrated(prior)) {
      const priorTime = Date.parse(prior.updatedAt) || 0;
      const recTime = Date.parse(rec.updatedAt) || 0;
      if (priorTime >= recTime) {
        return {
          ...rec,
          soap: prior.soap,
          macroRuns: prior.macroRuns,
          soapHydrated: true,
        };
      }
    }
    return rec;
  });

  const safeRecords = preservedRecords.filter((rec) => {
    // Summary-only notes keep their place in local cache (tiny) and are
    // NEVER sent to cloud upsert (filtered out before dualWrite below).
    if (!isNoteSoapHydrated(rec)) return true;
    const prior = previousNotesById.get(rec.id);
    if (!prior || !isNoteSoapHydrated(prior)) return true; // brand new encounter or prior was summary-only — keep
    const priorHasContent =
      prior.soap.subjective.trim().length > 0 ||
      prior.soap.objective.trim().length > 0 ||
      prior.soap.assessment.trim().length > 0 ||
      prior.soap.plan.trim().length > 0;
    const nextIsAllEmpty =
      rec.soap.subjective.trim().length === 0 &&
      rec.soap.objective.trim().length === 0 &&
      rec.soap.assessment.trim().length === 0 &&
      rec.soap.plan.trim().length === 0;
    if (priorHasContent && nextIsAllEmpty) {
      console.warn(
        `[encounter-notes] BLOCKED save that would wipe non-empty SOAP for encounter ${rec.id} ` +
          `(date=${rec.encounterDate}). Existing cloud content preserved. ` +
          `If this was intentional, delete the encounter or edit each section explicitly.`,
      );
      return false;
    }
    return true;
  });

  // If the guard removed everything, abort entirely — no localStorage
  // write, no cloud push. Don't churn the disk for nothing.
  if (safeRecords.length === 0 && records.length > 0) {
    return false;
  }

  // Only recent encounters are cached locally; ALL records still go to the cloud below.
  // A failed cache write must NOT stop the cloud write (see 2026-09-12 quota incident).
  // IndexedDB mode (thousands of notes): the cache write is debounced to idle time so a
  // keystroke never serializes the whole set; reads see the pending copy meanwhile.
  let localCacheOk = true;
  if (bigCacheUsesIdb()) {
    const changed = safeRecords.filter((r) => previousNotesById.get(r.id)?.updatedAt !== r.updatedAt).map((r) => r.id);
    scheduleLocalWrite(safeRecords, changed);
  } else {
    localCacheOk = writeLocalCache(safeRecords, new Set(safeRecords.filter((r) => previousNotesById.get(r.id)?.updatedAt !== r.updatedAt).map((r) => r.id)));
  }

  // Always dual-write the FULL set to cloud (not the pruned subset).
  // We don't await here because saveEncounterNoteRecords is sync for
  // backwards compatibility, but the inner function reports failures
  // through the sync status system via reportCloudWriteError. The
  // `.catch` below does NOT silently swallow — it routes any error
  // that somehow ESCAPED dualWrite's own error reporting (e.g. the
  // dynamic import throwing before dualWrite runs) into the same
  // reportCloudWriteError pipeline so the user sees the red pill.
  // Pass ONLY hydrated records to cloud upsert — summary-only records
  // (`soapHydrated === false`) must NEVER be upserted with empty SOAP.
  const hydratedSafeRecords = safeRecords.filter(isNoteSoapHydrated);
  dualWriteEncounterNotesToCloud(hydratedSafeRecords).catch((err) => {
    // Lazy-import to avoid a circular dep between encounter-notes and
    // storage-sync-interceptor. The reportCloudWriteError helper flips
    // the sync-status indicator to "error" and logs the message.
    void import("@/lib/storage-sync-interceptor").then(({ reportCloudWriteError }) => {
      reportCloudWriteError("encounter-notes dual-write (pre-run)", err);
    });
  });
  // Update the snapshot baseline from safeRecords — so the next
  // call's "did the prior have content?" check compares against
  // what we actually persisted, not what was rejected.
  for (const rec of hydratedSafeRecords) {
    const prior = previousNotesById.get(rec.id);
    // Skip the very first save after load (no baseline yet = everything looks new).
    if (previousNotesById.size > 0 && (!prior || prior.updatedAt !== rec.updatedAt)) watchNoteForCloudConfirm(rec.id);
  }
  previousNotesById = new Map(safeRecords.map((n) => [n.id, n]));
  // A hydrated note saved from this tab with text was really held here.
  for (const rec of hydratedSafeRecords) {
    if (!noteTextIsEmpty(rec)) markEncounterNoteLoaded(rec.id);
  }
  // true = local cache written too. The cloud write was attempted either way.
  return localCacheOk;
}

/**
 * Force-save ALL encounters to both localStorage and cloud (bulk upsert).
 * Used by the "Save All Encounters" button — bypasses the diff-based
 * dual-write and pushes everything unconditionally.
 */
export async function forceSaveAllEncountersToCloud(
  records: EncounterNoteRecord[],
): Promise<{ ok: boolean; count: number; error?: string }> {
  // 1. Refresh the local cache. A full browser store must not block the
  // cloud upsert below — this button exists precisely to force data into
  // the cloud, and it used to bail out here when storage was full.
  saveEncounterNoteRecords(records);

  // 2. Bulk-upsert everything to cloud, WITH visible status signals so the
  // circular G.O.A.T. button shows Saving during the write and Saved when
  // it succeeds. Without these signals the Save Encounters button looked
  // silent even when the save was working — terrifying for a user who's
  // worried their data isn't persisting.
  const { reportCloudWriteStart, reportCloudWriteSuccess, reportCloudWriteError } =
    await import("@/lib/storage-sync-interceptor");
  try {
    const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
    if (!isCloudEntityEnabled("encounterNotes")) {
      return { ok: true, count: records.length, error: "Cloud sync is disabled" };
    }
    // Only force-save hydrated notes — never overwrite cloud SOAP with unhydrated summaries.
    let hydratedRecords = records.filter(isNoteSoapHydrated);
    if (hydratedRecords.length === 0) {
      return { ok: true, count: 0 };
    }
    // Same defense as autosave: drop EMPTY copies of notes this tab never loaded
    // when the stored note has content.
    const kept: EncounterNoteRecord[] = [];
    for (const rec of hydratedRecords) {
      let blocked = false;
      try {
        blocked = await blockUnloadedEmptyOverwrite(rec);
      } catch {
        blocked = noteTextIsEmpty(rec) && !isEncounterNoteLoaded(rec.id);
      }
      if (!blocked) kept.push(rec);
    }
    hydratedRecords = kept;
    if (hydratedRecords.length === 0) {
      return { ok: true, count: 0 };
    }
    reportCloudWriteStart("Save Encounters");
    const { bulkUpsertEncounterNotesToTable } = await import("@/lib/encounter-notes-cloud");
    const result = await bulkUpsertEncounterNotesToTable(hydratedRecords);
    if (result.ok) {
      noteCloudQueue.setConfirmed(hydratedRecords);
      reportCloudWriteSuccess("Save Encounters");
    } else {
      reportCloudWriteError("Save Encounters", new Error(result.error ?? "Unknown error"));
    }
    return result;
  } catch (error) {
    console.error("[encounter-notes] force cloud save failed:", error);
    reportCloudWriteError("Save Encounters", error);
    return {
      ok: false,
      count: 0,
      error: error instanceof Error ? error.message : "Unknown cloud save error",
    };
  }
}

// ── Cloud write queue for encounter notes ──
// One batch at a time (avoids the navigator.locks "Lock broken by another
// request with the 'steal' option" contention that rapid overlapping pushes
// caused), but unlike the old single-slot queue it never DROPS a change:
//   - saves are merged per note id (latest version wins),
//   - a note only counts as saved after its upsert succeeds,
//   - failed upserts are re-queued and retried with backoff.
// The old version advanced the "last saved" snapshot before the write
// finished and let a newer save replace a queued one, which is how a
// Close could show on screen but never reach the cloud.
type CloudWriteDeps = {
  upsertEncounterNoteToTable: (note: EncounterNoteRecord) => Promise<void>;
  reportCloudWriteStart: (label: string) => void;
  reportCloudWriteSuccess: (label: string) => void;
  reportCloudWriteError: (label: string, err: unknown) => void;
  /** Test-only override for the cloud confirmation read. */
  fetchByIds?: (ids: string[]) => Promise<EncounterNoteRecord[] | null>;
};
let cloudWriteDepsPromise: Promise<CloudWriteDeps> | null = null;
let cloudWriteDepsOverride: CloudWriteDeps | null = null;
const loadCloudWriteDeps = (): Promise<CloudWriteDeps> => {
  if (cloudWriteDepsOverride) return Promise.resolve(cloudWriteDepsOverride);
  if (!cloudWriteDepsPromise) {
    cloudWriteDepsPromise = Promise.all([
      import("@/lib/encounter-notes-cloud"),
      import("@/lib/storage-sync-interceptor"),
    ]).then(([cloud, sync]) => ({
      upsertEncounterNoteToTable: cloud.upsertEncounterNoteToTable,
      reportCloudWriteStart: sync.reportCloudWriteStart,
      reportCloudWriteSuccess: sync.reportCloudWriteSuccess,
      reportCloudWriteError: sync.reportCloudWriteError,
    }));
  }
  return cloudWriteDepsPromise;
};

/** Never let autosave send a BLANK copy over one that had content, or an
 *  OLDER copy (stale state in another hook instance on this page) over a
 *  newer one this tab already saved. The age check only applies to copies
 *  this tab wrote — another device's clock may differ from ours. */
function shouldSkipCloudWrite(
  latest: EncounterNoteRecord | undefined,
  next: EncounterNoteRecord,
  latestIsLocal: boolean,
): boolean {
  if (!latest) return false;
  if (encounterContentScore(latest) > 0 && encounterContentScore(next) === 0) {
    console.warn(
      `[encounter-notes] BLOCKED a blank overwrite of encounter ${next.id} ` +
        `(${next.encounterDate}) — it had content and the new copy is empty. Keeping the cloud copy.`,
    );
    return true;
  }
  if (!latestIsLocal) return false;
  const latestTime = Date.parse(latest.updatedAt) || 0;
  const nextTime = Date.parse(next.updatedAt) || 0;
  if (latestTime > 0 && nextTime > 0 && nextTime < latestTime) {
    console.warn(
      `[encounter-notes] Skipped an older copy of encounter ${next.id} (${next.updatedAt} < ${latest.updatedAt}).`,
    );
    return true;
  }
  return false;
}

/** Same value for a cloud row and its local-cache copy when the content is the same. */
// Only the fields the cloud stores (appointmentId/startTime aren't round-tripped),
// with object keys sorted (Postgres jsonb reorders keys inside diagnoses/charges/macros).
export function encounterNoteFingerprint(note: EncounterNoteRecord): string {
  const n = normalizeRecord(note) ?? note;
  return canonicalJson({
    id: n.id, patientId: n.patientId, patientName: n.patientName, provider: n.provider,
    appointmentType: n.appointmentType, encounterDate: n.encounterDate, soap: n.soap,
    macroRuns: n.macroRuns, diagnoses: n.diagnoses, charges: n.charges, signed: n.signed,
    signedAt: n.signedAt, createdAt: n.createdAt, updatedAt: n.updatedAt,
  });
}

/**
 * Save-time defense against the "realtime partial payload" wipe: if this tab
 * is about to write an EMPTY note (no SOAP text, no macro runs) that it never
 * actually loaded, ask the cloud first. If the stored note has text or macro
 * runs, skip the write. If the cloud can't be asked, throw so the queue
 * retries later instead of risking the overwrite.
 *
 * A note this tab loaded, created, or edited is written as-is, so a user who
 * clears a note they have open still saves that change.
 * Returns true when the write must be skipped.
 */
async function blockUnloadedEmptyOverwrite(note: EncounterNoteRecord): Promise<boolean> {
  if (!noteTextIsEmpty(note)) {
    markEncounterNoteLoaded(note.id);
    return false;
  }
  if (isEncounterNoteLoaded(note.id)) return false;
  const fetchByIds =
    cloudWriteDepsOverride?.fetchByIds ?? (await import("@/lib/encounter-notes-cloud")).fetchEncounterNotesByIds;
  const rows = await fetchByIds([note.id]);
  if (rows === null) {
    throw new Error(`[encounter-notes] could not check the stored copy of ${note.id} before saving an empty note`);
  }
  const stored = rows.find((r) => r.id === note.id);
  if (!stored) {
    // New note that only exists in this tab.
    markEncounterNoteLoaded(note.id);
    return false;
  }
  if (!noteTextIsEmpty(stored)) {
    console.warn(
      `[encounter-notes] BLOCKED saving an empty copy of encounter ${note.id} (${note.encounterDate}) — ` +
        "this tab never loaded its text and the stored note has content. Stored note kept.",
    );
    return true;
  }
  markEncounterNoteLoaded(note.id);
  return false;
}

const noteCloudQueue: NoteWriteQueue<EncounterNoteRecord> = createNoteWriteQueue<EncounterNoteRecord>({
  write: async (note) => {
    if (await blockUnloadedEmptyOverwrite(note)) return;
    const deps = await loadCloudWriteDeps();
    await deps.upsertEncounterNoteToTable(note);
  },
  shouldSkip: shouldSkipCloudWrite,
  // Compare notes as the app holds them: a cloud row and its local-cache copy
  // differ in key order and normalized fields (e.g. startTime), which made
  // every cached note look changed and re-uploaded ~2,300 notes at once.
  versionOf: encounterNoteFingerprint,
  concurrency: 4,
  onBatchStart: () => {
    void loadCloudWriteDeps().then((d) => d.reportCloudWriteStart("encounter-notes auto-save"));
  },
  onBatchDone: ({ failed, firstError }) => {
    void loadCloudWriteDeps().then((d) => {
      if (failed === 0) d.reportCloudWriteSuccess("encounter-notes auto-save");
      else
        d.reportCloudWriteError(
          "encounter-notes dual-write",
          new Error(
            `[encounter-notes] ${failed} cloud write(s) failed — will retry. First reason: ${
              firstError instanceof Error ? firstError.message : String(firstError)
            }`,
          ),
        );
    });
  },
});

async function cloudNotesEnabled(): Promise<boolean> {
  if (cloudWriteDepsOverride) return true;
  const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
  return isCloudEntityEnabled("encounterNotes");
}

/** Queue every hydrated note that differs from what the cloud is known to hold. */
async function dualWriteEncounterNotesToCloud(nextRecords: EncounterNoteRecord[]): Promise<void> {
  if (!(await cloudNotesEnabled())) return;
  const hydrated = nextRecords.filter(isNoteSoapHydrated);
  if (hydrated.length === 0) return;
  noteCloudQueue.enqueue(hydrated);
}

/**
 * Save one note to the cloud and resolve once THAT version is confirmed.
 * Used by Close + Check Out so the appointment is only checked out after the
 * close has really landed. Resolves true when cloud sync is off (nothing to
 * wait for). Refuses to write summary-only (unhydrated) notes so cloud SOAP
 * can never be overwritten with empty text.
 */
export async function saveEncounterNoteToCloudNow(note: EncounterNoteRecord): Promise<boolean> {
  if (!isNoteSoapHydrated(note)) {
    console.error(
      `[encounter-notes] BLOCKED saveEncounterNoteToCloudNow for unhydrated summary note (${note.id}).`,
    );
    return false;
  }
  if (!(await cloudNotesEnabled())) return true;
  return noteCloudQueue.saveNow(note);
}

/**
 * Ask the cloud whether each note is closed (signed) as expected. Returns the
 * ids that are NOT, or null if the cloud couldn't be asked.
 */
export async function findNotesWithUnsavedSignedState(
  expected: Array<{ id: string; signed: boolean }>,
): Promise<string[] | null> {
  if (expected.length === 0) return [];
  if (!(await cloudNotesEnabled())) return [];
  const { fetchEncounterNotesByIds } = await import("@/lib/encounter-notes-cloud");
  const rows = await fetchEncounterNotesByIds(expected.map((e) => e.id));
  if (!rows) return null;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return expected.filter((e) => byId.get(e.id)?.signed !== e.signed).map((e) => e.id);
}

/** Drop the "already in the cloud" mark so the next save re-sends the note. */
export function forgetCloudCopy(noteId: string) {
  noteCloudQueue.invalidate(noteId);
}

/** Test-only: replace the cloud writer + status reporters. */
export function __setEncounterCloudWriteDepsForTest(deps: CloudWriteDeps | null) {
  cloudWriteDepsOverride = deps;
}

/**
 * Score how "full" an encounter is — used to pick the best copy
 * when deduplicating records that share patient + date + type.
 */
function encounterContentScore(r: EncounterNoteRecord): number {
  let score = 0;
  if (r.soap.subjective.trim()) score += 1;
  if (r.soap.objective.trim()) score += 1;
  if (r.soap.assessment.trim()) score += 1;
  if (r.soap.plan.trim()) score += 1;
  score += r.charges.length;
  score += r.diagnoses.length;
  score += r.macroRuns.length;
  return score;
}

/**
 * Notes whose full SOAP + macro runs this tab has actually held: loaded from a
 * full cloud row, restored from a hydrated local cache copy, created or edited
 * in this tab, or written by this tab. A note that only ever arrived as a
 * summary (or as a realtime update without its text) is NOT in here.
 *
 * Used by the save guard: an EMPTY copy of a note this tab never loaded must
 * not overwrite whatever the cloud stores for it.
 */
export function markEncounterNoteLoaded(id: string): void {
  if (id) fullyLoadedNoteIds.add(id);
}

export function isEncounterNoteLoaded(id: string): boolean {
  return fullyLoadedNoteIds.has(id);
}

/** Test helper. */
export function __resetLoadedNoteIdsForTest(): void {
  fullyLoadedNoteIds.clear();
}

/** True if the encounter has any SOAP text, charges, diagnoses, or macro runs. */
export function encounterHasContent(r: EncounterNoteRecord): boolean {
  return encounterContentScore(r) > 0;
}

/**
 * Remove duplicate encounters that share the same patient + date + type.
 * Keeps the copy with more SOAP/charges/diagnoses content; on tie keeps
 * the newer `updatedAt`.
 */
function deduplicateEncounters(records: EncounterNoteRecord[]): EncounterNoteRecord[] {
  const seen = new Map<string, EncounterNoteRecord>();
  for (const rec of records) {
    const key = `${rec.patientId}||${rec.encounterDate}||${rec.appointmentType.toLowerCase()}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, rec);
      continue;
    }
    // Keep the one with more content; tie-break by updatedAt
    const existingScore = encounterContentScore(existing);
    const newScore = encounterContentScore(rec);
    if (newScore > existingScore || (newScore === existingScore && rec.updatedAt > existing.updatedAt)) {
      seen.set(key, rec);
    }
  }
  return Array.from(seen.values());
}

/**
 * Merge cloud encounter notes with local ones.  For each record keep
 * whichever version has the newer `updatedAt`.  Records that exist
 * only locally are KEPT (cloud may not have them yet because
 * dual-write is async/fire-and-forget).
 */
export function replaceEncounterNotesFromCloud(cloudRecords: EncounterNoteRecord[]) {
  if (typeof window === "undefined") return;

  const localRecords = loadEncounterNoteRecords();
  const cloudById = new Map(cloudRecords.map((n) => [n.id, n]));
  const mergedById = new Map<string, EncounterNoteRecord>();

  // Start with all cloud records
  for (const note of cloudRecords) {
    mergedById.set(note.id, note);
  }

  // Track hydrated notes that matched a summary-only cloud row at the exact
  // same updatedAt so they are confirmed in noteCloudQueue (not re-uploaded).
  const preservedHydratedAtSameStamp: EncounterNoteRecord[] = [];

  // Merge local records — keep local if newer or missing from cloud
  for (const local of localRecords) {
    const cloud = cloudById.get(local.id);
    if (!cloud) {
      // Only exists locally (cloud write may still be in flight) — keep it
      mergedById.set(local.id, local);
    } else if (!isNoteSoapHydrated(cloud)) {
      // Incoming cloud record is a lightweight summary (soap/macro_runs omitted
      // by design). Compare timestamps directly:
      //  - server newer -> keep cloud summary (invalidates stale local SOAP so
      //    opening the patient re-fetches fresh SOAP from Supabase)
      //  - equal stamp & local hydrated -> preserve local's full SOAP/macroRuns
      //    without treating it as an unsynced local edit
      //  - local newer & local hydrated -> keep local and re-upload to cloud
      const localTime = Date.parse(local.updatedAt) || 0;
      const cloudTime = Date.parse(cloud.updatedAt) || 0;
      if (isNoteSoapHydrated(local)) {
        if (localTime > cloudTime) {
          mergedById.set(local.id, local);
        } else if (localTime === cloudTime) {
          const mergedHydrated: EncounterNoteRecord = {
            ...cloud,
            soap: local.soap,
            macroRuns: local.macroRuns,
            soapHydrated: true,
          };
          mergedById.set(local.id, mergedHydrated);
          preservedHydratedAtSameStamp.push(mergedHydrated);
        }
        // else cloudTime > localTime: keep cloud summary (soapHydrated: false)
      } else if (localTime > cloudTime) {
        mergedById.set(local.id, local);
      }
    } else if (!isNoteSoapHydrated(local)) {
      // Cloud is hydrated and local is summary-only: cloud wins unless local is strictly newer.
      const localTime = Date.parse(local.updatedAt) || 0;
      const cloudTime = Date.parse(cloud.updatedAt) || 0;
      if (localTime > cloudTime) {
        mergedById.set(local.id, local);
      }
    } else {
      // Both exist and both are hydrated — normally keep whichever is newer,
      // BUT never let a BLANK copy win over one that has content, regardless of
      // timestamp. A clobbered-empty cloud row (from the write race) is often
      // newer than the real local note; without this guard it would wipe the note on load.
      const localScore = encounterContentScore(local);
      const cloudScore = encounterContentScore(cloud);
      if (localScore > 0 && cloudScore === 0) {
        mergedById.set(local.id, local); // keep local's content over blank cloud
      } else if (cloudScore > 0 && localScore === 0) {
        // keep cloud (already in mergedById) — content beats blank local
      } else {
        const localTime = Date.parse(local.updatedAt) || 0;
        const cloudTime = Date.parse(cloud.updatedAt) || 0;
        if (localTime > cloudTime) {
          mergedById.set(local.id, local);
        }
        // else cloud version is already in mergedById
      }
    }
  }

  // ── Deduplicate by patient + date + type ──
  // When the same encounter was created independently on two devices
  // (e.g. tablet + desktop), the cloud merge can end up with two records
  // that represent the same visit.  Keep the one with more content.
  const deduped = deduplicateEncounters(Array.from(mergedById.values()));

  // Only cache recent encounters locally to avoid filling the 5 MB quota
  const localSubset = pruneForLocalStorage(deduped);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(localSubset));
  } catch {
    // Quota exceeded — localStorage can't hold this, but we still update
    // the in-memory previousNotesById so dual-write diffs work correctly.
    console.warn("[encounter-notes] localStorage quota exceeded during cloud merge");
  }
  previousNotesById = new Map(deduped.map((n) => [n.id, n]));
  for (const rec of deduped) {
    if (!isNoteSoapHydrated(rec)) continue;
    const cloud = cloudById.get(rec.id);
    // Only a full row actually read from the cloud proves that an empty note
    // is really empty. Boot stand-ins and local merge winners may be cached
    // copies left behind by the old partial-realtime bug.
    if (!noteTextIsEmpty(rec) || (cloud && isDirectCloudNote(cloud) && isNoteSoapHydrated(cloud) && noteTextIsEmpty(cloud))) {
      markEncounterNoteLoaded(rec.id);
    }
  }
  // The cloud rows are what the cloud holds — that's the write queue's
  // baseline. A local copy that won the merge (newer than the cloud, e.g. a
  // Close whose write never landed) is re-sent so the cloud catches up.
  // Local-only notes are NOT re-sent here: they may have been deleted on
  // another device, and pushing them would bring them back.
  const preservedIds = new Set(preservedHydratedAtSameStamp.map((n) => n.id));
  noteCloudQueue.setConfirmed([
    ...cloudRecords.filter(isNoteSoapHydrated),
    ...preservedHydratedAtSameStamp,
  ]);
  const localWinners = deduped.filter((n) => {
    if (!isNoteSoapHydrated(n) || preservedIds.has(n.id)) return false;
    const cloud = cloudById.get(n.id);
    return cloud !== undefined && cloud !== n;
  });
  for (const n of deduped) {
    if (!cloudById.has(n.id) && isNoteSoapHydrated(n)) noteCloudQueue.setConfirmed([n]);
  }
  if (localWinners.length > 0) {
    void cloudNotesEnabled().then((enabled) => {
      if (enabled) noteCloudQueue.enqueue(localWinners);
    });
  }
  // Notify any mounted useEncounterNotes hook to re-read localStorage.
  // Without this, the hook's React state stays frozen at whatever was
  // cached when the component mounted — cloud-loaded encounters never
  // surface until a hard refresh. Same bug pattern that was wiping the
  // appointments hook's view of cloud-loaded data.
  notifyChange(STORAGE_KEY);
}

/**
 * Async fallback: fetch encounters from the cloud table when localStorage
 * is empty (e.g. quota exceeded). Returns the records or null.
 */
/**
 * Record cloud rows as the write queue's baseline (what the cloud holds).
 * Only affects "is this unchanged?" checks; never sends or drops a write.
 */
export function markNotesConfirmedFromCloud(rows: EncounterNoteRecord[]): void {
  const hydrated = rows.filter(isNoteSoapHydrated);
  if (hydrated.length > 0) noteCloudQueue.setConfirmed(hydrated);
}

// ── Per-patient hydrated SOAP LRU & in-memory cache management ──
let hydratedPatientLru: string[] = [];
let summaryFetchInFlight: Promise<EncounterNoteRecord[] | null> | null = null;
let summaryLastResult: { at: number; rows: EncounterNoteRecord[] } | null = null;
const SUMMARY_COOLDOWN_MS = 15_000;

/** Snapshot of currently tracked hydrated patient IDs (oldest first). */
export function getHydratedPatientLruIds(): string[] {
  return hydratedPatientLru.slice();
}

/**
 * Wipe all in-memory encounter-note caches (LRU, summary cooldown, snapshot
 * baseline, pending local cache write, and unconfirmed watch set).
 * Called automatically on `clearAllWorkspaceCaches()` / sign-out so zero SOAP
 * notes remain in memory after logout.
 */
export function clearEncounterNotesMemoryCaches(): void {
  hydratedPatientLru = [];
  summaryFetchInFlight = null;
  summaryLastResult = null;
  previousNotesById.clear();
  fullyLoadedNoteIds.clear();
  parsedMemo = { raw: null, records: [] };
  pendingLocal = null;
  pendingChanged.clear();
  pendingSince = 0;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  watched.clear();
  watchLoaded = false;
  if (confirmTimer) {
    clearTimeout(confirmTimer);
    confirmTimer = null;
  }
}

/**
 * Merge on-demand hydrated full notes (e.g. from fetchEncounterNotesForPatient)
 * into previousNotesById, noteCloudQueue's confirmed baseline, and the local
 * cache WITHOUT triggering any cloud write. Also enforces the bounded LRU cap
 * (`MAX_HYDRATED_PATIENTS = 10`), dehydrating the oldest non-dirty patient(s)
 * back to summary-only (`soapHydrated: false`) and returning any evicted
 * patient IDs so mounted hooks can dehydrate them in React state too.
 */
export function mergeHydratedEncounterNotesIntoCache(
  hydratedRows: EncounterNoteRecord[],
  patientId?: string,
  maxPatients = MAX_HYDRATED_PATIENTS,
): { evictedPatientIds: string[] } {
  const hydrated = hydratedRows.filter(isNoteSoapHydrated);
  const touchedPatientId = patientId || hydrated[0]?.patientId || "";
  if (touchedPatientId) {
    hydratedPatientLru = [
      ...hydratedPatientLru.filter((id) => id !== touchedPatientId),
      touchedPatientId,
    ];
  }

  const toConfirm: EncounterNoteRecord[] = [];
  const previouslyLoaded = new Set(fullyLoadedNoteIds);
  for (const row of hydrated) {
    const prior = previousNotesById.get(row.id);
    const rowTime = Date.parse(row.updatedAt) || 0;
    const priorTime = prior ? Date.parse(prior.updatedAt) || 0 : -1;
    const recoverEmpty = prior && isUnverifiedEmptyNote(prior) && !noteTextIsEmpty(row);
    if (!prior || !isNoteSoapHydrated(prior) || rowTime >= priorTime || recoverEmpty) {
      previousNotesById.set(row.id, row);
      toConfirm.push(row);
    }
    // Came straight from a full cloud row for this patient.
    markEncounterNoteLoaded(row.id);
  }
  if (toConfirm.length > 0) {
    noteCloudQueue.setConfirmed(toConfirm);
  }

  // Enforce bounded LRU eviction over previousNotesById + local cache.
  loadWatch();
  const protectedIds = new Set<string>(watched.keys());
  const prevList = Array.from(previousNotesById.values());
  const lruResult = evictHydratedPatientsLru(prevList, hydratedPatientLru, maxPatients, protectedIds);
  hydratedPatientLru = lruResult.nextRecentPatientIds;
  if (lruResult.evictedPatientIds.length > 0) {
    const evictedSet = new Set(lruResult.evictedPatientIds);
    for (const [id, rec] of previousNotesById.entries()) {
      if (evictedSet.has(rec.patientId) && isNoteSoapHydrated(rec)) {
        previousNotesById.set(id, dehydrateNoteToSummary(rec));
      }
    }
  }

  if (typeof window !== "undefined") {
    const local = loadEncounterNoteRecords();
    const byId = new Map(local.map((n) => [n.id, n]));
    let changed = false;
    for (const row of toConfirm) {
      const cur = byId.get(row.id);
      if (!cur || !isNoteSoapHydrated(cur) || ((Date.parse(row.updatedAt) || 0) >= (Date.parse(cur.updatedAt) || 0) || (!previouslyLoaded.has(cur.id) && noteTextIsEmpty(cur) && !noteTextIsEmpty(row)))) {
        byId.set(row.id, row);
        changed = true;
      }
    }
    if (lruResult.evictedPatientIds.length > 0) {
      const evictedSet = new Set(lruResult.evictedPatientIds);
      for (const [id, cur] of byId.entries()) {
        if (evictedSet.has(cur.patientId) && isNoteSoapHydrated(cur) && !protectedIds.has(id)) {
          byId.set(id, dehydrateNoteToSummary(cur));
          changed = true;
        }
      }
    }
    if (changed) {
      const merged = Array.from(byId.values());
      if (bigCacheUsesIdb()) {
        scheduleLocalWrite(merged, toConfirm.map((r) => r.id));
      } else {
        writeLocalCache(merged, new Set(toConfirm.map((r) => r.id)));
      }
    }
  }

  return { evictedPatientIds: lruResult.evictedPatientIds };
}

/**
 * Fetch lightweight, text-free office-wide encounter note summaries from the
 * cloud table (explicitly excluding `soap` and `macro_runs`). Full SOAP bodies
 * are loaded on demand per patient via `fetchEncounterNotesForPatient`.
 */
export async function loadEncounterNotesFromCloud(): Promise<EncounterNoteRecord[] | null> {
  try {
    const { isCloudEntityEnabled } = await import("@/lib/feature-flags");
    if (!isCloudEntityEnabled("encounterNotes")) return null;
    if (summaryLastResult && Date.now() - summaryLastResult.at < SUMMARY_COOLDOWN_MS) {
      return summaryLastResult.rows;
    }
    if (summaryFetchInFlight) return summaryFetchInFlight;
    summaryFetchInFlight = (async () => {
      const { fetchAllEncounterNoteSummariesFromTable } = await import("@/lib/encounter-notes-cloud");
      const rows = await fetchAllEncounterNoteSummariesFromTable();
      if (rows) {
        summaryLastResult = { at: Date.now(), rows };
      }
      return rows;
    })().finally(() => {
      summaryFetchInFlight = null;
    });
    return await summaryFetchInFlight;
  } catch (err) {
    console.warn("[encounter-notes] cloud summary fallback failed:", err);
    return null;
  }
}

export function createEncounterId() {
  return `enc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEncounterDiagnosisId() {
  return `edx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEncounterChargeId() {
  return `ech-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEncounterMacroRunId() {
  return `emr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function getNowUsDate() {
  const date = new Date();
  return date.toLocaleDateString("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
  });
}

export function normalizeEncounterDateInput(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 8);
  if (!digits) {
    return "";
  }
  if (digits.length <= 2) {
    return digits;
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

// ── Background cloud confirmation ─────────────────────────────────────────
// Every note changed on this computer is checked against Supabase until the
// cloud copy is at least as new. If it isn't, it's re-sent (and re-checked).
// Notes that failed a check are counted as "not synced" for the UI. The list of
// ids is kept in localStorage (tiny, outside the casemate.* snapshot) so a
// reload keeps checking; the note itself stays in the local cache.

const UNSYNCED_KEY = "notegoat.unsynced-notes.v1";
const CONFIRM_INTERVAL_MS = 45_000;
const CONFIRM_AFTER_SAVE_MS = 15_000;
const watched = new Map<string, number>(); // id -> failed checks
let watchLoaded = false;
let confirmTimer: ReturnType<typeof setTimeout> | null = null;
let confirmRunning = false;
const unsyncedListeners = new Set<(count: number) => void>();
let lastUnsynced = 0;

function loadWatch() {
  if (watchLoaded || typeof window === "undefined") return;
  watchLoaded = true;
  try {
    const ids = JSON.parse(window.localStorage.getItem(UNSYNCED_KEY) ?? "[]");
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") watched.set(id, 0);
  } catch {
    /* ignore a bad list */
  }
}

/** Ids of notes whose cloud save isn't confirmed yet (fast boot re-checks them in full). */
export function getUnconfirmedNoteIds(): Set<string> {
  loadWatch();
  return new Set(watched.keys());
}

function saveWatch() {
  try {
    if (watched.size === 0) window.localStorage.removeItem(UNSYNCED_KEY);
    else window.localStorage.setItem(UNSYNCED_KEY, JSON.stringify(Array.from(watched.keys())));
  } catch (err) {
    console.warn("[encounter-notes] couldn't save the unsynced-notes list (still checking in memory)", err);
  }
}

function emitUnsynced() {
  let n = 0;
  for (const fails of watched.values()) if (fails > 0) n++;
  if (n === lastUnsynced) return;
  lastUnsynced = n;
  for (const l of unsyncedListeners) l(n);
}

function scheduleConfirm(ms: number) {
  if (typeof window === "undefined") return;
  if (confirmTimer) clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => {
    confirmTimer = null;
    void confirmNotesInCloud();
  }, ms);
}

function watchNoteForCloudConfirm(id: string) {
  loadWatch();
  if (!watched.has(id)) watched.set(id, 0);
  saveWatch();
  scheduleConfirm(CONFIRM_AFTER_SAVE_MS);
}

/** Notes that failed a cloud check and are being re-sent. */
export function getUnsyncedNoteCount(): number {
  return lastUnsynced;
}

export function subscribeUnsyncedNotes(listener: (count: number) => void): () => void {
  unsyncedListeners.add(listener);
  loadWatch();
  if (watched.size > 0) scheduleConfirm(2_000);
  return () => unsyncedListeners.delete(listener);
}

/**
 * Check the watched notes against Supabase. Confirmed ones are dropped; the rest
 * are re-queued and counted as not synced. Returns how many are still unsynced.
 */
export async function confirmNotesInCloud(): Promise<number> {
  loadWatch();
  if (confirmRunning || watched.size === 0) return lastUnsynced;
  confirmRunning = true;
  try {
    if (!(await cloudNotesEnabled())) {
      watched.clear();
      saveWatch();
      return 0;
    }
    // The notes this computer holds (the last save, else the local cache).
    const localById = previousNotesById.size > 0 ? previousNotesById : new Map(loadEncounterNoteRecords().map((n) => [n.id, n]));
    // Notes not loaded yet (app still starting): check again later.
    if (localById.size === 0) return lastUnsynced;
    // Drop ids that no longer exist locally (deleted notes).
    for (const id of Array.from(watched.keys())) if (!localById.has(id)) watched.delete(id);
    const ids = Array.from(watched.keys());
    if (ids.length === 0) return 0;
    const fetchByIds = cloudWriteDepsOverride?.fetchByIds ?? (await import("@/lib/encounter-notes-cloud")).fetchEncounterNotesByIds;
    const rows = await fetchByIds(ids);
    const byId = new Map((rows ?? []).map((r) => [r.id, r]));
    const resend: EncounterNoteRecord[] = [];
    for (const id of ids) {
      const local = localById.get(id)!;
      const cloud = byId.get(id);
      const ok = rows !== null && cloud && (Date.parse(cloud.updatedAt) || 0) >= (Date.parse(local.updatedAt) || 0) - 1000;
      if (ok) {
        watched.delete(id);
      } else {
        watched.set(id, (watched.get(id) ?? 0) + 1);
        if (rows !== null) {
          noteCloudQueue.invalidate(id);
          resend.push(local);
        }
      }
    }
    if (rows === null) console.warn(`[encounter-notes] couldn't reach the cloud to confirm ${ids.length} note(s); will retry`);
    if (resend.length > 0) {
      console.warn(`[encounter-notes] ${resend.length} note(s) not confirmed in the cloud; re-sending`);
      noteCloudQueue.enqueue(resend);
    }
    saveWatch();
  } catch (err) {
    console.error("[encounter-notes] cloud confirmation check failed; will retry", err);
    for (const [id, fails] of watched) watched.set(id, fails + 1);
  } finally {
    confirmRunning = false;
    emitUnsynced();
    if (watched.size > 0) scheduleConfirm(previousNotesById.size === 0 ? 5_000 : CONFIRM_INTERVAL_MS);
  }
  return lastUnsynced;
}
