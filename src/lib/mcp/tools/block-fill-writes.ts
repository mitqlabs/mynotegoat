/**
 * G.O.A.T.+ treatment-block saves, in parallel. Speed only: every visit's note
 * is drafted in memory in visit order (same text, same ids as one-at-a-time),
 * then saved a few at a time.
 *
 * The one thing a visit takes from the visits before it is its place in the
 * Treatment Plan (decompression weight). It is counted up front assuming every
 * new note saves; if one does not, the later notes are redrafted and corrected.
 */
import type { EncounterChargeEntry, EncounterMacroRunRecord, EncounterSection } from "@/lib/encounter-notes";
import { mapLimit } from "@/lib/mcp/data";
import type { EncounterFullRow, EncounterInsertRow } from "@/lib/mcp/encounter-writer";
import type { McpCaller } from "@/lib/mcp/session";
import {
  executeCloseAndCheckoutTarget,
  type ExecuteCloseCheckoutResult,
} from "@/lib/mcp/tools/bulk-close-checkout-tools";
import { countPriorEncountersInPlanRange } from "@/lib/treatment-plan-fill";
import type { TreatmentPlan } from "@/lib/treatment-plans";

const SAVE_CONCURRENCY = 6;
const SAVE_TRIES = 3;

export interface BlockNotePatch {
  soap: Record<EncounterSection, string>;
  macro_runs: EncounterMacroRunRecord[];
  charges: EncounterChargeEntry[];
}

/** `decompIndex` is only called by drafts that rebuild the Plan section. */
export type BlockWriteJob<M> = { dateUs: string; plan: TreatmentPlan } & (
  | { kind: "create"; draft: (decompIndex: () => number) => { row: EncounterInsertRow; meta: M } }
  | {
      kind: "update";
      encounterId: string;
      draft: (enc: EncounterFullRow, decompIndex: () => number) => { patch: BlockNotePatch; meta: M };
    }
);

export type BlockWriteResult<M> =
  | { ok: true; encounterId: string; meta: M }
  | { ok: false; why: "insert" | "unreadable" | "signed" | "save" | "conflict"; error?: string };

interface Drafted<M> {
  meta: M;
  note: BlockNotePatch;
  row?: EncounterInsertRow;
  usedIndex: number | null;
}

interface Attempt<M> {
  result: BlockWriteResult<M>;
  /** What this run actually wrote (null for a failed save or a note that already existed). */
  written: Drafted<M> | null;
  base: EncounterFullRow | null;
}

function draftJob<M>(job: BlockWriteJob<M>, base: EncounterFullRow | null, index: number): Drafted<M> {
  let usedIndex: number | null = null;
  const decompIndex = () => (usedIndex = index);
  if (job.kind === "create") {
    const { row, meta } = job.draft(decompIndex);
    return { meta, row, note: row, usedIndex };
  }
  const { patch, meta } = job.draft(base as EncounterFullRow, decompIndex);
  return { meta, note: patch, usedIndex };
}

export async function writeBlockVisits<M>(input: {
  caller: McpCaller;
  patientId: string;
  jobs: ReadonlyArray<BlockWriteJob<M>>;
  /** Visits already on the chart, for counting plan visits. Not modified. */
  known: ReadonlyArray<{ patientId: string; encounterDate: string }>;
  /** The chart as just read; saves a second read per existing visit. */
  chart: readonly EncounterFullRow[];
  nowIso: string;
}): Promise<{ results: BlockWriteResult<M>[]; warnings: string[] }> {
  const { caller, patientId, jobs, nowIso } = input;
  const chartById = new Map(input.chart.map((e) => [e.id, e]));
  const countAt = (known: typeof input.known, job: BlockWriteJob<M>) =>
    countPriorEncountersInPlanRange(known, job.plan, patientId, job.dateUs);

  // Draft everything first, in visit order.
  const assumed = [...input.known];
  const planned = jobs.map((job) => {
    const index = countAt(assumed, job);
    const onChart = job.kind === "update" ? chartById.get(job.encounterId) : undefined;
    const base = onChart && !onChart.signed ? onChart : null;
    const drafted = job.kind === "create" || base ? draftJob(job, base, index) : null;
    if (job.kind === "create") assumed.push({ patientId, encounterDate: job.dateUs });
    return { job, index, base, drafted };
  });

  const save = (enc: EncounterFullRow, note: BlockNotePatch) =>
    caller.encounters.updateEncounter(caller.workspaceId, enc.id, enc.updated_at, {
      soap: note.soap,
      macro_runs: note.macro_runs,
      charges: note.charges,
      updated_at_record: nowIso,
    });

  const attempts = await mapLimit(planned, SAVE_CONCURRENCY, async (item): Promise<Attempt<M>> => {
    const { job, index } = item;
    const failed = (why: "insert" | "unreadable" | "signed" | "save" | "conflict", error?: string): Attempt<M> => ({
      result: { ok: false, why, error },
      written: null,
      base: null,
    });

    if (job.kind === "create") {
      const drafted = item.drafted as Drafted<M>;
      const row = drafted.row as EncounterInsertRow;
      const ins = await caller.encounters.insertEncounter(row);
      if (!ins.ok && !ins.conflict) return failed("insert", ins.error);
      return {
        result: { ok: true, encounterId: row.id, meta: drafted.meta },
        written: ins.ok ? drafted : null,
        base: null,
      };
    }

    // First try uses the chart just read; a concurrent edit fails the save and re-reads.
    let base = item.base;
    let drafted = item.drafted;
    const tries = base ? SAVE_TRIES + 1 : SAVE_TRIES;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt > 0 || !base) {
        const fresh = await caller.encounters.encounterById(caller.workspaceId, job.encounterId);
        if (!fresh.ok || !fresh.data) return failed("unreadable");
        if (fresh.data.signed) return failed("signed");
        base = fresh.data;
        drafted = draftJob(job, base, index);
      }
      const written = drafted as Drafted<M>;
      const upd = await save(base, written.note);
      if (upd.ok) return { result: { ok: true, encounterId: base.id, meta: written.meta }, written, base };
      if (!upd.conflict) return failed("save", upd.error);
    }
    return failed("conflict");
  });

  const results = attempts.map((a) => a.result);
  const warnings: string[] = [];
  if (!jobs.some((job, i) => job.kind === "create" && !results[i].ok)) return { results, warnings };

  // A new note did not save: later visits moved up one place in the plan.
  const actual = [...input.known];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const index = countAt(actual, job);
    if (job.kind === "create" && results[i].ok) actual.push({ patientId, encounterDate: job.dateUs });

    const { written, base } = attempts[i];
    const result = results[i];
    if (!result.ok || !written || written.usedIndex === null || written.usedIndex === index) continue;
    const redrafted = draftJob(job, base, index);
    if (redrafted.note.soap.plan === written.note.soap.plan) continue;

    const fresh = await caller.encounters.encounterById(caller.workspaceId, result.encounterId);
    const untouched =
      fresh.ok && fresh.data && !fresh.data.signed && fresh.data.soap.plan === written.note.soap.plan;
    const upd = untouched ? await save(fresh.data as EncounterFullRow, redrafted.note) : null;
    if (upd?.ok) results[i] = { ok: true, encounterId: result.encounterId, meta: redrafted.meta };
    else warnings.push(`Check the Plan on ${job.dateUs}: an earlier visit did not save, so its visit count may be off.`);
  }
  return { results, warnings };
}

/**
 * Close + Check Out the filled block visits, a few at a time. One chart read
 * covers every visit; anything that does not look closable is re-read alone.
 */
export async function closeBlockVisits(
  caller: McpCaller,
  patientId: string,
  visits: ReadonlyArray<{ encounter_id: string; date_us: string; appointment_id: string | null }>,
  nowIso: string,
): Promise<ExecuteCloseCheckoutResult[]> {
  const chart = visits.length > 1 ? await caller.encounters.encountersForPatient(caller.workspaceId, patientId) : null;
  const byId = new Map((chart?.ok ? chart.data : []).map((e) => [e.id, e]));
  return mapLimit(visits, SAVE_CONCURRENCY, (v) =>
    executeCloseAndCheckoutTarget(
      caller,
      {
        encounter_id: v.encounter_id,
        patient_id: patientId,
        date_us: v.date_us,
        appointment_id: v.appointment_id,
        action: "close_and_checkout",
      },
      nowIso,
      byId.get(v.encounter_id),
    ),
  );
}
