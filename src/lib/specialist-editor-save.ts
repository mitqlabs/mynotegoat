/**
 * Edit Specialist Referral → Save Specialist.
 *
 * Adding a new specialist still asks for a Sent Date. Editing one that is
 * already on the case does not: imported and attorney-sent PM referrals can
 * have a blank Sent Date, and requiring one made Save Specialist quietly do
 * nothing (the message was on the page behind the popup), so deleted or
 * edited Recommendations came back on reload.
 */
export function specialistEditorSaveError(entry: { specialist: string; sentDate: string }): string | null {
  if (!entry.specialist.trim()) return "Specialist is required.";
  return null;
}
