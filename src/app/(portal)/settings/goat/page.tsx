"use client";

import { useEffect } from "react";

/** The old standalone G.O.A.T. settings page now lives in Settings → G.O.A.T. Keep old links working. */
export default function GoatSettingsRedirect() {
  useEffect(() => {
    window.location.replace(`/settings?tab=goat${window.location.hash || ""}`);
  }, []);
  return null;
}
