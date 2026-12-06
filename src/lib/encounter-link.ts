/**
 * Pure helpers linking an encounter note to its schedule appointment.
 * (No React / storage, so they are unit-testable.)
 */

export type LinkNote = {
  id: string;
  patientId: string;
  encounterDate: string; // mm/dd/yyyy
  appointmentType: string;
  appointmentId?: string;
};

export type LinkAppointment = {
  id: string;
  patientId: string;
  date: string; // yyyy-mm-dd
  appointmentType: string;
  status?: string;
};

export function usDateFromIso(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

const lc = (s: string) => s.trim().toLowerCase();
const isDead = (a: LinkAppointment) => a.status === "Canceled" || a.status === "No Show";

/** The appointment a note belongs to: the saved appointmentId if present,
 *  else the same-day appointment of the same type, else the only live
 *  same-day appointment. Null when it can't be told apart. */
export function findLinkedAppointment(
  note: LinkNote,
  appointments: LinkAppointment[],
): LinkAppointment | null {
  if (note.appointmentId) {
    const byId = appointments.find((a) => a.id === note.appointmentId);
    if (byId) return byId;
  }
  const sameDay = appointments.filter(
    (a) => a.patientId === note.patientId && usDateFromIso(a.date) === note.encounterDate,
  );
  const byType = sameDay.find((a) => lc(a.appointmentType) === lc(note.appointmentType));
  if (byType) return byType;
  const live = sameDay.filter((a) => !isDead(a));
  return live.length === 1 ? live[0] : null;
}

/** The type to SHOW for a note: its linked appointment's type, falling back
 *  to the type stored on the note. */
export function encounterDisplayType(note: LinkNote, appointments: LinkAppointment[]): string {
  return findLinkedAppointment(note, appointments)?.appointmentType || note.appointmentType;
}

/** When an appointment's type changes from `beforeType`, which note follows
 *  it? By saved appointmentId first, else same patient + date + the OLD type.
 *  Never guesses between several candidates. */
export function findNoteForTypeChange<T extends LinkNote>(
  notes: T[],
  appointment: { id: string; patientId: string; date: string },
  beforeType: string,
): T | null {
  const byId = notes.filter((n) => n.appointmentId === appointment.id);
  if (byId.length === 1) return byId[0];
  const dateUs = usDateFromIso(appointment.date);
  const byType = notes.filter(
    (n) =>
      n.patientId === appointment.patientId &&
      n.encounterDate === dateUs &&
      lc(n.appointmentType) === lc(beforeType),
  );
  return byType.length === 1 ? byType[0] : null;
}

/** Stored status is "Check Out"; the UI label "Checked Out" is also accepted. */
export function isCheckedOutStatus(status: string | undefined): boolean {
  const s = (status ?? "").trim().toLowerCase();
  return s === "check out" || s === "checked out";
}

/** After a note is deleted, only Check Out returns to Check In.
 *  Canceled, No Show, Scheduled, and Check In are left alone. */
export function statusAfterEncounterRemoved(
  currentStatus: string | undefined,
): "Check In" | null {
  return isCheckedOutStatus(currentStatus) ? "Check In" : null;
}

/** Creating, opening, or reopening a note that is not closed: Check Out
 *  goes back to Check In until Close + Check Out is pressed again. */
export function statusAfterOpenOrReopenedEncounter(
  currentStatus: string | undefined,
): "Check In" | null {
  return isCheckedOutStatus(currentStatus) ? "Check In" : null;
}

/** Appointment to set back to Check In after deleting `deletedNote`,
 *  or null if another remaining note still belongs to it, or the
 *  status should not change. */
export function appointmentToCheckInAfterDelete(
  deletedNote: LinkNote,
  remainingNotes: LinkNote[],
  appointments: LinkAppointment[],
): LinkAppointment | null {
  const appt = findLinkedAppointment(deletedNote, appointments);
  if (!appt || !statusAfterEncounterRemoved(appt.status)) return null;
  const stillLinked = remainingNotes.some(
    (n) => findLinkedAppointment(n, appointments)?.id === appt.id,
  );
  if (stillLinked) return null;
  return appt;
}

/** Appointment to set back to Check In when a note is created, opened,
 *  or reopened (not closed). */
export function appointmentToCheckInForOpenNote(
  note: LinkNote,
  appointments: LinkAppointment[],
): LinkAppointment | null {
  const appt = findLinkedAppointment(note, appointments);
  if (!appt || !statusAfterOpenOrReopenedEncounter(appt.status)) return null;
  return appt;
}
