/**
 * Next/Prev encounter navigation on the encounter toolbar.
 * Both directions share this list, sort, and matching so they stay mirrors.
 */

export type NavigableAppointment = {
  date: string;
  startTime: string;
  status: string;
  appointmentType: string;
};

export type CurrentEncounterRef = {
  encounterDate: string;
  appointmentType: string;
};

export function usToIsoDate(us: string): string {
  const match = us.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[1]}-${match[2]}` : "";
}

export function listNavigableAppointments<T extends NavigableAppointment>(appointments: T[]): T[] {
  return appointments
    .filter((appointment) => appointment.status !== "Canceled" && appointment.status !== "No Show")
    .slice()
    .sort(
      (left, right) => left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime),
    );
}

/**
 * Find the next or previous non-cancelled appointment relative to the
 * open encounter. Prefers a date + type match, then date only; if the
 * current visit is not in the list, falls back to the next later (or
 * previous earlier) date.
 */
export function findAdjacentAppointment<T extends NavigableAppointment>(
  appointments: T[],
  current: CurrentEncounterRef,
  direction: "next" | "prev",
  toUsDate: (value: string) => string,
): T | null {
  const list = listNavigableAppointments(appointments);
  if (!list.length) {
    return null;
  }
  let index = list.findIndex(
    (appointment) =>
      toUsDate(appointment.date) === current.encounterDate &&
      appointment.appointmentType.toLowerCase() === current.appointmentType.toLowerCase(),
  );
  if (index === -1) {
    index = list.findIndex((appointment) => toUsDate(appointment.date) === current.encounterDate);
  }
  if (index >= 0) {
    return list[index + (direction === "next" ? 1 : -1)] ?? null;
  }
  const currentIso = usToIsoDate(current.encounterDate);
  if (direction === "next") {
    return list.find((appointment) => appointment.date > currentIso) ?? null;
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].date < currentIso) {
      return list[i];
    }
  }
  return null;
}
