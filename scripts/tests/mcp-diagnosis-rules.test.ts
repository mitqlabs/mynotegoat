import assert from "node:assert/strict";
import test from "node:test";
import { getDefaultBillingMacroLibrary, normalizeBillingMacroLibrary, type BillingMacroLibraryConfig } from "../../src/lib/billing-macros";
import {
  analyzeMriFindings,
  buildDiagnosisProposal,
  detectMvaRoleFromEncounters,
  extractIcdCodesFromSpecialistText,
  matchSavedBundleForRegion,
  parseChiefComplaints,
} from "../../src/lib/mcp/diagnosis-rules";
import {
  applyDiagnosesTool,
  confirmApplyDiagnosesTool,
  listDiagnosisBundlesTool,
  runPrepareApplyDiagnoses,
  runSuggestDiagnoses,
} from "../../src/lib/mcp/tools/diagnosis-tools";
import { diagnosisRegionOf, insertDiagnosesInOrder, sortDiagnosisCodes } from "../../src/lib/mcp/diagnosis-order";
import { PATIENT_DIAGNOSES_STORAGE_KEY, type PatientDiagnosisEntry } from "../../src/lib/patient-diagnoses";
import { buildAccess } from "../../src/lib/mcp/access";
import { KEYS } from "../../src/lib/mcp/records";
import type { McpCaller } from "../../src/lib/mcp/session";
import type { EncounterFullRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { McpFileWriter } from "../../src/lib/mcp/file-writer";
import type { McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import type { McpWriter } from "../../src/lib/mcp/writer";

const SECRET = "test-confirm-secret-at-least-32-characters-long";
const NOW = new Date("2026-12-20T18:30:00.000Z");

/**
 * Simulates Mike's Glendale office saved bundles (10 saved bundles, with M99.01 added to Cervical PI Bundle
 * and NO Ankle/Foot bundle saved).
 */
function glendaleSavedLibrary(): BillingMacroLibraryConfig {
  const base = getDefaultBillingMacroLibrary();
  const diagnoses = [...base.diagnoses];
  const byCode = (code: string, fallbackDesc?: string) => {
    const existing = diagnoses.find((d) => d.code.toUpperCase() === code.toUpperCase());
    if (existing) return existing.id;
    const id = "dx-custom-" + code.toLowerCase().replace(/[^a-z0-9]/g, "");
    diagnoses.push({ id, code, description: fallbackDesc ?? code, folderId: "folder-general", active: true });
    return id;
  };
  return {
    ...base,
    diagnoses,
    bundles: [
      {
        id: "bundle-cervical-pi",
        name: "Cervical PI Bundle",
        diagnosisIds: [byCode("S13.4XXA"), byCode("M54.2"), byCode("M62.838"), byCode("M99.01")],
      },
      {
        id: "bundle-thoracic-pi",
        name: "Thoracic PI Bundle",
        diagnosisIds: [byCode("S23.3XXA"), byCode("M54.6"), byCode("M99.02")],
      },
      {
        id: "bundle-lumbar-pi",
        name: "Lumbar PI Bundle",
        diagnosisIds: [byCode("S33.5XXA"), byCode("M54.50"), byCode("M62.830"), byCode("M99.03")],
      },
      {
        id: "bundle-right-shoulder",
        name: "Right Shoulder PI Bundle",
        diagnosisIds: [byCode("S43.401A"), byCode("M25.511")],
      },
      {
        id: "bundle-left-shoulder",
        name: "Left Shoulder PI Bundle",
        diagnosisIds: [byCode("S43.402A"), byCode("M25.512")],
      },
      {
        id: "bundle-right-knee",
        name: "Right Knee PI Bundle",
        diagnosisIds: [byCode("M25.561"), byCode("S83.511A")],
      },
      {
        id: "bundle-left-knee",
        name: "Left Knee PI Bundle",
        diagnosisIds: [byCode("M25.562"), byCode("S83.512A")],
      },
      {
        id: "bundle-right-elbow",
        name: "Right Elbow PI Bundle",
        diagnosisIds: [byCode("M25.521")],
      },
      {
        id: "bundle-left-elbow",
        name: "Left Elbow PI Bundle",
        diagnosisIds: [byCode("M25.522")],
      },
      {
        id: "bundle-mvc-misc",
        name: "MVC / Misc Bundle",
        diagnosisIds: [byCode("V43.52XA"), byCode("V43.62XA"), byCode("G44.309")],
      },
    ],
  };
}

// ---- 1. MVA Role Detection --------------------------------------------------

test("detects DRIVER and PASSENGER in Objective, ignoring false positives", () => {
  const driver = detectMvaRoleFromEncounters([
    {
      appointmentType: "Initial Exam",
      encounterDate: "2026-12-01",
      objective: "<p>History of MVA: Patient was the restrained DRIVER when struck on the passenger side.</p>",
    },
  ]);
  assert.equal(driver?.role, "driver");
  assert.equal(driver?.code, "V43.52XA");

  const passenger = detectMvaRoleFromEncounters([
    {
      appointmentType: "Initial Exam",
      encounterDate: "2026-12-01",
      objective: "<p>Her husband was the driver. Patient was the front seat passenger when the driver's door was hit.</p>",
    },
  ]);
  assert.equal(passenger?.role, "passenger");
  assert.equal(passenger?.code, "V43.62XA");

  const falsePos = detectMvaRoleFromEncounters([
    {
      appointmentType: "Initial Exam",
      encounterDate: "2026-12-01",
      objective: "<p>Impact on the passenger side and driver's door. The other driver fled the scene.</p>",
    },
  ]);
  assert.equal(falsePos, null);
});

// ---- 2. MRI Stenosis & Disc Findings with Clause-Level Negation -------------

test("MRI stenosis rejects all negated forms and catches positive / contrast clauses", () => {
  const negated = analyzeMriFindings([
    {
      regions: ["Cervical Spine"],
      findings:
        "C3-C4: No stenosis. C4-C5: Without stenosis or herniation. C5-C6: Negative for stenosis. " +
        "C6-C7: No central or foraminal stenosis. No significant stenosis. Free of stenosis. Stenosis: none.",
    },
    {
      regions: ["Lumbar Spine"],
      findings: "L4-L5: No spinal canal or neural foraminal stenosis. L5-S1: Absence of stenosis; no disc bulge or protrusion.",
    },
  ]);
  assert.equal(negated.cervical.stenosis, false);
  assert.equal(negated.cervical.discHerniationOrBulge, false);
  assert.equal(negated.lumbar.stenosis, false);
  assert.equal(negated.lumbar.discHerniationOrBulge, false);

  const contrastPositive = analyzeMriFindings([
    {
      regions: ["Cervical Spine"],
      findings:
        "C5-C6: 3 mm disc protrusion. No central canal stenosis, but mild bilateral neural foraminal stenosis. " +
        "C7-T1: 2 mm disc bulge indenting the thecal sac.",
    },
    {
      regions: ["Lumbar Spine"],
      findings: "L4-L5: 4 mm disc herniation with moderate central canal stenosis. L5-S1: 3 mm disc bulge.",
    },
  ]);
  assert.equal(contrastPositive.cervical.stenosis, true);
  assert.equal(contrastPositive.cervical.discHerniationOrBulge, true);
  assert.equal(contrastPositive.cervical.c7t1DiscHerniationOrBulge, true);
  assert.equal(contrastPositive.lumbar.stenosis, true);
  assert.equal(contrastPositive.lumbar.discHerniationOrBulge, true);
});

test("C7-T1 negated bulge does NOT trigger M50.93, while C7/T1 and C7–T1 positive bulges do", () => {
  const neg = analyzeMriFindings([
    {
      regions: ["Cervical Spine"],
      findings: "C5-C6: 3 mm disc bulge. C7-T1: No disc bulge, protrusion, or herniation.",
    },
  ]);
  assert.equal(neg.cervical.discHerniationOrBulge, true);
  assert.equal(neg.cervical.c7t1DiscHerniationOrBulge, false);

  const pos = analyzeMriFindings([
    {
      regions: ["Cervical Spine"],
      findings: "C7/T1 level: mild disc protrusion without stenosis.",
    },
  ]);
  assert.equal(pos.cervical.c7t1DiscHerniationOrBulge, true);
  assert.equal(pos.cervical.stenosis, false);
});

// ---- 3. Full Proposal Ordering, Saved Bundles (M99.01), Grouping & Unbundled Regions ----

test("full proposal: Driver #1, Headaches #2, saved Cervical PI Bundle (with M99.01) + MRI codes grouped, Thoracic, Lumbar + MRI, Right Shoulder, unbundled Left Ankle/Foot", () => {
  const library = glendaleSavedLibrary();
  const result = buildDiagnosisProposal({
    billingLibrary: library,
    existingDiagnoses: [],
    encounters: [
      {
        appointmentType: "Initial Exam",
        encounterDate: "2026-12-01",
        objective: "<p>Patient was the DRIVER of a sedan.</p>",
      },
    ],
    chiefComplaints: [
      "Headaches",
      "Neck pain",
      "Upper back pain",
      "Low back pain",
      "Right shoulder pain",
      "Left ankle/foot pain",
    ],
    mriReferrals: [
      {
        regions: ["Cervical Spine"],
        findings: "C5-C6: 3 mm disc herniation with mild neural foraminal stenosis. C7–T1: 2 mm disc bulge.",
      },
      {
        regions: ["Lumbar Spine"],
        findings: "L4-L5: 4 mm disc bulge. No central or foraminal stenosis.",
      },
    ],
  });

  const codes = result.proposed_final_order.map((x) => x.code);

  // Position #1: Driver, Position #2: Headaches
  assert.equal(codes[0], "V43.52XA");
  assert.equal(codes[1], "G44.309");

  // Saved Cervical PI Bundle includes M99.01, followed immediately by Cervical MRI codes (M99.51, M50.10, M50.20, M50.93)
  const cervicalIdx = codes.indexOf("S13.4XXA");
  assert.equal(cervicalIdx, 2);
  // Auto-order (Mike, 2026-12-22): S codes first, then structural (disc/stenosis),
  // then other M (muscle spasm), then general pain, then segmental dysfunction.
  assert.deepEqual(codes.slice(2, 10), [
    "S13.4XXA",
    "M99.51", // positive cervical stenosis
    "M50.10", // cervical herniation/bulge
    "M50.20", // cervical herniation/bulge
    "M50.93", // C7-T1 bulge
    "M62.838",
    "M54.2",
    "M99.01", // from saved Cervical PI Bundle!
  ]);

  // Thoracic PI Bundle next
  assert.deepEqual(codes.slice(10, 13), ["S23.3XXA", "M54.6", "M99.02"]);

  // Lumbar PI Bundle + Lumbar MRI bulge (M51.16, M51.17), NO M99.53 because stenosis was negated!
  assert.deepEqual(codes.slice(13, 19), ["S33.5XXA", "M51.16", "M51.17", "M62.830", "M54.50", "M99.03"]);
  assert.ok(!codes.includes("M99.53"), "Negated lumbar stenosis must NOT add M99.53");

  // Right Shoulder PI Bundle
  assert.deepEqual(codes.slice(19, 21), ["S43.401A", "M25.511"]);

  // Unbundled Left Ankle/Foot -> M25.572 with source "Diagnosis Macro" + unbundled_regions note
  assert.equal(codes[21], "M25.572");
  const ankleAddition = result.proposed_additions.find((a) => a.code === "M25.572");
  assert.equal(ankleAddition?.source, "Diagnosis Macro");
  assert.equal(result.unbundled_regions.length, 1);
  assert.equal(result.unbundled_regions[0].region, "Left Ankle/Foot");
  assert.equal(result.unbundled_regions[0].fallback_code, "M25.572");

  // Verify Bundle source format matches UI
  const m9901 = result.proposed_additions.find((a) => a.code === "M99.01");
  assert.equal(m9901?.source, "Bundle: Cervical PI Bundle");
});

test("bilateral complaints match both Right and Left saved bundles", () => {
  const library = glendaleSavedLibrary();
  const parsed = parseChiefComplaints(["Bilateral knees"]);
  assert.equal(parsed.length, 2);
  assert.equal(matchSavedBundleForRegion(library.bundles, "knee", "right")?.name, "Right Knee PI Bundle");
  assert.equal(matchSavedBundleForRegion(library.bundles, "knee", "left")?.name, "Left Knee PI Bundle");
});

// ---- 4. Deduplication, Preserving Existing Codes, include_codes & exclude_codes ----

test("never removes existing diagnosis codes, deduplicates case/dot-insensitively, and respects exclude_codes & include_codes", () => {
  const library = glendaleSavedLibrary();
  const existing: PatientDiagnosisEntry[] = [
    { id: "ex-1", code: "m54.2", description: "Cervicalgia", source: "Manual", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "ex-2", code: "R42", description: "Dizziness and giddiness", source: "Manual", createdAt: "2026-12-01T00:00:00.000Z" },
  ];

  const result = buildDiagnosisProposal({
    billingLibrary: library,
    existingDiagnoses: existing,
    encounters: [{ appointmentType: "Initial Exam", objective: "<p>Patient was the passenger.</p>" }],
    chiefComplaints: ["Neck"],
    specialistDocuments: [
      {
        fileName: "Dr_Armen_Pain_Mgmt_Report.pdf",
        text: "Assessment / ICD-10:\nM54.12 - Cervical radiculopathy\nG89.29 Other chronic pain\nSuite A12, Room B10, Fax 818-555-0199, C5-C6 level, CPT 99204, N95 mask.",
      },
    ],
    includeCodes: ["G89.29"],
    excludeCodes: ["M62.838", "R42"], // R42 is existing, so exclude_codes must NEVER remove it!
  });

  const proposedCodes = result.proposed_additions.map((a) => a.code);
  const finalCodes = result.proposed_final_order.map((a) => a.code);

  // Passenger code #1
  assert.equal(finalCodes[0], "V43.62XA");
  // M54.2 already existed -> NOT in proposed_additions, still in final order
  assert.ok(!proposedCodes.includes("M54.2"));
  assert.ok(finalCodes.some((c) => c.toUpperCase() === "M54.2"));
  // M62.838 excluded -> NOT in proposed_additions or final order
  assert.ok(!proposedCodes.includes("M62.838"));
  assert.ok(!finalCodes.includes("M62.838"));
  // R42 was already on patient -> MUST be preserved even though listed in excludeCodes
  assert.ok(finalCodes.includes("R42"));
  // G89.29 approved via includeCodes -> added with specialist report source
  const g89 = result.proposed_additions.find((a) => a.code === "G89.29");
  assert.ok(g89);
  assert.equal(g89.source, "Specialist Report: Dr_Armen_Pain_Mgmt_Report.pdf");
  // M54.12 from specialist PDF was NOT approved -> stays in specialist_report_suggestions only, NOT auto-added
  assert.ok(!proposedCodes.includes("M54.12"));
  assert.ok(result.specialist_report_suggestions.some((s) => s.code === "M54.12"));
  // False positives filtered out
  assert.ok(!result.specialist_report_suggestions.some((s) => ["A12", "B10", "N95"].includes(s.code)));
});

test("specialist PDF ICD extraction filters false positives cleanly", () => {
  const library = glendaleSavedLibrary();
  const lookup = new Map(library.diagnoses.map((d) => [d.code.replace(/\./g, "").toUpperCase(), d]));
  const suggestions = extractIcdCodesFromSpecialistText(
    [
      {
        fileName: "Ortho_Consult_Report.pdf",
        text: [
          "Office: Suite A12, Room B20, Floor F03, Page P01, Form F10",
          "Date: 12/15/2026 | Phone: 818-555-1234 | CPT: 99204 | HCPCS: G0008",
          "Levels examined: C5-C6, L4-L5, S1. Vitamin B12 normal, HbA1C normal.",
          "Diagnosis Codes (ICD-10):",
          "M50.122 - Cervical disc disorder at C5-C6 level with radiculopathy",
          "S43.401A - Unspecified sprain of right shoulder joint, initial encounter",
        ].join("\n"),
      },
    ],
    lookup,
    new Set(),
    new Set(),
  );

  assert.deepEqual(
    suggestions.map((s) => s.code),
    ["M50.122", "S43.401A"],
  );
  assert.equal(suggestions[0].source_file, "Ortho_Consult_Report.pdf");
});

// ---- 5. End-to-End MCP Tools (list, suggest, apply -> confirm, CAS save, gates) ----

function makeMockCaller(opts: {
  kvStore: Map<string, { value: unknown; updatedAt: string | null }>;
  patient: PatientRowLite;
  encounters: EncounterFullRow[];
  officeWrites?: boolean;
  role?: "owner" | "staff_view";
  fileBytes?: Record<string, Uint8Array>;
}): McpCaller {
  const kvStore = opts.kvStore;
  const reader: McpReader = {
    async patients() {
      return { ok: true, data: [opts.patient] };
    },
    async appointments() {
      return { ok: true, data: [] };
    },
    async encounters() {
      return { ok: true, data: [] };
    },
    async memberRow() {
      return { ok: true, data: null };
    },
    async profile() {
      return { ok: true, data: null };
    },
    async encounterNotesForPatient() {
      return { ok: true, data: [] };
    },
    async encounterNoteById() {
      return { ok: true, data: null };
    },
    async files() {
      return { ok: true, data: [] };
    },
    async kv(_ws, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) {
        const hit = kvStore.get(k);
        if (hit) m.set(k, hit.value);
      }
      return { ok: true, data: m };
    },
    async downloadFile(storagePath) {
      const bytes = opts.fileBytes?.[storagePath];
      if (!bytes) return { ok: false, error: "not found" };
      return { ok: true, data: bytes };
    },
  };

  const files: McpFileWriter = {
    async kvSnapshot(_ws, key) {
      const hit = kvStore.get(key);
      if (!hit) return { ok: true, data: { value: null, updatedAt: null } };
      return { ok: true, data: { value: hit.value, updatedAt: hit.updatedAt } };
    },
    async kvReplace(_ws, key, value, expectedUpdatedAt) {
      const hit = kvStore.get(key);
      const currentAt = hit?.updatedAt ?? null;
      if (currentAt !== expectedUpdatedAt) {
        return { ok: false, error: "conflict", conflict: true };
      }
      kvStore.set(key, { value, updatedAt: `ts-${Date.now()}-${Math.random()}` });
      return { ok: true };
    },
    async uploadPdf() {
      return { ok: true };
    },
    async signedUrl() {
      return null;
    },
  };

  const encounters: McpEncounterWriter = {
    async encountersForPatient() {
      return { ok: true, data: opts.encounters };
    },
    async encounterById() {
      return { ok: false, error: "not used" };
    },
    async insertEncounter() {
      return { ok: false, error: "not used" };
    },
    async updateEncounter() {
      return { ok: false, error: "not used" };
    },
  };

  return {
    userId: "user-mike",
    workspaceId: "ws-glendale",
    workspaceName: "Prime Spine Glendale",
    email: "mike@primespine.com",
    role: opts.role === "staff_view" ? "staff" : "owner",
    access: buildAccess({ role: opts.role === "staff_view" ? "staff" : "owner", customPermissions: opts.role === "staff_view" ? { patients: "view", billing: "view" } : null }),
    timezone: "America/Los_Angeles",
    locations: [],
    closedStatuses: [],
    office: { multiLocation: false, locations: [] },
    demo: false,
    demoOnly: false,
    writesEnabled: true,
    referralWrites: true,
    officeWrites: opts.officeWrites ?? true,
    confirmSecret: SECRET,
    reader,
    writer: {} as McpWriter,
    referrals: {} as McpReferralWriter,
    files,
    encounters,
  };
}

test("MCP tools: list_diagnosis_bundles, suggest_diagnoses (with scanned PDF skip), apply -> confirm -> idempotent repeat", async () => {
  const savedLib = glendaleSavedLibrary();
  const kvStore = new Map<string, { value: unknown; updatedAt: string | null }>([
    ["casemate.billing-macros.v1", { value: savedLib, updatedAt: "ts-1" }],
    [
      PATIENT_DIAGNOSES_STORAGE_KEY,
      {
        value: {
          "pat-1": [
            { id: "pdx-existing", code: "R42", description: "Dizziness and giddiness", source: "Manual", createdAt: "2026-12-01T00:00:00.000Z" },
          ],
        },
        updatedAt: "ts-dx-1",
      },
    ],
    [
      KEYS.files,
      {
        value: {
          folders: [{ id: "fld-1", name: "Doe, Jane", parentId: null, patientId: "pat-1" }],
          files: [
            {
              id: "file-spec-1",
              folderId: "fld-1",
              name: "Dr_Armen_Pain_Report.pdf",
              storagePath: "ws-glendale/spec1.pdf",
              mimeType: "application/pdf",
              sizeBytes: 1200,
              createdAt: "2026-12-10T00:00:00.000Z",
            },
            {
              id: "file-scan-2",
              folderId: "fld-1",
              name: "Scanned_Ortho_Report.pdf",
              storagePath: "ws-glendale/scan2.pdf",
              mimeType: "application/pdf",
              sizeBytes: 1200,
              createdAt: "2026-12-09T00:00:00.000Z",
            },
          ],
        },
        updatedAt: "ts-files-1",
      },
    ],
  ]);

  const patient: PatientRowLite = {
    id: "pat-1",
    full_name: "Doe, Jane",
    dob: "1990-05-10",
    sex: "Female",
    phone: "(818) 555-0100",
    email: null,
    address: null,
    attorney: "Test Law",
    case_status: "Active",
    date_of_loss: "2026-11-25",
    matrix: {},
    alerts: [],
    is_cash_patient: false,
    location_id: null,
    related_cases: null,
    mri_referrals: [
      {
        regions: ["Cervical Spine"],
        findings: "C5-C6: 3 mm disc herniation with mild neural foraminal stenosis.",
      },
    ],
    xray_referrals: [],
    specialist_referrals: [],
  };

  const encounters: EncounterFullRow[] = [
    {
      id: "enc-1",
      workspace_id: "ws-glendale",
      patient_id: "pat-1",
      patient_name: "Doe, Jane",
      provider: "Dr. Mike",
      appointment_type: "Initial Exam",
      encounter_date: "2026-12-01",
      start_time: "09:00",
      soap: {
        subjective: "<p>Chief Complaints: Headaches, Neck pain</p>",
        objective: "<p>Patient was the restrained DRIVER. Chief Complaints: Headaches, Neck pain.</p>",
        assessment: "",
        plan: "",
      },
      macro_runs: [],
      diagnoses: [],
      charges: [],
      signed: true,
      signed_at: "2026-12-01T10:00:00.000Z",
      created_at_record: "2026-12-01T09:00:00.000Z",
      updated_at_record: "2026-12-01T10:00:00.000Z",
      updated_at: "2026-12-01T10:00:00.000Z",
    },
  ];

  const caller = makeMockCaller({
    kvStore,
    patient,
    encounters,
    fileBytes: {
      "ws-glendale/spec1.pdf": new Uint8Array([1, 2, 3]),
      "ws-glendale/scan2.pdf": new Uint8Array([4, 5, 6]),
    },
  });

  const fakeExtractPdf = async (bytes: Uint8Array) => {
    if (bytes[0] === 1) {
      return {
        ok: true as const,
        pageCount: 1,
        pages: ["Assessment (ICD-10): G89.29 - Other chronic pain"],
        text: "Assessment (ICD-10): G89.29 - Other chronic pain",
      };
    }
    // Simulate scanned PDF with no extractable text
    return { ok: true as const, pageCount: 2, pages: ["", ""], text: "" };
  };

  // 1. goat_list_diagnosis_bundles
  const listRes = await listDiagnosisBundlesTool.run(caller, {}, NOW);
  assert.equal(listRes.ok, true);
  if (listRes.ok) {
    assert.equal(listRes.data.bundles_source, "office");
    assert.equal(listRes.data.bundle_count, 10);
    const cerv = (listRes.data.bundles as Array<{ name: string; codes: Array<{ code: string }> }>).find(
      (b) => b.name === "Cervical PI Bundle",
    );
    assert.ok(cerv?.codes.some((c) => c.code === "M99.01"));
  }

  // 2. goat_suggest_diagnoses
  const suggestRes = await runSuggestDiagnoses(caller, { patient_id: "pat-1" }, fakeExtractPdf);
  assert.equal(suggestRes.ok, true);
  if (suggestRes.ok) {
    const order = (suggestRes.data.proposed_final_order as Array<{ code: string }>).map((x) => x.code);
    assert.equal(order[0], "V43.52XA");
    assert.equal(order[1], "G44.309");
    assert.ok(order.includes("M99.01"));
    assert.ok(order.includes("M99.51"));
    assert.ok(order.includes("M50.10"));
    assert.ok(order.includes("M50.20"));
    assert.ok(order.includes("R42"), "existing R42 preserved");
    // Specialist suggestion surfaced, not auto-added
    const specSugg = suggestRes.data.specialist_report_suggestions as Array<{ code: string }>;
    assert.equal(specSugg.length, 1);
    assert.equal(specSugg[0].code, "G89.29");
    assert.ok(!order.includes("G89.29"));
    // Scanned PDF gracefully noted
    const notes = suggestRes.data.specialist_pdf_notes as string[];
    assert.ok(notes.some((n) => n.includes("Scanned_Ortho_Report.pdf")));
  }

  // 3. goat_apply_diagnoses (preview with approved specialist code G89.29)
  const prepRes = await runPrepareApplyDiagnoses(
    caller,
    { patient_id: "pat-1", include_codes: ["G89.29"] },
    NOW,
    fakeExtractPdf,
  );
  assert.equal(prepRes.ok, true);
  assert.ok(prepRes.ok && typeof prepRes.data.confirm_token === "string");
  const token = prepRes.ok ? (prepRes.data.confirm_token as string) : "";

  // 4. goat_confirm_apply_diagnoses (saves to casemate.patient-diagnoses.v1)
  const confRes = await confirmApplyDiagnosesTool.run(caller, { confirm_token: token }, NOW);
  assert.equal(confRes.ok, true);
  if (confRes.ok) {
    assert.equal(confRes.data.saved, true);
    const savedMap = kvStore.get(PATIENT_DIAGNOSES_STORAGE_KEY)?.value as Record<string, PatientDiagnosisEntry[]>;
    const savedList = savedMap["pat-1"];
    assert.equal(savedList[0].code, "V43.52XA");
    assert.equal(savedList[1].code, "G44.309");
    assert.ok(savedList.some((e) => e.code === "G89.29"));
    assert.ok(savedList.some((e) => e.id === "pdx-existing" && e.code === "R42"));
    // Exact NoteGoat UI shape
    for (const entry of savedList) {
      assert.ok(entry.id && entry.code && entry.description && entry.source && entry.createdAt);
    }
  }

  // 5. Idempotent re-confirm returns already_saved: true
  const repeatRes = await confirmApplyDiagnosesTool.run(caller, { confirm_token: token }, NOW);
  assert.equal(repeatRes.ok, true);
  if (repeatRes.ok) {
    assert.equal(repeatRes.data.already_saved, true);
    assert.equal(repeatRes.repeat, true);
  }

  // 6. Write gate blocks when officeWrites is off
  const offCaller = makeMockCaller({ kvStore, patient, encounters, officeWrites: false });
  assert.ok(applyDiagnosesTool.gate?.(offCaller)?.message.includes("G.O.A.T.+ Write"));
});

test("falls back to built-in bundles only when office has no saved bundles", () => {
  const lib = normalizeBillingMacroLibrary(null);
  assert.ok(lib.bundles.length > 0);
});

// ---- 6. Automatic diagnosis ordering (Mike, 2026-12-22) ----

const dx = (code: string, description = code) => ({ code, description });

test("auto-order: full top-down anatomical order (MVA → Head → Cervical → Thoracic → Lumbar → Shoulder → Elbow → Wrist/Hand → Hip → Knee → Ankle/Foot → other)", () => {
  const shuffled = [
    dx("M25.572", "Pain in left ankle and joints of left foot"),
    dx("M25.561", "Pain in right knee"),
    dx("E11.9", "Type 2 diabetes mellitus without complications"),
    dx("M25.551", "Pain in right hip"),
    dx("S63.501A", "Unspecified sprain of right wrist, initial encounter"),
    dx("M77.10", "Lateral epicondylitis, unspecified elbow"),
    dx("S43.401A", "Unspecified sprain of right shoulder joint, initial encounter"),
    dx("S33.5XXA", "Sprain of ligaments of lumbar spine, initial encounter"),
    dx("M54.6", "Pain in thoracic spine"),
    dx("S13.4XXA", "Sprain of ligaments of cervical spine, initial encounter"),
    dx("G44.309", "Post-traumatic headache, unspecified, not intractable"),
    dx("V43.52XA", "Car driver injured in collision with other type car in traffic accident, initial encounter"),
  ];
  assert.deepEqual(sortDiagnosisCodes(shuffled).map((d) => d.code), [
    "V43.52XA",
    "G44.309",
    "S13.4XXA",
    "M54.6",
    "S33.5XXA",
    "S43.401A",
    "M77.10",
    "S63.501A",
    "M25.551",
    "M25.561",
    "M25.572",
    "E11.9",
  ]);
  // Region detection by code
  assert.equal(diagnosisRegionOf(dx("M54.12")), "cervical");
  assert.equal(diagnosisRegionOf(dx("M51.24")), "thoracic");
  assert.equal(diagnosisRegionOf(dx("M51.17")), "lumbar");
  assert.equal(diagnosisRegionOf(dx("M54.41")), "lumbar");
  assert.equal(diagnosisRegionOf(dx("M48.06")), "lumbar");
  assert.equal(diagnosisRegionOf(dx("M99.52")), "thoracic");
  assert.equal(diagnosisRegionOf(dx("M25.431", "Pain in right wrist")), "wrist_hand");
  assert.equal(diagnosisRegionOf(dx("S93.492A")), "ankle_foot");
});

test("auto-order: within a region, S codes before M codes; structural M before general pain before segmental dysfunction", () => {
  const spine = [
    dx("M99.01", "Segmental and somatic dysfunction of cervical region"),
    dx("M54.2", "Cervicalgia"),
    dx("M50.20", "Other cervical disc displacement, unspecified cervical region"),
    dx("S13.4XXA", "Sprain of ligaments of cervical spine, initial encounter"),
    dx("M54.12", "Radiculopathy, cervical region"),
  ];
  assert.deepEqual(sortDiagnosisCodes(spine).map((d) => d.code), ["S13.4XXA", "M50.20", "M54.12", "M54.2", "M99.01"]);

  const lumbar = [
    dx("M99.03"), dx("M54.50"), dx("S39.012A"), dx("M54.16"), dx("M51.16"),
  ];
  assert.deepEqual(sortDiagnosisCodes(lumbar).map((d) => d.code), ["S39.012A", "M54.16", "M51.16", "M54.50", "M99.03"]);

  const knee = [dx("M25.561", "Pain in right knee"), dx("M23.91"), dx("S83.511A", "Sprain of anterior cruciate ligament of right knee, initial encounter")];
  assert.deepEqual(sortDiagnosisCodes(knee).map((d) => d.code), ["S83.511A", "M23.91", "M25.561"]);

  const ankle = [dx("M25.572"), dx("M25.472"), dx("S93.492A")];
  assert.deepEqual(sortDiagnosisCodes(ankle).map((d) => d.code), ["S93.492A", "M25.472", "M25.572"]);

  // Head: S06 concussion before G44 headache
  assert.deepEqual(sortDiagnosisCodes([dx("G44.309"), dx("S06.0X0A")]).map((d) => d.code), ["S06.0X0A", "G44.309"]);

  // Stable ties keep original order; nothing dropped or duplicated
  const ties = [dx("M25.572"), dx("M25.571"), dx("M25.579")];
  assert.deepEqual(sortDiagnosisCodes(ties).map((d) => d.code), ["M25.572", "M25.571", "M25.579"]);
  const others = [dx("Z00.00"), dx("E11.9"), dx("V43.52XA")];
  assert.deepEqual(sortDiagnosisCodes(others).map((d) => d.code), ["V43.52XA", "Z00.00", "E11.9"]);

  // Concurrent manual additions are inserted in place without reshuffling existing entries
  assert.deepEqual(
    insertDiagnosesInOrder([dx("V43.52XA"), dx("M25.572"), dx("E11.9")], [dx("S93.492A"), dx("M25.472")]).map((d) => d.code),
    ["V43.52XA", "S93.492A", "M25.472", "M25.572", "E11.9"],
  );
});

test("MCP tools: manually adding S93.492A + M25.472 onto a chart with M25.572 saves S93.492A, M25.472, M25.572", async () => {
  const savedLib = glendaleSavedLibrary();
  const kvStore = new Map<string, { value: unknown; updatedAt: string | null }>([
    ["casemate.billing-macros.v1", { value: savedLib, updatedAt: "ts-1" }],
    [
      PATIENT_DIAGNOSES_STORAGE_KEY,
      {
        value: {
          "pat-ankle": [
            { id: "pdx-ankle-pain", code: "M25.572", description: "Pain in left ankle and joints of left foot", source: "Diagnosis Macro", createdAt: "2026-12-01T00:00:00.000Z" },
          ],
        },
        updatedAt: "ts-dx-1",
      },
    ],
    [KEYS.files, { value: { folders: [], files: [] }, updatedAt: "ts-files-1" }],
  ]);
  const patient = {
    id: "pat-ankle",
    full_name: "Ankle, Test",
    dob: "1990-05-10",
    sex: "Female",
    phone: null,
    email: null,
    address: null,
    attorney: null,
    case_status: "Active",
    date_of_loss: "2026-11-25",
    matrix: {},
    alerts: [],
    is_cash_patient: false,
    location_id: null,
    related_cases: null,
    mri_referrals: [],
    xray_referrals: [],
    specialist_referrals: [],
  } as unknown as PatientRowLite;
  const caller = makeMockCaller({ kvStore, patient, encounters: [] });

  const manual = [
    { code: "S93.492A", description: "Sprain of other ligament of left ankle, initial encounter", source: "Manual" },
    { code: "M25.472", description: "Effusion, left ankle", source: "Manual" },
  ];
  const prep = await runPrepareApplyDiagnoses(caller, { patient_id: "pat-ankle", include_codes: manual, include_specialist_pdfs: false }, NOW);
  assert.equal(prep.ok, true);
  if (!prep.ok) return;
  const previewOrder = (prep.data.proposed_final_order as Array<{ code: string }>).map((x) => x.code);
  assert.deepEqual(previewOrder, ["S93.492A", "M25.472", "M25.572"]);
  const token = prep.data.confirm_token as string;
  assert.ok(token);

  const conf = await confirmApplyDiagnosesTool.run(caller, { confirm_token: token }, NOW);
  assert.equal(conf.ok, true);
  if (conf.ok) {
    assert.deepEqual((conf.data.diagnoses as Array<{ code: string }>).map((x) => x.code), ["S93.492A", "M25.472", "M25.572"]);
  }
  const savedMap = kvStore.get(PATIENT_DIAGNOSES_STORAGE_KEY)?.value as Record<string, PatientDiagnosisEntry[]>;
  assert.deepEqual(savedMap["pat-ankle"].map((e) => e.code), ["S93.492A", "M25.472", "M25.572"]);
  assert.ok(savedMap["pat-ankle"].some((e) => e.id === "pdx-ankle-pain"), "existing entry kept (same id)");
});
