/**
 * ROM-02: optional ROM target auto-progression (Mike, 2026-12-26).
 *
 * When Mike gives an ending (Discharge) value for a movement, every exam after
 * the Initial Exam steps up by exactly 5 or 10 degrees, holds once the target
 * is reached (even early), and the target is reached no later than Discharge.
 * If that cannot be done with 5 / 10 degree steps, nothing is guessed: the
 * movement stays a normal manual card.
 *
 * Pure, zero I/O.
 */
export interface StrictRomProgression {
  ok: boolean;
  /** One value per exam, in date order (the last one is Discharge). Empty when ok is false. */
  values: number[];
  reason?: string;
}

export function strictRomProgression(startDegrees: number, targetDegrees: number, examCount: number): StrictRomProgression {
  const n = Math.max(0, Math.floor(examCount));
  if (n === 0) return { ok: false, values: [], reason: "There is no later exam to step through." };
  const gain = targetDegrees - startDegrees;
  if (gain <= 0) {
    // Already at or past the target: keep the recorded value, never go down.
    return { ok: true, values: Array<number>(n).fill(startDegrees) };
  }
  if (gain % 5 !== 0) {
    return { ok: false, values: [], reason: `${startDegrees}° to ${targetDegrees}° is not a whole number of 5° steps.` };
  }
  let units = gain / 5;
  if (units > n * 2) {
    return { ok: false, values: [], reason: `${targetDegrees}° can't be reached from ${startDegrees}° in ${n} exam(s) with 10° steps at most.` };
  }
  const values: number[] = [];
  let value = startDegrees;
  for (let i = 0; i < n; i++) {
    const remainingExams = n - i;
    const step = units === 0 ? 0 : units > remainingExams ? 2 : 1;
    value += step * 5;
    units -= step;
    values.push(value);
  }
  return { ok: true, values };
}

/** ROM-01: card choices above the previous value in 5° steps, ending at Normal (WNL). Never lower. */
export function improvingRomOptions(previousDegrees: number, normalDegrees: number): number[] {
  const out: number[] = [];
  for (let v = previousDegrees + 5; v < normalDegrees; v += 5) out.push(v);
  if (previousDegrees < normalDegrees) out.push(normalDegrees);
  return out;
}
