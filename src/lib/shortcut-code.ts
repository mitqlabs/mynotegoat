/**
 * Which Device code the shortcut screen may show.
 * A code is shown only after it has been saved. A posted code that does not
 * match the Device row is never shown.
 */
import { isDeviceToken } from "@/lib/shortcut-ticket";

export interface DeviceCodePlan {
  /** Already saved. Safe to show. */
  show: string | null;
  /** The posted code matches this Device. Save it, then show the re-read value. */
  savePosted: boolean;
  /** No saved code. Do not invent one. */
  needsCode: boolean;
}

export function planDeviceCode(input: { saved: string | null; posted: string; hashMatches: boolean }): DeviceCodePlan {
  if (input.saved && isDeviceToken(input.saved)) {
    return { show: input.saved, savePosted: false, needsCode: false };
  }
  if (isDeviceToken(input.posted) && input.hashMatches) {
    return { show: null, savePosted: true, needsCode: false };
  }
  return { show: null, savePosted: false, needsCode: true };
}
