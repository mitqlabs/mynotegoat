import { noteTitsRule } from "@/lib/tits-rule-hits";

/** TREAT-02: visits not marked checked in are asked about, never checked in silently. */
export function checkInQuestion(count: number, somethingCanceled: boolean): string {
  noteTitsRule("TREAT-02");
  return (
    `${count} visit${count === 1 ? " is" : "s are"} not marked checked in. Would you like me to check ${count === 1 ? "it" : "them"} in?` +
    (somethingCanceled ? "" : " Nothing here is marked Canceled, so please make sure that's right first.")
  );
}
