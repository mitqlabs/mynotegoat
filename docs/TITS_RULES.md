# T.I.T.S. Master Rules

Generated from `src/lib/mcp/tits-rules-registry.ts`. Edit rules there. One permanent ID per rule: amend in place.

88 active rules. Look one up, with usage counts, with the `goat_get_tits_rules` tool.

## Enforced in NoteGoat code (46)

| ID | Rule | What it does | Word doc # | Code |
|---|---|---|---|---|
| CARD-01 | Live macro choices only | Every card option is read from the live NoteGoat macro; a value that is not a choice is refused. | 37, 44, S0-1 | `src/lib/mcp/macro-choices.ts :: buildMacroChoicesForExam, applyMacroPromptUpdates`<br>`src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan` |
| CARD-02 | Same prompt wording, previous value shown | Prompts read "Region Movement — Prev: X/Y°" or "Region Field — was: X". | 38 | `src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan` |
| CARD-03 | Skip means No Change | No "No Change" option is ever added. Skip, or Next with nothing picked, keeps everything. | 39 | `src/lib/mcp/tits-card-plan.ts :: live` |
| CARD-04 | Single-pick fields hide the current value | Only the other live choices are offered. | 40 | `src/lib/mcp/tits-card-plan.ts :: remaining` |
| CARD-05 | Card bundling | Subjective card(s) first, then Objective region by region (ROM, Orthopedic, Musculature), whole groups together, 8 questions max per card. | 50, 52, S0-6 | `src/lib/mcp/tits-card-plan.ts :: packCards` |
| SUBJ-01 | Pain and Frequency steps | 3 steps down from the previous pain score, Constant first then Intermittent. | 41, 42 | `src/lib/mcp/tits-card-plan.ts :: painQuestion` |
| SUBJ-02 | Intermittent stays Intermittent | Once a complaint is Intermittent, Constant is not offered again. | 43 | `src/lib/mcp/tits-card-plan.ts :: painQuestion` |
| SUBJ-03 | Resolved complaint reads only Resolved | Pain first; a Resolved complaint drops every other line and is not asked about on later cards. | 30, S0-3 | `src/lib/subjective-resolved.ts :: collapseResolvedSubjective`<br>`src/lib/mcp/macro-choices.ts :: applyMacroPromptUpdates`<br>`src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamObjectiveCleanup`<br>`src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan` |
| SUBJ-04 | Each complaint asked separately | Duration, Location, Provocative and Palliative are separate questions per complaint. | 45 | `src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan` |
| SUBJ-05 | Provocative / Palliative: tap to remove | Only the active items are listed; tapping removes them. | 46 | `src/lib/mcp/tits-card-plan.ts :: choiceQuestion` |
| ROM-01 | ROM: one movement per question, never lower | 5° steps from the previous value up to Normal (WNL). No combined presets. | 47 | `src/lib/tits-rom-progression.ts :: improvingRomOptions`<br>`src/lib/mcp/tits-card-plan.ts :: buildReExamCardPlan` |
| ROM-02 | Optional ROM target auto-progression | With ending targets, each exam steps by exactly 5° or 10°, holds at target and gets no ROM card. Without targets, or if 5/10 cannot reach it, normal cards. | new 12/26 | `src/lib/tits-rom-progression.ts :: strictRomProgression`<br>`src/lib/mcp/tools/report-fast-path-tools.ts :: reportSessionPlanTool (rom_targets)` |
| ORTHO-01 | Orthopedic tests; stop asking Did Not Perform | Every Initial Exam test stays on the card, including Negative ones, until it was set to Did Not Perform. | 48, S0-2 | `src/lib/mcp/tits-card-plan.ts :: didNotPerformTests` |
| MUSC-01 | Musculature: tap to remove | Only currently active findings are listed; tapping removes them. | 46 | `src/lib/mcp/tits-card-plan.ts :: choiceQuestion`<br>`src/lib/encounter-copy-forward.ts :: applyObjectiveMusculatureUpdates` |
| EXAM-01 | MRI Necessary on the MRI Sent date | Any visit dated on an MRI Sent date, exam or office visit, gets the MRI Necessary Assessment. | 16 | `src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules`<br>`src/lib/mcp/tits-mri-sent.ts :: applyMriSentAssessment` |
| EXAM-02 | Re-Exam with no MRI sent: Continue Conservative Care, or Progress after an MRI | Replaces a carried Initial Exam, Progress or old imaging Assessment. Continue Conservative Care only while no MRI has been ordered or completed; once an MRI was ordered or completed before this Re-Exam, Progress slow but steady. MRI Necessary on the MRI Sent date still wins. X-Ray alone does not count. | 16 | `src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules` |
| EXAM-03 | Discharge Assessment is Progress | Progress, slow but steady. | 18 | `src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules` |
| EXAM-04 | Discharge Plan is Completed Treatment | Replaces any copied Re-Exam Plan. | 19 | `src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules` |
| EXAM-05 | No stale Initial Exam Assessment or New Patient Plan | Assessment and Plan are matched to each exam visit. | 17 | `src/lib/mcp/tools/report-fast-path-tools.ts :: applyReexamAssessmentAndPlanRules` |
| EXAM-06 | Re-Exam Plan frequency is always asked | 1-2 or 2-3 visits per week, from the live Plan macro. | 49 | `src/lib/mcp/tits-card-plan.ts :: planFrequencyQuestion` |
| NOTE-01 | Inspection line cleanup | All Unremarkable lines are removed (whole Head block if nothing else); only Present items stay; no blank gap left. | 26, 27 | `src/lib/report-inspection-cleanup.ts :: cleanInspectionLines` |
| NOTE-02 | Keep NoteGoat note layout | Spacing, bold and chips stay as NoteGoat writes them. Only pasted old-EHR notes need the bot to translate into macros. | 24, 25 | `src/lib/objective-exam-spacing.ts :: normalizeObjectiveExamHeadingSpacing`<br>`src/lib/report-inspection-cleanup.ts :: cleanInspectionLines` |
| NOTE-03 | Office visits: musculature only in Objective | Neuro, ROM, orthopedic and inspection lines are not carried onto office visits. | 15 | `src/lib/treatment-plan-fill.ts :: copySourceSoaSections` |
| NOTE-04 | Office visits: Progress Assessment | Exam-only Assessments (X-Ray necessary or declined, imaging text) become Progress slow but steady. | 14 | `src/lib/progress-assessment.ts :: shouldUseProgressAssessment`<br>`src/lib/treatment-plan-fill.ts :: copySourceSoaSections` |
| TREAT-02 | Ask before checking visits in | The preview asks, and warns when nothing is marked Canceled. | 13 | `src/lib/mcp/tits-check-in.ts :: checkInQuestion` |
| TREAT-03 | Close and check out the finished block | A block (the office visits between two exams) is not done while notes are open. | 22 | `src/lib/mcp/tools/finish-block-tools.ts :: confirmFinishTreatmentBlockTool` |
| TREAT-06 | Adjustment hold / delay | Leaves adjustment wording and 98940-98943 charges off visits before a date or the X-Ray review, or off the first N visits. Other therapies stay. | new 12/26 | `src/lib/tits-adjustment-hold.ts :: resolveAdjustmentHold, withoutAdjustmentPicks, stripAdjustmentCharges`<br>`src/lib/treatment-plan-fill.ts :: buildPlanSnippetsFromCoverage`<br>`src/lib/mcp/tools/finish-block-tools.ts :: planFinishBlock`<br>`src/lib/mcp/tools/advance-report-phase-tools.ts :: treatment_block` |
| TREAT-07 | Auto w/CMT pairing | On a region/day with an adjustment, TPT becomes TPT w/CMT and Manual Traction becomes Manual Traction w/CMT. Without an adjustment, or on a TREAT-06 held visit, they stay plain. | new 12/27 | `src/lib/tits-auto-treatments.ts :: pairTreatmentsWithCmt, applyAutoTreatmentRules`<br>`src/lib/mcp/tools/treatment-plan-tools.ts :: buildValidatedPlanDays`<br>`src/lib/treatment-plan-fill.ts :: buildPlanSnippetsFromCoverage` |
| TREAT-08 | Auto ADJ count | A generic ADJ / Adjustment becomes ADJ (1-2) when 1-2 of Cervical, Thoracic, Lumbar and Hip are adjusted that day, ADJ (3-4) when 3-4 are. Only those four count; every other region gets ADJ (Extremity). | new 12/27 | `src/lib/tits-auto-treatments.ts :: resolveAutoAdjustments, isGenericAdjustment, adjCountRegion`<br>`src/lib/mcp/tools/treatment-plan-tools.ts :: buildValidatedPlanDays` |
| TREAT-09 | Restricted modalities on the same region | Refuses a Treatment Plan or block fill that puts two or more modalities from the same group on the same body region on the same visit/day. Group A: Shockwave, EMS, and Ultrasound. Group B: LLLT (Low Level Laser Therapy) and Infrared. Combinations across the two groups are allowed. Different regions on the same day and different days are fine. Left and Right count as different regions; bilateral or unsided regions include both sides. IST (Inter-Segmental Traction) is outside both groups and is allowed with Shockwave. | new 12/27 | `src/lib/tits-shockwave-ems.ts :: findShockwaveEmsConflict, shockwaveEmsPlanRefusal, shockwaveEmsBlockRefusal`<br>`src/lib/mcp/tools/treatment-plan-tools.ts :: planShockwaveEmsRefusal`<br>`src/lib/mcp/tools/finish-block-tools.ts :: planFinishBlock, confirmFinishTreatmentBlockTool`<br>`src/lib/mcp/tools/advance-report-phase-tools.ts :: advanceReportPhaseTool, confirmAdvanceReportPhaseTool` |
| BILL-01 | Exam charges from the price schedule | Re-Exam and Discharge evaluation charges use the office billing treatment and the price in effect on the visit date. | 20 | `src/lib/mcp/tools/report-fast-path-tools.ts :: previewExamCharge` |
| BILL-02 | MRI review macro and charge on the review date only | Regions come from the MRI entry, never Chief Complaints. | 21 | `src/lib/mcp/tools/report-fast-path-tools.ts :: confirm MRI reviewed` |
| RPT-02 | Same report as the website | G.O.A.T.+ builds the PDF with the same template builder as the on-site Report Generator. | 2 | `src/lib/narrative-document.ts :: buildNarrativePrintableDocument`<br>`src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf` |
| RPT-03 | Discharge report attaches Initial Exam, Discharge visit and Billing | Always added for Discharge reports. | 3 | `src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf` |
| RPT-04 | Research Articles stay untouched | No cleanup step removes them, with or without X-Ray or MRI. A test guards this. | 4 | `src/lib/report-html-cleanup.ts :: cleanNarrativeReportHtml` |
| RPT-05 | Post-discharge specialist visits | On Discharge reports a visit dated after Discharge shows only "Referred to X". Website and G.O.A.T.+. | 5, S0-4 | `src/lib/tits-post-discharge-guard.ts :: isPostDischargeVisit`<br>`src/lib/report-generator.ts :: guardPostDischargeSpecialists` |
| RPT-06 | No-MRI Discussion safety net | Drops the "referred for further imaging ... MRI positive" sentences on No MRI cases. | 6 | `src/lib/report-html-cleanup.ts :: cleanNarrativeReportHtml (NO MRI failsafe)` |
| RPT-07 | Ask the decompression questions fresh | A report is not built until Recommend Decompression (and region/count) is answered for this run. | 7 | `src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf (missing_prompts)` |
| DX-01 | No Discharge report without ICD-10 codes | The report tool refuses until codes are on the chart. | 31 | `src/lib/mcp/tools/report-pdf-tools.ts :: goat_generate_report_pdf` |
| DX-02 | Office diagnosis bundles | Proposes the office bundles; show extras as names only for Mike to confirm. | 32, 34 | `src/lib/mcp/diagnosis-rules.ts :: buildDiagnosisProposal`<br>`src/lib/mcp/tools/diagnosis-tools.ts :: DIAGNOSIS tools` |
| DX-03 | ICD-10 order | Vehicle, Headaches, Cervical, Thoracic, Lumbar, extremities; S codes before M. | 33 | `src/lib/mcp/diagnosis-order.ts :: sortDiagnosisCodes, insertDiagnosesInOrder` |
| IMG-01 | No ALL CAPS findings | MRI / X-Ray findings are saved in sentence case. | 54 | `src/lib/imaging-findings-text.ts :: normalizeImagingFindingsText`<br>`src/lib/mcp/tools/files-and-findings-tools.ts :: findings save` |
| IMG-02 | Short region headers | "MRI OF THE LUMBAR SPINE" becomes "Lumbar:". Numbering impression lines stays with the bot. | 55 | `src/lib/imaging-findings-text.ts :: normalizeImagingFindingsText` |
| REF-02 | Imaging inside the referral PDF | Include Imaging adds only findings that exist. | 59 | `src/lib/specialist-include-imaging.ts :: include imaging`<br>`src/lib/referral-document.ts :: referral PDF`<br>`src/lib/mcp/tools/referral-write-tools.ts :: referral tools` |
| PT-03 | New patient with an Initial Exam date | The first visit is written through the New Patient checks, not a loose appointment. | 80 | `src/lib/mcp/tools/write-tools.ts :: createPatientTool, confirmCreatePatientTool` |
| GEN-08 | Weekday Morning Debrief | goat_morning_debrief is the weekday morning overview: Case Review for X-Ray, MRI / CT, and Specialist from the office Case Flow rules, Appointment Check, and New Patient Intake in its own section. Show the returned text. | new 12/29 | `src/lib/mcp/tools/morning-debrief-tool.ts :: morningDebriefTool` |

## G.O.A.T.+ workflow (30)

| ID | Rule | What it does | Word doc # | Code |
|---|---|---|---|---|
| CARD-06 | Stepped pop-up cards, next card right away | Use pop-up cards, never plain text; show the next card as soon as one finishes. | 35, 36 | - |
| CARD-07 | Re-exams cover Subjective, Objective and Assessment | Include everything that is a macro card; not on regular office visits. | 29 | - |
| CARD-08 | Hold answers, save once at the end | No writes between cards; one wrap-up after the exam (diagnoses, PDF, Outlook draft). | 50 | - |
| EXAM-07 | Initial Exam order | Objective first (MVC HX, Vitals, Hx, Limitations, Complaints), then complaint exams. Mike usually does this himself. | 28 | - |
| TREAT-01 | Treatment plan per block (optional) | Mike usually fills the Treatment Plan himself; ask only when one is missing. | 12 | - |
| TREAT-04 | Redo old-EHR reports from the new plan | Daily Plan text and charges follow the new Treatment Plan, not the old bill. | 23 | - |
| TREAT-05 | Who does what | Mike does the Initial Exam and answers exam questions; the bot does the rest. | 11 | - |
| RPT-01 | Accuracy before speed | Verify SOAP, codes, billing and PDF text before finishing. | 1 | - |
| RPT-08 | MRI briefing before the decompression card | Short bullets by level under Cervical and Lumbar. | 8 | - |
| RPT-09 | Save reports to Patient Files, not chat | Mike reviews them in NoteGoat and Outlook Drafts. | 9 | - |
| RPT-10 | Do not change submitted cases | If an email would add to a Submitted or finished case, flag it instead. | 10 | - |
| IMG-03 | Incoming MRI / X-Ray report steps | Save to Patient Files, findings, Completed / Received / Reviewed dates, then ask about a specialist. | 56 | - |
| IMG-04 | List the MRI patients logged | So Mike can say what to do with each. | 57 | - |
| IMG-05 | MRI worklist from Case Flow | Filter Case List > Case Flow to MRI/CT. | 78 | - |
| REF-01 | Referrals use the fast-path tools | Ask "send as of today?" and "include imaging?" when missing; show the email first. | 53, 58 | - |
| REF-03 | Pain Management gets the MRI report too | Both PDFs; save the MRI report and findings first. PM never means Neurology. | 60 | - |
| REF-05 | Specialist reports | Use the G.O.A.T. Suggestion; do not append follow-ups; no unsigned lien forms in Patient Files. | 62 | - |
| REF-06 | Clinical updates in specialist emails | Flag for General Notes and confirm first. | 64 | - |
| FILE-01 | Referral previews and print headers | No preview images; browser print with Headers and footers off. | 61 | - |
| PT-01 | Snapshot first | goat_patient_snapshot for one-patient questions. | 77 | - |
| PT-02 | New patient vs patient with a case | DOI belongs on the case; "new patients" is not "intake". | 79 | - |
| PT-04 | Rescheduled appointments | Update the date and add a General Note with the original date. | 63 | - |
| GEN-01 | "Reports to go out" means Discharged | Count only Discharged cases. | 81 | - |
| GEN-02 | Check General Notes too | When asked what else a patient has besides chiro. | 82 | - |
| GEN-03 | Short answers | Headline first; breakdown only if asked. | 83 | - |
| GEN-04 | Only what was asked | Do not widen the task. | 84 | - |
| GEN-05 | Unclear match: ask | For scheduling emails. | 85 | - |
| GEN-06 | Ask Mike or @Goat when stuck | Instead of guessing or saying unavailable. | 86 | - |
| GEN-07 | End-of-day review PDF | Patient and office work only. | 87 | - |
| TREAT-10 | Treatment Plan Dictation View | Pending. When the owner starts dictating a Treatment Plan, G.O.A.T.+ posts a Treatment Plan Dictation View showing (1) each block's start and end date and weekdays, and (2) a clean list of the office's live Treatments Performed and Exercises Performed from goat_report_session_plan, not a full per-region grid. | new 12/29 | - |

## Outlook and office process (12)

| ID | Rule | What it does | Word doc # | Code |
|---|---|---|---|---|
| REF-04 | Referral emails: signature only | "Referral" signature, no body text, shown before sending. | 66 | - |
| FILE-02 | Attach from Patient Files | Never ask for Mike’s computer or Downloads. | 68 | - |
| FILE-03 | Signing PDFs | Stored signature, name and date; show Mike before sending. | 76 | - |
| COMM-01 | Full Outlook signature | Verbatim signature with Confidentiality Notice. | 65 | - |
| COMM-02 | R&B emails | Set subject and body; then case Submitted and R&B Sent date. | 67 | - |
| COMM-03 | Attorney replies | Short, factual, on the thread, shown before sending. | 69 | - |
| COMM-04 | Email watcher schedule | Weekdays 9:30, 11:30, 2:30, 4:30; numbered items; mark handled read. | 70 | - |
| COMM-05 | Unread folder is the to-do queue | Unhandled mail stays unread. | 71 | - |
| COMM-06 | Automatic filing from the inbox | File PDFs, dates and findings, report it, ask about Pain Management. | 72 | - |
| COMM-07 | "Emails not sent" reminder | When drafts are still waiting. | 73 | - |
| SUB-01 | Subpoenas | One Subpoenas folder and the Subpoena case statuses. | 74 | - |
| RR-01 | Reduction Requests | Fill Additional Details and set RR S/S. | 75 | - |

## Not carried over

- Word doc rule 51: Earlier card bundling rule; Mike kept rule 52 (now CARD-05).
