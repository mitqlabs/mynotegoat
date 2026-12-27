/**
 * Treatment block speedup: parallel saves in goat_confirm_advance_report_phase
 * and goat_confirm_finish_treatment_block write exactly what one-at-a-time saves wrote.
 *
 * The digests in fixtures/block-speedup-golden.json were recorded by running
 * this same file against the one-visit-at-a-time code (UPDATE_GOLDEN=1).
 * Mock data only.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDefaultMacroLibrary } from "../../src/lib/macro-templates";
import { STORAGE_KEY_TREATMENT_PLANS, type TreatmentPlan } from "../../src/lib/treatment-plans";
import { STORAGE_KEY_TREATMENT_PLAN_SETTINGS } from "../../src/lib/treatment-plan-settings";
import { buildAccess } from "../../src/lib/mcp/access";
import type { EncounterFullRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpCaller } from "../../src/lib/mcp/session";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import { NO_WRITER } from "../../src/lib/mcp/writer";
import {
  advanceReportPhaseTool,
  confirmAdvanceReportPhaseTool,
} from "../../src/lib/mcp/tools/advance-report-phase-tools";
import { confirmFinishTreatmentBlockTool, finishTreatmentBlockTool } from "../../src/lib/mcp/tools/finish-block-tools";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const NOW = new Date("2026-11-02T20:00:00Z");
const WS = "demo-ws";
const PID = "demo-block-pt";
const GOLDEN = join(__dirname, "fixtures", "block-speedup-golden.json");

// Fixed clock and repeatable ids, so saved rows can be compared byte for byte.
let seed = 1;
Math.random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: unknown[]) {
    super(...((args.length ? args : [NOW.getTime()]) as [number]));
  }
  static now() {
    return NOW.getTime();
  }
} as DateConstructor;

/** 12 block visits: M/W/F from 10/05/2026 to 10/30/2026. */
const DAYS = ["05", "07", "09", "12", "14", "16", "19", "21", "23", "26", "28", "30"];
const us = (d: string) => `10/${d}/2026`;
const iso = (d: string) => `2026-10-${d}`;

interface Faults {
  /** Encounter inserts for these dates fail. */
  insertFails?: string[];
  /** Someone else adds a charge to this encounter just before it is first saved. */
  editBeforeSave?: string;
  /** Someone else edits this encounter between the chart read and its first close. */
  editBeforeClose?: string;
}

interface Env {
  caller: McpCaller;
  encounters: EncounterFullRow[];
  appointments: AppointmentRowLite[];
  calls: Record<string, number>;
  depth: () => number;
  reset: () => void;
}

function enc(id: string, date: string, type: string, extra: Partial<EncounterFullRow> = {}): EncounterFullRow {
  return {
    id,
    workspace_id: WS,
    patient_id: PID,
    patient_name: "Sample, Robin",
    provider: "Dr. Demo",
    appointment_type: type,
    encounter_date: date,
    start_time: "10:00",
    soap: { subjective: "", objective: "", assessment: "", plan: "" },
    macro_runs: [],
    diagnoses: [],
    charges: [],
    signed: false,
    signed_at: "",
    created_at_record: "2026-10-01T18:00:00.000Z",
    updated_at_record: "2026-10-01T18:00:00.000Z",
    updated_at: "v0",
    ...extra,
  };
}

const EXAM_SOAP = {
  subjective: "<p>Neck pain 6/10.</p>",
  objective:
    "<p><strong>Musculature:</strong> Tenderness: cervical paraspinals.</p><p><strong>Cervical ROM:</strong> Flexion 40, Extension 30.</p>",
  assessment: "<p>Sprain of the cervical spine. MRI Necessary.</p>",
  plan: "<p>Begin conservative care.</p>",
};

function makeEnv(faults: Faults = {}): Env {
  const patient = {
    id: PID,
    full_name: "Sample, Robin",
    dob: "04/12/1988",
    sex: "Female",
    phone: "555-0100",
    email: "robin@example.test",
    case_status: "Active",
    attorney: "Demo Law",
    date_of_loss: "09/20/2026",
    matrix: {},
    specialist_referrals: [],
    xray_referrals: [],
    mri_referrals: [],
  } as unknown as PatientRowLite;

  const appt = (id: string, date: string, type: string, status: string) =>
    ({ id, patient_id: PID, date, start_time: "10:00", appointment_type: type, status, provider: "Dr. Demo", location: "Demo" }) as AppointmentRowLite;
  const appointments = [
    appt("appt-ie", "2026-10-01", "PI New Patient", "Check Out"),
    ...DAYS.map((d, i) => appt(`appt-${d}`, iso(d), "Office Visit", i % 3 === 2 ? "Check In" : "Scheduled")),
    appt("appt-reexam", "2026-11-02", "Re-Exam", "Check In"),
  ];

  const charge = { id: "chg-old", name: "CMT 1-2", procedureCode: "98940", unitPrice: 75, units: 1 };
  const encounters: EncounterFullRow[] = [
    enc("enc-ie", "10/01/2026", "PI New Patient", { soap: EXAM_SOAP, signed: true, signed_at: "2026-10-01T20:00:00.000Z", charges: [charge] }),
    // Existing visits: empty note, note with plan and charge, already signed.
    enc("enc-07", us("07"), "Office Visit"),
    enc("enc-14", us("14"), "Office Visit", { soap: { ...EXAM_SOAP, plan: "<p>Old plan.</p>" }, charges: [charge] }),
    enc("enc-16", us("16"), "Office Visit", { signed: true, signed_at: "2026-10-16T20:00:00.000Z", charges: [charge] }),
    enc("enc-21", us("21"), "Office Visit"),
    enc("enc-28", us("28"), "Office Visit"),
  ];

  const base = getDefaultMacroLibrary();
  const macroLibrary = {
    ...base,
    templates: [
      ...base.templates,
      {
        id: "m-decomp",
        section: "plan",
        buttonName: "Spinal Decompression",
        body: "<p>Decompression at [[weight]] lbs: [[treatments]].</p>",
        active: true,
        questions: [
          { id: "weight", label: "Weight", options: [], multiSelect: false },
          {
            id: "treatments",
            label: "Treatments",
            options: ["Decompression"],
            multiSelect: true,
            linksCharges: true,
            optionCharges: { Decompression: { name: "Decompression", procedureCode: "97012", unitPrice: 60 } },
          },
        ],
      },
    ],
  };
  const region = [{ macroId: "m-decomp", treatments: ["Decompression"] }];
  const plan: TreatmentPlan = {
    id: "tp-1",
    patientId: PID,
    active: true,
    startDate: "10/01/2026",
    endDate: "11/30/2026",
    days: { 1: region, 3: region, 5: region },
    decompression: { startWeight: "40", increase: "2", maxWeight: "70", cycles: "" },
    createdAt: "2026-10-01T18:00:00.000Z",
    updatedAt: "2026-10-01T18:00:00.000Z",
  };
  const kv: Record<string, unknown> = {
    "casemate.macro-library.v1": macroLibrary,
    "casemate.billing-macros.v1": { treatments: [] },
    "casemate.price-schedules.v1": { schedules: [] },
    [STORAGE_KEY_TREATMENT_PLANS]: { [PID]: [plan] },
    [STORAGE_KEY_TREATMENT_PLAN_SETTINGS]: { planOverridesSalt: true },
  };

  // Round trips: every call waits one tick; depth is the longest chain of calls
  // that had to wait for one another.
  const calls: Record<string, number> = {};
  let done = 0;
  async function trip<T>(name: string, fn: () => T): Promise<T> {
    calls[name] = (calls[name] ?? 0) + 1;
    const mine = done + 1;
    await new Promise((r) => setTimeout(r, 2));
    done = Math.max(done, mine);
    return fn();
  }

  let rev = 0;
  const touch = (e: EncounterFullRow) => (e.updated_at = `v${++rev}`);
  const faulted = new Set<string>();
  const once = (key: string) => (faulted.has(key) ? false : (faulted.add(key), true));
  const copy = <T>(v: T): T => structuredClone(v);

  const reader = {
    memberRow: async () => ({ ok: true, data: null }),
    profile: async () => ({ ok: true, data: null }),
    patients: () => trip("patients", () => ({ ok: true, data: [patient] })),
    patientById: () => trip("patientById", () => ({ ok: true, data: patient })),
    appointments: () => trip("appointments", () => ({ ok: true, data: copy(appointments) })),
    encounters: async () => ({ ok: true, data: [] }),
    encounterNotesForPatient: async () => ({ ok: true, data: [] }),
    encounterNoteById: async () => ({ ok: true, data: null }),
    kv: (_ws: string, keys: string[]) =>
      trip("kv", () => ({ ok: true, data: new Map(keys.filter((k) => k in kv).map((k) => [k, copy(kv[k])])) })),
    files: async () => ({ ok: true, data: [] }),
  } as unknown as McpReader;

  const find = (id: string) => encounters.find((e) => e.id === id);
  const writer: McpEncounterWriter = {
    encountersForPatient: () => trip("encountersForPatient", () => ({ ok: true, data: copy(encounters) })),
    encounterById: (_ws, id) => trip("encounterById", () => ({ ok: true, data: copy(find(id) ?? null) })),
    insertEncounter: (row) =>
      trip("insertEncounter", () => {
        if (faults.insertFails?.includes(row.encounter_date)) return { ok: false as const, error: "boom" };
        if (find(row.id)) return { ok: false as const, error: "duplicate", conflict: true };
        const saved = { ...copy(row), updated_at: "" } as EncounterFullRow;
        touch(saved);
        encounters.push(saved);
        return { ok: true as const };
      }),
    updateEncounter: (_ws, id, expected, patch) =>
      trip("updateEncounter", () => {
        const e = find(id)!;
        if (faults.editBeforeSave === id && once("save")) {
          e.charges = [...e.charges, { id: "chg-front-desk", name: "Supplies", procedureCode: "99070", unitPrice: 10, units: 1 }];
          touch(e);
        }
        if (e.signed || e.updated_at !== expected) return { ok: false as const, error: "changed", conflict: true };
        Object.assign(e, copy(patch));
        touch(e);
        return { ok: true as const };
      }),
    closeEncounter: (_ws, id, expected, at) =>
      trip("closeEncounter", () => {
        const e = find(id)!;
        if (faults.editBeforeClose === id && once("close")) touch(e);
        if (e.signed || e.updated_at !== expected) return { ok: false as const, error: "changed", conflict: true };
        e.signed = true;
        e.signed_at = at;
        e.updated_at_record = at;
        touch(e);
        return { ok: true as const };
      }),
  };

  const setStatus = (id: string, from: string[], to: string) => {
    const a = appointments.find((x) => x.id === id)!;
    if (!from.includes(a.status)) return { ok: false as const, error: "status", conflict: true };
    a.status = to;
    return { ok: true as const };
  };

  const caller = {
    demo: false,
    userId: "user-1",
    workspaceId: WS,
    name: "Demo Admin",
    access: buildAccess({ roleTier: "owner" }),
    closedStatuses: [],
    demoOnly: false,
    officeWrites: true,
    referralWrites: true,
    reader,
    writer: NO_WRITER,
    referrals: NO_REFERRAL_WRITER,
    files: NO_FILE_WRITER,
    encounters: writer,
    appointmentStatus: {
      checkInScheduledAppointment: (_ws: string, _p: string, id: string) =>
        trip("checkIn", () => setStatus(id, ["Scheduled"], "Check In")),
      checkOutAppointment: (_ws: string, _p: string, id: string) =>
        trip("checkOut", () => setStatus(id, ["Check In", "Checked In"], "Check Out")),
    },
    confirmSecret: "block-speedup-test-secret-32-characters!!",
    timezone: "America/Los_Angeles",
    consent: { required: false },
  } as unknown as McpCaller;

  return {
    caller,
    encounters,
    appointments,
    calls,
    depth: () => done,
    reset: () => {
      done = 0;
      for (const k of Object.keys(calls)) delete calls[k];
    },
  };
}

type Data = Record<string, unknown>;

async function run(tool: ToolDef, env: Env, args: Data): Promise<Data> {
  const res = await tool.run(env.caller, args, NOW);
  assert.ok(res.ok, JSON.stringify(res));
  return (res as { data: Data }).data;
}

async function runBlock(kind: "advance" | "finish", faults: Faults = {}) {
  seed = 1;
  const env = makeEnv(faults);
  const preview =
    kind === "advance"
      ? await run(advanceReportPhaseTool, env, {
          patient_id: PID,
          treatment_block: {
            start_date: iso("05"),
            end_date: iso("30"),
            source_encounter_id: "enc-ie",
            mri_reviews: [{ visit_date: us("12"), mri_completed_date: "10/08/2026", regions: ["Cervical Spine"] }],
            xray_reviews: [{ visit_date: us("07"), xray_completed_date: "10/02/2026", regions: ["cervical spine"] }],
          },
          next_reexam: { visit_date: "11/02/2026" },
        })
      : await run(finishTreatmentBlockTool, env, {
          patient_id: PID,
          source_encounter_id: "enc-ie",
          start_date: iso("05"),
          end_date: iso("30"),
        });
  env.reset();
  const response = await run(
    kind === "advance" ? confirmAdvanceReportPhaseTool : confirmFinishTreatmentBlockTool,
    env,
    { confirm_token: preview.confirm_token },
  );
  const saved = {
    response,
    encounters: [...env.encounters].sort((a, b) => a.id.localeCompare(b.id)).map((e) => ({ ...e, updated_at: "" })),
    appointments: env.appointments,
  };
  return { env, response, saved };
}

/** A redrafted note gets fresh macro/charge ids; everything else must still match. */
const digest = (saved: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(saved).replace(/(emr|ech|enc)-\d{10,}-[a-z0-9]+/g, "$1-ID"))
    .digest("hex");

const SCENARIOS: Array<{ name: string; kind: "advance" | "finish"; faults?: Faults }> = [
  { name: "advance: 12 visit block", kind: "advance" },
  { name: "finish: 12 visit block", kind: "finish" },
  { name: "advance: edit lands before a save", kind: "advance", faults: { editBeforeSave: "enc-14" } },
  { name: "finish: edit lands before a save", kind: "finish", faults: { editBeforeSave: "enc-14" } },
  { name: "advance: new notes fail to save", kind: "advance", faults: { insertFails: [us("09"), us("19")] } },
  { name: "finish: new notes fail to save", kind: "finish", faults: { insertFails: [us("09"), us("19")] } },
];

async function main() {
  const update = process.env.UPDATE_GOLDEN === "1";
  const golden: Record<string, string> = update ? {} : JSON.parse(readFileSync(GOLDEN, "utf8"));
  let failed = 0;
  for (const s of SCENARIOS) {
    try {
      const { env, saved } = await runBlock(s.kind, s.faults);
      const trips = Object.values(env.calls).reduce((a, b) => a + b, 0);
      console.log(`     ${s.name}: ${trips} calls, depth ${env.depth()} ${JSON.stringify(env.calls)}`);
      if (process.env.DUMP_DIR) {
        writeFileSync(join(process.env.DUMP_DIR, s.name.replace(/\W+/g, "-") + ".json"), JSON.stringify(saved, null, 1));
      }
      if (update) golden[s.name] = digest(saved);
      else assert.equal(digest(saved), golden[s.name], "saved notes or response differ from one-at-a-time saves");

      const weights = saved.encounters.flatMap((e) => e.soap.plan.match(/at [\s\S]*?lbs/g) ?? []);
      assert.ok(weights.length >= 8, "decompression weights were written");
      if (!update && !s.faults) {
        assert.equal(env.calls.encounterById ?? 0, 0, "no per-visit re-reads");
        assert.ok(env.depth() <= (s.kind === "advance" ? 12 : 9), `depth ${env.depth()}`);
      }
      if (s.faults?.editBeforeSave) {
        const edited = saved.encounters.find((e) => e.id === s.faults?.editBeforeSave)!;
        assert.ok(edited.charges.some((c) => c.id === "chg-front-desk"), "the other person's charge is kept");
      }
      console.log("PASS", s.name);
    } catch (err) {
      failed++;
      console.error("FAIL", s.name);
      console.error(err);
    }
  }
  // An edit between the chart read and the close re-reads that one visit and closes it.
  const closeRaces = update ? [] : (["advance", "finish"] as const);
  for (const kind of closeRaces) {
    const name = `${kind}: edit lands before a close`;
    try {
      const clean = await runBlock(kind);
      const raced = await runBlock(kind, { editBeforeClose: "enc-21" });
      assert.equal(digest(raced.saved), digest(clean.saved), "same notes, statuses and response as with no edit");
      assert.equal(raced.env.calls.encounterById, 1, "only the edited visit is read again");
      console.log("PASS", name);
    } catch (err) {
      failed++;
      console.error("FAIL", name);
      console.error(err);
    }
  }
  if (update) writeFileSync(GOLDEN, JSON.stringify(golden, null, 2) + "\n");
  console.log(`${SCENARIOS.length + closeRaces.length - failed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
