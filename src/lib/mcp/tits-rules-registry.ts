/**
 * The one master list of T.I.T.S. / G.O.A.T.+ rules. Every rule has ONE
 * permanent ID: amend a rule in place, never add a look-alike, and never reuse
 * a retired ID. doc_rules are the numbers in Mike's Word document of
 * 2026-12-26 (S0-n = Section 0). docs/TITS_RULES.md is generated from this
 * file (renderTitsRulesMarkdown) and a test keeps them equal.
 */
export type TitsRuleLayer = "tits_code" | "goat_plus_workflow" | "office_process";

export interface TitsRule {
  id: string;
  title: string;
  layer: TitsRuleLayer;
  summary: string;
  doc_rules: string[];
  /** "file :: function" that enforces a tits_code rule. */
  code: string[];
  /** True when the server counts each time it fires. */
  counted: boolean;
}

export const TITS_RULES: readonly TitsRule[] = [
  { id: "CARD-01", title: "Live macro choices only", layer: "tits_code", summary: "Every card option is read from the live NoteGoat macro; a value that is not a choice is refused.", doc_rules: ["37","44","S0-1"], code: ["src/lib/mcp/macro-choices.ts :: buildMacroChoicesForExam, applyMacroPromptUpdates","src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan"], counted: true },
  { id: "CARD-02", title: "Same prompt wording, previous value shown", layer: "tits_code", summary: "Prompts read \"Region Movement — Prev: X/Y°\" or \"Region Field — was: X\".", doc_rules: ["38"], code: ["src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan"], counted: true },
  { id: "CARD-03", title: "Skip means No Change", layer: "tits_code", summary: "No \"No Change\" option is ever added. Skip, or Next with nothing picked, keeps everything.", doc_rules: ["39"], code: ["src/lib/mcp/tits-card-plan.ts :: live"], counted: true },
  { id: "CARD-04", title: "Single-pick fields hide the current value", layer: "tits_code", summary: "Only the other live choices are offered.", doc_rules: ["40"], code: ["src/lib/mcp/tits-card-plan.ts :: remaining"], counted: true },
  { id: "CARD-05", title: "Card bundling", layer: "tits_code", summary: "Subjective card(s) first, then Objective region by region (ROM, Orthopedic, Musculature), whole groups together, 8 questions max per card.", doc_rules: ["50","52","S0-6"], code: ["src/lib/mcp/tits-card-plan.ts :: packCards"], counted: true },
  { id: "CARD-06", title: "Stepped pop-up cards, next card right away", layer: "goat_plus_workflow", summary: "Use pop-up cards, never plain text; show the next card as soon as one finishes.", doc_rules: ["35","36"], code: [], counted: false },
  { id: "CARD-07", title: "Re-exams cover Subjective, Objective and Assessment", layer: "goat_plus_workflow", summary: "Include everything that is a macro card; not on regular office visits.", doc_rules: ["29"], code: [], counted: false },
  { id: "CARD-08", title: "Hold answers, save once at the end", layer: "goat_plus_workflow", summary: "No writes between cards; one wrap-up after the exam (diagnoses, PDF, Outlook draft).", doc_rules: ["50"], code: [], counted: false },
  { id: "SUBJ-01", title: "Pain and Frequency steps", layer: "tits_code", summary: "3 steps down from the previous pain score, Constant first then Intermittent.", doc_rules: ["41","42"], code: ["src/lib/mcp/tits-card-plan.ts :: painQuestion"], counted: true },
  { id: "SUBJ-02", title: "Intermittent stays Intermittent", layer: "tits_code", summary: "Once a complaint is Intermittent, Constant is not offered again.", doc_rules: ["43"], code: ["src/lib/mcp/tits-card-plan.ts :: painQuestion"], counted: true },
  { id: "SUBJ-03", title: "Resolved complaint reads only Resolved", layer: "tits_code", summary: "Pain first; a Resolved complaint drops every other line and is not asked about on later cards.", doc_rules: ["30","S0-3"], code: ["src/lib/subjective-resolved.ts :: collapseResolvedSubjective","src/lib/mcp/macro-choices.ts :: applyMacroPromptUpdates","src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamObjectiveCleanup","src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan"], counted: true },
  { id: "SUBJ-04", title: "Each complaint asked separately", layer: "tits_code", summary: "Duration, Location, Provocative and Palliative are separate questions per complaint.", doc_rules: ["45"], code: ["src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan"], counted: true },
  { id: "SUBJ-05", title: "Provocative / Palliative: tap to remove", layer: "tits_code", summary: "Only the active items are listed; tapping removes them.", doc_rules: ["46"], code: ["src/lib/mcp/tits-card-plan.ts :: choiceQuestion"], counted: true },
  { id: "ROM-01", title: "ROM: one movement per question, never lower", layer: "tits_code", summary: "5° steps from the previous value up to Normal (WNL). No combined presets.", doc_rules: ["47"], code: ["src/lib/tits-rom-progression.ts :: improvingRomOptions","src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan"], counted: true },
  { id: "ROM-02", title: "Optional ROM target auto-progression", layer: "tits_code", summary: "With ending targets, each exam steps by exactly 5° or 10°, holds at target and gets no ROM card. Without targets, or if 5/10 cannot reach it, normal cards.", doc_rules: ["new 12/26"], code: ["src/lib/tits-rom-progression.ts :: strictRomProgression","src/lib/mcp/tools/report-fast-path-tools.ts :: reportSessionPlanTool (rom_targets)"], counted: true },
  { id: "ORTHO-01", title: "Orthopedic tests; stop asking Did Not Perform", layer: "tits_code", summary: "Every Initial Exam test stays on the card, including Negative ones, until it was set to Did Not Perform.", doc_rules: ["48","S0-2"], code: ["src/lib/mcp/tits-card-plan.ts :: didNotPerformTests"], counted: true },
  { id: "MUSC-01", title: "Musculature: tap to remove", layer: "tits_code", summary: "Only currently active findings are listed; tapping removes them.", doc_rules: ["46"], code: ["src/lib/mcp/tits-card-plan.ts :: choiceQuestion","src/lib/encounter-copy-forward.ts :: applyObjectiveMusculatureUpdates"], counted: true },
  { id: "EXAM-01", title: "MRI Necessary on the MRI Sent date", layer: "tits_code", summary: "Any visit dated on an MRI Sent date, exam or office visit, gets the MRI Necessary Assessment.", doc_rules: ["16"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules","src/lib/mcp/tits-mri-sent.ts :: applyMriSentAssessment"], counted: true },
  { id: "EXAM-02", title: "Re-Exam with no MRI sent: Continue Conservative Care, or Progress after an MRI", layer: "tits_code", summary: "Replaces a carried Initial Exam, Progress or old imaging Assessment. Continue Conservative Care only while no MRI has been ordered or completed; once an MRI was ordered or completed before this Re-Exam, Progress slow but steady. MRI Necessary on the MRI Sent date still wins. X-Ray alone does not count.", doc_rules: ["16"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules"], counted: true },
  { id: "EXAM-03", title: "Discharge Assessment is Progress", layer: "tits_code", summary: "Progress, slow but steady.", doc_rules: ["18"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules"], counted: true },
  { id: "EXAM-04", title: "Discharge Plan is Completed Treatment", layer: "tits_code", summary: "Replaces any copied Re-Exam Plan.", doc_rules: ["19"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules"], counted: true },
  { id: "EXAM-05", title: "No stale Initial Exam Assessment or New Patient Plan", layer: "tits_code", summary: "Assessment and Plan are matched to each exam visit.", doc_rules: ["17"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules"], counted: true },
  { id: "EXAM-06", title: "Re-Exam Plan frequency is always asked", layer: "tits_code", summary: "1-2 or 2-3 visits per week, from the live Plan macro.", doc_rules: ["49"], code: ["src/lib/mcp/tits-card-plan.ts :: planFrequencyQuestion"], counted: true },
  { id: "EXAM-07", title: "Initial Exam order", layer: "goat_plus_workflow", summary: "Objective first (MVC HX, Vitals, Hx, Limitations, Complaints), then complaint exams. Mike usually does this himself.", doc_rules: ["28"], code: [], counted: false },
  { id: "NOTE-01", title: "Inspection line cleanup", layer: "tits_code", summary: "All Unremarkable lines are removed (whole Head block if nothing else); only Present items stay; no blank gap left.", doc_rules: ["26","27"], code: ["src/lib/report-inspection-cleanup.ts :: cleanInspectionLines"], counted: true },
  { id: "NOTE-02", title: "Keep NoteGoat note layout", layer: "tits_code", summary: "Spacing, bold and chips stay as NoteGoat writes them. Only pasted old-EHR notes need the bot to translate into macros.", doc_rules: ["24","25"], code: ["src/lib/objective-exam-spacing.ts :: normalizeObjectiveExamHeadingSpacing","src/lib/report-inspection-cleanup.ts :: cleanInspectionLines"], counted: true },
  { id: "NOTE-03", title: "Office visits: musculature only in Objective", layer: "tits_code", summary: "Neuro, ROM, orthopedic and inspection lines are not carried onto office visits.", doc_rules: ["15"], code: ["src/lib/treatment-plan-fill.ts :: copySourceSoaSections"], counted: true },
  { id: "NOTE-04", title: "Office visits: Progress Assessment", layer: "tits_code", summary: "Exam-only Assessments (X-Ray necessary or declined, imaging text) become Progress slow but steady.", doc_rules: ["14"], code: ["src/lib/progress-assessment.ts :: shouldUseProgressAssessment","src/lib/treatment-plan-fill.ts :: copySourceSoaSections"], counted: true },
  { id: "TREAT-01", title: "Treatment plan per block (optional)", layer: "goat_plus_workflow", summary: "Mike usually fills the Treatment Plan himself; ask only when one is missing.", doc_rules: ["12"], code: [], counted: false },
  { id: "TREAT-02", title: "Ask before checking visits in", layer: "tits_code", summary: "The preview asks, and warns when nothing is marked Canceled.", doc_rules: ["13"], code: ["src/lib/mcp/tits-check-in.ts :: checkInQuestion"], counted: true },
  { id: "TREAT-03", title: "Close and check out the finished block", layer: "tits_code", summary: "A block (the office visits between two exams) is not done while notes are open.", doc_rules: ["22"], code: ["src/lib/mcp/tools/finish-block-tools.ts :: confirmFinishTreatmentBlockTool"], counted: true },
  { id: "TREAT-04", title: "Redo old-EHR reports from the new plan", layer: "goat_plus_workflow", summary: "Daily Plan text and charges follow the new Treatment Plan, not the old bill.", doc_rules: ["23"], code: [], counted: false },
  { id: "TREAT-05", title: "Who does what", layer: "goat_plus_workflow", summary: "Mike does the Initial Exam and answers exam questions; the bot does the rest.", doc_rules: ["11"], code: [], counted: false },
  { id: "TREAT-06", title: "Adjustment hold / delay", layer: "tits_code", summary: "Leaves adjustment wording and 98940-98943 charges off visits before a date or the X-Ray review, or off the first N visits. Other therapies stay.", doc_rules: ["new 12/26"], code: ["src/lib/tits-adjustment-hold.ts :: resolveAdjustmentHold, withoutAdjustmentPicks, stripAdjustmentCharges","src/lib/treatment-plan-fill.ts :: buildPlanSnippetsFromCoverage","src/lib/mcp/tools/finish-block-tools.ts :: planFinishBlock","src/lib/mcp/tools/advance-report-phase-tools.ts :: treatment_block"], counted: true },
  { id: "TREAT-07", title: "Auto w/CMT pairing", layer: "tits_code", summary: "On a region/day with an adjustment, TPT becomes TPT w/CMT and Manual Traction becomes Manual Traction w/CMT. Without an adjustment, or on a TREAT-06 held visit, they stay plain.", doc_rules: ["new 12/27"], code: ["src/lib/tits-auto-treatments.ts :: pairTreatmentsWithCmt, applyAutoTreatmentRules","src/lib/mcp/tools/treatment-plan-tools.ts :: buildValidatedPlanDays","src/lib/treatment-plan-fill.ts :: buildPlanSnippetsFromCoverage"], counted: true },
  { id: "TREAT-08", title: "Auto ADJ count", layer: "tits_code", summary: "A generic ADJ / Adjustment becomes ADJ (1-2) when 1-2 of Cervical, Thoracic, Lumbar and Hip are adjusted that day, ADJ (3-4) when 3-4 are. Only those four count; every other region gets ADJ (Extremity).", doc_rules: ["new 12/27"], code: ["src/lib/tits-auto-treatments.ts :: resolveAutoAdjustments, isGenericAdjustment, adjCountRegion","src/lib/mcp/tools/treatment-plan-tools.ts :: buildValidatedPlanDays"], counted: true },
  { id: "TREAT-09", title: "Restricted modalities on the same region", layer: "tits_code", summary: "Refuses a Treatment Plan or block fill that puts two or more modalities from the same group on the same body region on the same visit/day. Group A: Shockwave, EMS, and Ultrasound. Group B: LLLT (Low Level Laser Therapy) and Infrared. Combinations across the two groups are allowed. Different regions on the same day and different days are fine. Left and Right count as different regions; bilateral or unsided regions include both sides. IST (Inter-Segmental Traction) is outside both groups and is allowed with Shockwave.", doc_rules: ["new 12/27"], code: ["src/lib/tits-shockwave-ems.ts :: findShockwaveEmsConflict, shockwaveEmsPlanRefusal, shockwaveEmsBlockRefusal","src/lib/mcp/tools/treatment-plan-tools.ts :: planShockwaveEmsRefusal","src/lib/mcp/tools/finish-block-tools.ts :: planFinishBlock, confirmFinishTreatmentBlockTool","src/lib/mcp/tools/advance-report-phase-tools.ts :: advanceReportPhaseTool, confirmAdvanceReportPhaseTool"], counted: true },
  { id: "BILL-01", title: "Exam charges from the price schedule", layer: "tits_code", summary: "Re-Exam and Discharge evaluation charges use the office billing treatment and the price in effect on the visit date.", doc_rules: ["20"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: previewExamCharge"], counted: true },
  { id: "BILL-02", title: "MRI review macro and charge on the review date only", layer: "tits_code", summary: "Regions come from the MRI entry, never Chief Complaints.", doc_rules: ["21"], code: ["src/lib/mcp/tools/report-fast-path-tools.ts :: confirm MRI reviewed"], counted: true },
  { id: "RPT-01", title: "Accuracy before speed", layer: "goat_plus_workflow", summary: "Verify SOAP, codes, billing and PDF text before finishing.", doc_rules: ["1"], code: [], counted: false },
  { id: "RPT-02", title: "Same report as the website", layer: "tits_code", summary: "G.O.A.T.+ builds the PDF with the same template builder as the on-site Report Generator.", doc_rules: ["2"], code: ["src/lib/narrative-document.ts :: buildNarrativePrintableDocument","src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf"], counted: true },
  { id: "RPT-03", title: "Discharge report attaches Initial Exam, Discharge visit and Billing", layer: "tits_code", summary: "Always added for Discharge reports.", doc_rules: ["3"], code: ["src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf"], counted: true },
  { id: "RPT-04", title: "Research Articles stay untouched", layer: "tits_code", summary: "No cleanup step removes them, with or without X-Ray or MRI. A test guards this.", doc_rules: ["4"], code: ["src/lib/report-html-cleanup.ts :: cleanNarrativeReportHtml"], counted: false },
  { id: "RPT-05", title: "Post-discharge specialist visits", layer: "tits_code", summary: "On Discharge reports a visit dated after Discharge shows only \"Referred to X\". Website and G.O.A.T.+.", doc_rules: ["5","S0-4"], code: ["src/lib/tits-post-discharge-guard.ts :: isPostDischargeVisit","src/lib/report-generator.ts :: guardPostDischargeSpecialists"], counted: true },
  { id: "RPT-06", title: "No-MRI Discussion safety net", layer: "tits_code", summary: "Drops the \"referred for further imaging ... MRI positive\" sentences on No MRI cases.", doc_rules: ["6"], code: ["src/lib/report-html-cleanup.ts :: cleanNarrativeReportHtml (NO MRI failsafe)"], counted: true },
  { id: "RPT-07", title: "Ask the decompression questions fresh", layer: "tits_code", summary: "A report is not built until Recommend Decompression (and region/count) is answered for this run.", doc_rules: ["7"], code: ["src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf (missing_prompts)"], counted: true },
  { id: "RPT-08", title: "MRI briefing before the decompression card", layer: "goat_plus_workflow", summary: "Short bullets by level under Cervical and Lumbar.", doc_rules: ["8"], code: [], counted: false },
  { id: "RPT-09", title: "Save reports to Patient Files, not chat", layer: "goat_plus_workflow", summary: "Mike reviews them in NoteGoat and Outlook Drafts.", doc_rules: ["9"], code: [], counted: false },
  { id: "RPT-10", title: "Do not change submitted cases", layer: "goat_plus_workflow", summary: "If an email would add to a Submitted or finished case, flag it instead.", doc_rules: ["10"], code: [], counted: false },
  { id: "DX-01", title: "No Discharge report without ICD-10 codes", layer: "tits_code", summary: "The report tool refuses until codes are on the chart.", doc_rules: ["31"], code: ["src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf"], counted: true },
  { id: "DX-02", title: "Office diagnosis bundles", layer: "tits_code", summary: "Proposes the office bundles; show extras as names only for Mike to confirm.", doc_rules: ["32","34"], code: ["src/lib/mcp/diagnosis-rules.ts :: buildDiagnosisProposal","src/lib/mcp/tools/diagnosis-tools.ts :: DIAGNOSIS tools"], counted: true },
  { id: "DX-03", title: "ICD-10 order", layer: "tits_code", summary: "Vehicle, Headaches, Cervical, Thoracic, Lumbar, extremities; S codes before M.", doc_rules: ["33"], code: ["src/lib/mcp/diagnosis-order.ts :: sortDiagnosisCodes, insertDiagnosesInOrder"], counted: true },
  { id: "IMG-01", title: "No ALL CAPS findings", layer: "tits_code", summary: "MRI / X-Ray findings are saved in sentence case.", doc_rules: ["54"], code: ["src/lib/imaging-findings-text.ts :: normalizeImagingFindingsText","src/lib/mcp/tools/files-and-findings-tools.ts :: findings save"], counted: true },
  { id: "IMG-02", title: "Short region headers", layer: "tits_code", summary: "\"MRI OF THE LUMBAR SPINE\" becomes \"Lumbar:\". Numbering impression lines stays with the bot.", doc_rules: ["55"], code: ["src/lib/imaging-findings-text.ts :: normalizeImagingFindingsText"], counted: true },
  { id: "IMG-03", title: "Incoming MRI / X-Ray report steps", layer: "goat_plus_workflow", summary: "Save to Patient Files, findings, Completed / Received / Reviewed dates, then ask about a specialist.", doc_rules: ["56"], code: [], counted: false },
  { id: "IMG-04", title: "List the MRI patients logged", layer: "goat_plus_workflow", summary: "So Mike can say what to do with each.", doc_rules: ["57"], code: [], counted: false },
  { id: "IMG-05", title: "MRI worklist from Case Flow", layer: "goat_plus_workflow", summary: "Filter Case List > Case Flow to MRI/CT.", doc_rules: ["78"], code: [], counted: false },
  { id: "REF-01", title: "Referrals use the fast-path tools", layer: "goat_plus_workflow", summary: "Ask \"send as of today?\" and \"include imaging?\" when missing; show the email first.", doc_rules: ["53","58"], code: [], counted: false },
  { id: "REF-02", title: "Imaging inside the referral PDF", layer: "tits_code", summary: "Include Imaging adds only findings that exist.", doc_rules: ["59"], code: ["src/lib/specialist-include-imaging.ts :: include imaging","src/lib/referral-document.ts :: referral PDF","src/lib/mcp/tools/referral-write-tools.ts :: referral tools"], counted: true },
  { id: "REF-03", title: "Pain Management gets the MRI report too", layer: "goat_plus_workflow", summary: "Both PDFs; save the MRI report and findings first. PM never means Neurology.", doc_rules: ["60"], code: [], counted: false },
  { id: "REF-04", title: "Referral emails: signature only", layer: "office_process", summary: "\"Referral\" signature, no body text, shown before sending.", doc_rules: ["66"], code: [], counted: false },
  { id: "REF-05", title: "Specialist reports", layer: "goat_plus_workflow", summary: "Use the G.O.A.T. Suggestion; do not append follow-ups; no unsigned lien forms in Patient Files.", doc_rules: ["62"], code: [], counted: false },
  { id: "REF-06", title: "Clinical updates in specialist emails", layer: "goat_plus_workflow", summary: "Flag for General Notes and confirm first.", doc_rules: ["64"], code: [], counted: false },
  { id: "FILE-01", title: "Referral previews and print headers", layer: "goat_plus_workflow", summary: "No preview images; browser print with Headers and footers off.", doc_rules: ["61"], code: [], counted: false },
  { id: "FILE-02", title: "Attach from Patient Files", layer: "office_process", summary: "Never ask for Mike’s computer or Downloads.", doc_rules: ["68"], code: [], counted: false },
  { id: "FILE-03", title: "Signing PDFs", layer: "office_process", summary: "Stored signature, name and date; show Mike before sending.", doc_rules: ["76"], code: [], counted: false },
  { id: "COMM-01", title: "Full Outlook signature", layer: "office_process", summary: "Verbatim signature with Confidentiality Notice.", doc_rules: ["65"], code: [], counted: false },
  { id: "COMM-02", title: "R&B emails", layer: "office_process", summary: "Set subject and body; then case Submitted and R&B Sent date.", doc_rules: ["67"], code: [], counted: false },
  { id: "COMM-03", title: "Attorney replies", layer: "office_process", summary: "Short, factual, on the thread, shown before sending.", doc_rules: ["69"], code: [], counted: false },
  { id: "COMM-04", title: "Email watcher schedule", layer: "office_process", summary: "Weekdays 9:30, 11:30, 2:30, 4:30; numbered items; mark handled read.", doc_rules: ["70"], code: [], counted: false },
  { id: "COMM-05", title: "Unread folder is the to-do queue", layer: "office_process", summary: "Unhandled mail stays unread.", doc_rules: ["71"], code: [], counted: false },
  { id: "COMM-06", title: "Automatic filing from the inbox", layer: "office_process", summary: "File PDFs, dates and findings, report it, ask about Pain Management.", doc_rules: ["72"], code: [], counted: false },
  { id: "COMM-07", title: "\"Emails not sent\" reminder", layer: "office_process", summary: "When drafts are still waiting.", doc_rules: ["73"], code: [], counted: false },
  { id: "SUB-01", title: "Subpoenas", layer: "office_process", summary: "One Subpoenas folder and the Subpoena case statuses.", doc_rules: ["74"], code: [], counted: false },
  { id: "RR-01", title: "Reduction Requests", layer: "office_process", summary: "Fill Additional Details and set RR S/S.", doc_rules: ["75"], code: [], counted: false },
  { id: "PT-01", title: "Snapshot first", layer: "goat_plus_workflow", summary: "goat_patient_snapshot for one-patient questions.", doc_rules: ["77"], code: [], counted: false },
  { id: "PT-02", title: "New patient vs patient with a case", layer: "goat_plus_workflow", summary: "DOI belongs on the case; \"new patients\" is not \"intake\".", doc_rules: ["79"], code: [], counted: false },
  { id: "PT-03", title: "New patient with an Initial Exam date", layer: "tits_code", summary: "The first visit is written through the New Patient checks, not a loose appointment.", doc_rules: ["80"], code: ["src/lib/mcp/tools/write-tools.ts :: createPatientTool, confirmCreatePatientTool"], counted: true },
  { id: "PT-04", title: "Rescheduled appointments", layer: "goat_plus_workflow", summary: "Update the date and add a General Note with the original date.", doc_rules: ["63"], code: [], counted: false },
  { id: "GEN-01", title: "\"Reports to go out\" means Discharged", layer: "goat_plus_workflow", summary: "Count only Discharged cases.", doc_rules: ["81"], code: [], counted: false },
  { id: "GEN-02", title: "Check General Notes too", layer: "goat_plus_workflow", summary: "When asked what else a patient has besides chiro.", doc_rules: ["82"], code: [], counted: false },
  { id: "GEN-03", title: "Short answers", layer: "goat_plus_workflow", summary: "Headline first; breakdown only if asked.", doc_rules: ["83"], code: [], counted: false },
  { id: "GEN-04", title: "Only what was asked", layer: "goat_plus_workflow", summary: "Do not widen the task.", doc_rules: ["84"], code: [], counted: false },
  { id: "GEN-05", title: "Unclear match: ask", layer: "goat_plus_workflow", summary: "For scheduling emails.", doc_rules: ["85"], code: [], counted: false },
  { id: "GEN-06", title: "Ask Mike or @Goat when stuck", layer: "goat_plus_workflow", summary: "Instead of guessing or saying unavailable.", doc_rules: ["86"], code: [], counted: false },
  { id: "GEN-07", title: "End-of-day review PDF", layer: "goat_plus_workflow", summary: "Patient and office work only.", doc_rules: ["87"], code: [], counted: false },
  { id: "GEN-08", title: "Weekday Morning Debrief", layer: "tits_code", summary: "goat_morning_debrief is the weekday morning overview: Case Review for X-Ray, MRI / CT, and Specialist from the office Case Flow rules, Appointment Check, and New Patient Intake in its own section. Show the returned text.", doc_rules: ["new 12/29"], code: ["src/lib/mcp/tools/morning-debrief-tool.ts :: morningDebriefTool"], counted: true },
  { id: "TREAT-10", title: "Treatment Plan Dictation View", layer: "goat_plus_workflow", summary: "Pending. When the owner starts dictating a Treatment Plan, G.O.A.T.+ posts a Treatment Plan Dictation View showing (1) each block's start and end date and weekdays, and (2) a clean list of the office's live Treatments Performed and Exercises Performed from goat_report_session_plan, not a full per-region grid.", doc_rules: ["new 12/29"], code: [], counted: false },
];

/** Word-doc rules deliberately not carried over. */
export const TITS_DROPPED_DOC_RULES: ReadonlyArray<{ doc_rule: string; reason: string }> = [
  { doc_rule: "51", reason: "Earlier card bundling rule; Mike kept rule 52 (now CARD-05)." },
];

export function renderTitsRulesMarkdown(): string {
  const count = (layer: TitsRuleLayer) => TITS_RULES.filter((r) => r.layer === layer).length;
  const cell = (s: string) => s.replace(/\|/g, "/");
  const section = (layer: TitsRuleLayer, heading: string) => [
    `## ${heading} (${count(layer)})`,
    "",
    "| ID | Rule | What it does | Word doc # | Code |",
    "|---|---|---|---|---|",
    ...TITS_RULES.filter((r) => r.layer === layer).map(
      (r) => `| ${r.id} | ${cell(r.title)} | ${cell(r.summary)} | ${r.doc_rules.join(", ")} | ${r.code.map((c) => "`" + c + "`").join("<br>") || "-"} |`,
    ),
    "",
  ];
  return [
    "# T.I.T.S. Master Rules",
    "",
    "Generated from `src/lib/mcp/tits-rules-registry.ts`. Edit rules there. One permanent ID per rule: amend in place.",
    "",
    `${TITS_RULES.length} active rules. Look one up, with usage counts, with the \`goat_get_tits_rules\` tool.`,
    "",
    ...section("tits_code", "Enforced in NoteGoat code"),
    ...section("goat_plus_workflow", "G.O.A.T.+ workflow"),
    ...section("office_process", "Outlook and office process"),
    "## Not carried over",
    "",
    ...TITS_DROPPED_DOC_RULES.map((d) => `- Word doc rule ${d.doc_rule}: ${d.reason}`),
    "",
  ].join("\n");
}
