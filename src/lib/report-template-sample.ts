/**
 * Made-up sample case for the Template Creator's Live Preview. The preview runs
 * the same document builder that Reports and G.O.A.T.+ use for real PDFs.
 */
import type { DocumentTemplateHeader } from "@/lib/document-templates";
import type { EncounterNoteRecord } from "@/lib/encounter-notes";
import { buildNarrativePrintableDocument } from "@/lib/narrative-document";
import { promptInputKind } from "@/lib/narrative-inputs";
import type { NarrativeReportBuildInput } from "@/lib/report-generator";
import type { NarrativeReportPrompt, NarrativeReportTemplate } from "@/lib/report-templates";

const exam = {
  initial: {
    subjective: "<p>Patient reports neck pain 7/10, low back pain 6/10 and headaches after a rear-end collision. Sitting and lifting make it worse.</p>",
    objective: "<p>Cervical ROM: Flexion 35° (N:50), Extension 40° (N:60). Hypertonicity at C3-C6. Cervical compression (+) on the right.</p>",
    assessment: "<p>Cervical and lumbar sprain/strain. Prognosis is good with continued care.</p>",
    plan: "<p>Chiropractic adjustments 3x/week for 4 weeks with therapeutic exercise, then re-examine.</p>",
  },
  reExam: {
    subjective: "<p>Neck pain 4/10, low back pain 3/10. Headaches now twice a week.</p>",
    objective: "<p>Cervical ROM: Flexion 42° (N:50), Extension 50° (N:60). Spasm is reduced.</p>",
    assessment: "<p>Patient is responding well to care.</p>",
    plan: "<p>Patient to return for treatment 2-3 time(s) per week. Continue home exercises.</p>",
  },
  followUp: {
    subjective: "<p>Symptoms are slowly improving. Neck pain 5/10.</p>",
    objective: "<p>Muscle guarding is reduced.</p>",
    assessment: "<p>Continued improvement.</p>",
    plan: "<p>Continue the current treatment plan.</p>",
  },
  discharge: {
    subjective: "<p>Neck pain 2/10, low back pain 1/10. Headaches have resolved.</p>",
    objective: "<p>Cervical ROM: Flexion 50° (N:50), Extension 60° (N:60).</p>",
    assessment: "<p>Maximum medical improvement reached.</p>",
    plan: "<p>Discharged to a home exercise program.</p>",
  },
};

function examKind(type: string): keyof typeof exam {
  if (/discharge|final/i.test(type)) return "discharge";
  if (/re[\s-]*(exam|eval)/i.test(type)) return "reExam";
  if (/new|initial/i.test(type)) return "initial";
  return "followUp";
}

/** Two visits of every appointment type the office has, so each exam section can show. */
export function sampleEncounters(typeNames: string[]): EncounterNoteRecord[] {
  const rank = { initial: 0, followUp: 1, reExam: 2, discharge: 3 };
  const types = (typeNames.length ? typeNames : ["Initial Exam", "Office Visit", "Re-Exam", "Discharge"])
    .slice()
    .sort((left, right) => rank[examKind(left)] - rank[examKind(right)]);
  const visits = [...types, ...types];
  return visits.map((type, index) => {
    const date = new Date(Date.UTC(2026, 0, 12 + index * 6)).toISOString().slice(0, 10);
    const [year, month, day] = date.split("-");
    return {
      id: `sample-${index}`,
      patientId: "sample-patient",
      patientName: "Jordan Sample",
      provider: "Dr. Alex Demo",
      appointmentType: type,
      encounterDate: `${month}/${day}/${year}`,
      // The second re-exam steps down, so Visit Frequency shows 2-3 then 1-2.
      soap:
        examKind(type) === "reExam" && index >= types.length
          ? { ...exam.reExam, plan: exam.reExam.plan.replace("2-3", "1-2") }
          : exam[examKind(type)],
      macroRuns: [],
      diagnoses: [],
      charges: [
        { id: `sample-charge-${index}`, code: "98941", name: "CMT 3-4 Regions", unitPrice: 75, units: 1 },
      ],
      signed: true,
      createdAt: `${date}T17:00:00.000Z`,
      updatedAt: `${date}T17:00:00.000Z`,
    } as unknown as EncounterNoteRecord;
  });
}

export function sampleReportInput(typeNames: string[], withMri: boolean): NarrativeReportBuildInput {
  const imaging = {
    scheduledDate: "",
    reportReceivedDate: "02/16/2026",
    reportReviewedDate: "02/17/2026",
  };
  const mri = withMri ? "Small disc protrusion at C5-C6 with mild foraminal narrowing." : "";
  return {
    office: {
      officeName: "Demo Chiropractic",
      address: "100 Example Ave, Burbank, CA 91502",
      phone: "555-010-0100",
      fax: "555-010-0101",
      email: "office@example.com",
      doctorName: "Dr. Alex Demo",
    },
    patient: {
      firstName: "Jordan",
      lastName: "Sample",
      fullName: "Jordan Sample",
      dob: "05/15/1988",
      sex: "Female",
      maritalStatus: "Married",
      dateOfLoss: "01/10/2026",
      additionalDatesOfInjury: "",
      initialExam: "01/12/2026",
      phone: "555-010-0199",
      email: "jordan@example.com",
      caseNumber: "DEMO-1042",
      attorney: "Sample Law Group",
      attorneyPhone: "555-010-0110",
      attorneyFax: "555-010-0111",
      attorneyEmail: "cases@example.com",
      attorneyAddress: "200 Example Blvd, Glendale, CA 91203",
      caseStatus: "Active",
      lienStatus: "Signed",
      priorCare: "None reported",
      patientNotes: "Rear-end collision at a traffic light.",
      xrayFindings: "Loss of cervical lordosis. Mild degenerative changes at C5-C6.",
      mriCtFindings: mri,
      specialistRecommendations: "Pain management consult recommended for continued radiculopathy.",
      mrMrsMsLastName: "Ms. Sample",
      mrMrsMsFullName: "Ms. Jordan Sample",
      heShe: "She",
      hisHer: "Her",
    },
    additional: {
      dischargeDate: "04/20/2026",
      rbSentDate: "04/27/2026",
      redReqSignedDate: "",
      paidDate: "",
      billedAmount: "8450",
      paidAmount: "0",
      reviewStatus: "In Treatment",
    },
    encounters: sampleEncounters(typeNames),
    diagnoses: [
      { code: "M54.2", description: "Cervicalgia" },
      { code: "S13.4XXA", description: "Sprain of ligaments of cervical spine" },
    ],
    xrayReferrals: [
      { ...imaging, modalityLabel: "X-Ray", sentDate: "01/12/2026", doneDate: "01/13/2026", center: "Sample Imaging", regions: ["Cervical"], findings: "Loss of cervical lordosis." },
    ],
    mriReferrals: withMri
      ? [{ ...imaging, modalityLabel: "MRI", sentDate: "02/05/2026", doneDate: "02/12/2026", center: "Sample MRI Center", regions: ["Cervical"], findings: mri }]
      : [],
    specialistReferrals: [
      {
        specialist: "Dr. Sam Example (Pain Management)",
        sentDate: "02/20/2026",
        scheduledDate: "",
        completedDate: "03/05/2026",
        reportReceivedDate: "03/09/2026",
        reportReviewedDate: "03/10/2026",
        recommendations: "Continue conservative care.",
      },
    ],
    followUpOverrides: { mriNotNeeded: !withMri },
  } as unknown as NarrativeReportBuildInput;
}

/** First choice for each question ("Yes" for Yes/No), so every sentence can show. */
export function sampleAnswers(prompts: NarrativeReportPrompt[]): Record<string, string> {
  return Object.fromEntries(
    prompts.map((prompt) => {
      const yes = promptInputKind(prompt) === "yesno" ? prompt.options.find((entry) => /^yes$/i.test(entry)) : undefined;
      return [prompt.token, yes ?? prompt.options[0] ?? `[${prompt.label}]`];
    }),
  );
}

export function buildSamplePreview(input: {
  template: NarrativeReportTemplate;
  documentHeader: DocumentTemplateHeader;
  logoDataUrl: string;
  typeNames: string[];
  withMri: boolean;
}) {
  return buildNarrativePrintableDocument({
    template: input.template,
    documentHeader: input.documentHeader,
    logoDataUrl: input.logoDataUrl,
    reportInput: sampleReportInput(input.typeNames, input.withMri),
    promptValues: sampleAnswers(input.template.prompts),
  });
}
