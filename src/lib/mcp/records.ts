/**
 * G.O.A.T. Connector: local readers for stored office records. The app's own
 * loaders are browser modules (localStorage / "use client"), so these mirror
 * their normalizers for plain JSON from workspace_kv. Read-only.
 */
import type { PatientRecord } from "@/lib/mock-data";
import type { ScheduleAppointmentRecord } from "@/lib/schedule-appointments";
import type { PatientFollowUpOverrideMap, FollowUpCategoryOverrideFlags } from "@/lib/patient-follow-up-overrides";
import type { AppointmentRowLite, EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";

export const KEYS = {
  caseNotes: "casemate.case-note-entries.v1",
  legacyCaseNotes: "casemate.case-notes.v1",
  tasks: "casemate.tasks.v1",
  cleared: "casemate.cleared-tasks.v1",
  overrides: "casemate.patient-follow-up-overrides.v1",
  dashboard: "casemate.dashboard-workspace-settings.v1",
  billing: "casemate.patient-billing.v1",
  keyDates: "casemate.key-dates.v1",
  contacts: "casemate.contact-directory.v1",
  files: "casemate.files.v1",
  schedule: "casemate.schedule-settings.v1",
} as const;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---- General Notes ---------------------------------------------------------

export interface CaseNoteLite { id: string; patientId: string; text: string; date: string; author: string; updatedAt: string }

function caseNoteList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const wrapped = obj(value);
  if (!wrapped) return [];
  for (const key of ["entries", "notes", "items"]) {
    if (Array.isArray(wrapped[key])) return wrapped[key] as unknown[];
  }
  return [];
}

export function normalizeCaseNotes(value: unknown): CaseNoteLite[] {
  const out: CaseNoteLite[] = [];
  for (const raw of caseNoteList(value)) {
    const n = obj(raw);
    if (!n || n.deleted === true) continue;
    const id = str(n.id);
    const patientId = str(n.patientId);
    const text = str(n.text);
    if (!id || !patientId || !text.trim()) continue;
    out.push({ id, patientId, text, date: str(n.date), author: str(n.author), updatedAt: str(n.updatedAt) });
  }
  return out;
}

/** Dated entries including tombstones, so a deleted note's Earlier Notes copy stays hidden. */
export function caseNoteEntriesForCleanup(value: unknown): Array<{ patientId: string; date: string; text: string; author: string; priorCopies?: string[] }> {
  const out: Array<{ patientId: string; date: string; text: string; author: string; priorCopies?: string[] }> = [];
  for (const raw of caseNoteList(value)) {
    const n = obj(raw);
    if (!n) continue;
    const patientId = str(n.patientId);
    const text = str(n.text);
    if (!patientId || !text.trim()) continue;
    const priorCopies = Array.isArray(n.priorCopies)
      ? n.priorCopies.filter((line): line is string => typeof line === "string" && Boolean(line.trim()))
      : [];
    out.push({ patientId, date: str(n.date), text, author: str(n.author), ...(priorCopies.length ? { priorCopies } : {}) });
  }
  return out;
}

// ---- To-Do -----------------------------------------------------------------

export interface TaskLite { id: string; title: string; priority: string; done: boolean; dueDate: string; patientId: string; patientName: string; assignee: string }

export function normalizeTasks(value: unknown): TaskLite[] {
  const out: TaskLite[] = [];
  for (const raw of list(value)) {
    const t = obj(raw);
    if (!t || t.deleted === true) continue;
    const id = str(t.id);
    const title = str(t.title).trim();
    if (!id || !title) continue;
    out.push({
      id,
      title,
      priority: str(t.priority) || "Medium",
      done: t.done === true,
      dueDate: str(t.dueDate).slice(0, 10),
      patientId: str(t.patientId),
      patientName: str(t.patientName),
      assignee: str(t.assignee),
    });
  }
  return out;
}

/** "Clear task" ids that are currently cleared (task:<id>, fu:<patientId>|<category>). */
export function normalizeClearedIds(value: unknown): Set<string> {
  const ids = new Set<string>();
  for (const raw of list(value)) {
    const r = obj(raw);
    if (r && r.cleared === true && str(r.id)) ids.add(str(r.id));
  }
  return ids;
}

// ---- Case Flow overrides ---------------------------------------------------

function flags(v: unknown): FollowUpCategoryOverrideFlags {
  const f = obj(v) ?? {};
  return { patientRefused: Boolean(f.patientRefused), completedPriorCare: Boolean(f.completedPriorCare), notNeeded: Boolean(f.notNeeded) };
}

export function normalizeOverrides(value: unknown): PatientFollowUpOverrideMap {
  const map: PatientFollowUpOverrideMap = {};
  const root = obj(value);
  if (!root) return map;
  for (const [key, raw] of Object.entries(root)) {
    const r = obj(raw);
    const patientId = str(r?.patientId).trim();
    if (!r || !patientId) continue;
    map[key] = { patientId, xray: flags(r.xray), mriCt: flags(r.mriCt), specialist: flags(r.specialist), createdAt: str(r.createdAt), updatedAt: str(r.updatedAt) };
  }
  return map;
}

// ---- Billing ---------------------------------------------------------------

export interface BillingLite { billedAmount: number; paidAmount: number; paidDate: string; adjustmentsTotal: number }

export function money(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string") {
    const n = Number.parseFloat(value.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return 0;
}

export function normalizeBilling(value: unknown): Map<string, BillingLite> {
  const map = new Map<string, BillingLite>();
  const root = obj(value);
  if (!root) return map;
  for (const raw of Object.values(root)) {
    const r = obj(raw);
    const patientId = str(r?.patientId).trim();
    if (!r || !patientId) continue;
    map.set(patientId, {
      billedAmount: money(r.billedAmount),
      paidAmount: money(r.paidAmount),
      paidDate: str(r.paidDate),
      adjustmentsTotal: list(r.adjustments).reduce<number>((s, a) => s + money(obj(a)?.amount), 0),
    });
  }
  return map;
}

export function encounterChargeTotal(e: EncounterRowLite): number {
  return list(e.charges).reduce<number>((s, c) => {
    const row = obj(c) ?? {};
    return s + (Number(row.unitPrice) || 0) * (Number(row.units) || 0);
  }, 0);
}

/**
 * The patient page's billed / paid rule: billed = encounter charges when there
 * are any, else the billing record, else the old matrix figure. Paid = the
 * billing record, else the matrix figure. Owed never goes below zero.
 */
export function patientMoney(p: PatientRowLite, record: BillingLite | undefined, encounters: EncounterRowLite[]) {
  const m = p.matrix ?? {};
  const charges = encounters.reduce((s, e) => s + encounterChargeTotal(e), 0);
  const stored = record ? record.billedAmount : money(m.billed);
  const billed = charges > 0 ? charges : stored;
  const paid = record ? record.paidAmount : money(m.paidAmount);
  return {
    billed: round2(billed),
    paid: round2(paid),
    owed: round2(Math.max(0, billed - paid)),
    paidDate: record?.paidDate || m.paidDate || "",
    billedFrom: charges > 0 ? "encounter charges" : record ? "billing record" : "case figures",
    adjustments: round2(record?.adjustmentsTotal ?? 0),
  };
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const dollars = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ---- Contacts --------------------------------------------------------------

export interface ContactLite { id: string; name: string; category: string; subCategory: string; phone: string; email: string; fax: string; address: string }

export function normalizeContacts(value: unknown): ContactLite[] {
  const root = obj(value);
  const rows = Array.isArray(value) ? value : root ? (Array.isArray(root.contacts) ? root.contacts : Object.values(root)) : [];
  const out: ContactLite[] = [];
  for (const raw of rows) {
    const c = obj(raw);
    if (!c || c.deleted === true) continue;
    const name = str(c.name).trim();
    if (!name) continue;
    const emails = list(c.emails).map((e) => str(obj(e)?.email ?? obj(e)?.address)).filter(Boolean);
    out.push({
      id: str(c.id),
      name,
      category: str(c.category),
      subCategory: str(c.subCategory),
      phone: str(c.phone),
      email: str(c.email) || emails[0] || "",
      fax: str(c.fax),
      address: str(c.address),
    });
  }
  return out;
}

// ---- Files -----------------------------------------------------------------

export interface FolderLite { id: string; name: string; parentId: string; patientId: string }

export function normalizeFolders(value: unknown): FolderLite[] {
  const root = obj(value);
  const out: FolderLite[] = [];
  for (const raw of list(root?.folders)) {
    const f = obj(raw);
    if (!f || f.deleted === true || !str(f.id)) continue;
    out.push({ id: str(f.id), name: str(f.name), parentId: str(f.parentId), patientId: str(f.patientId) });
  }
  return out;
}

/** A patient's folder plus every folder inside it. */
export function patientFolderIds(folders: FolderLite[], patientId: string): Set<string> {
  const ids = new Set(folders.filter((f) => f.patientId === patientId).map((f) => f.id));
  // Files saved by G.O.A.T.+ before the patient's folder record existed sit in
  // "SYSTEM-PATIENT-<id>" (the id the upload button gives that folder). Count
  // it even when the folder record is missing, so those files still list.
  const canonical = "SYSTEM-PATIENT-" + patientId;
  const claimedByOther = folders.some((f) => f.id === canonical && f.patientId && f.patientId !== patientId);
  if (patientId && !claimedByOther) ids.add(canonical);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (!ids.has(f.id) && ids.has(f.parentId)) {
        ids.add(f.id);
        grew = true;
      }
    }
  }
  return ids;
}

// ---- Shapes the shared app rules expect -------------------------------------

export function toPatientRecord(p: PatientRowLite): PatientRecord {
  return {
    id: p.id,
    fullName: p.full_name,
    dob: p.dob,
    sex: (p.sex as PatientRecord["sex"]) || undefined,
    phone: p.phone,
    email: p.email ?? undefined,
    address: p.address ?? undefined,
    attorney: p.attorney,
    caseStatus: (p.case_status || "Active") as PatientRecord["caseStatus"],
    dateOfLoss: p.date_of_loss,
    lastUpdate: p.last_update ?? "",
    createdAt: p.created_at ?? undefined,
    priority: (p.priority || "Normal") as PatientRecord["priority"],
    matrix: (p.matrix ?? {}) as PatientRecord["matrix"],
    relatedCases: p.related_cases ?? [],
    xrayReferrals: p.xray_referrals ?? [],
    mriReferrals: p.mri_referrals ?? [],
    specialistReferrals: p.specialist_referrals ?? [],
    alerts: p.alerts ?? [],
    isCashPatient: p.is_cash_patient === true,
    locationId: p.location_id ?? undefined,
  };
}

export function toScheduleRecord(a: AppointmentRowLite): ScheduleAppointmentRecord {
  return {
    id: a.id,
    patientId: a.patient_id,
    patientName: a.patient_name,
    provider: a.provider,
    location: a.location,
    appointmentType: a.appointment_type,
    room: a.room,
    date: a.date,
    startTime: a.start_time,
    durationMin: a.duration_min,
    status: a.status as ScheduleAppointmentRecord["status"],
    caseLabel: "",
    note: "",
    overrideOfficeHours: false,
  };
}
