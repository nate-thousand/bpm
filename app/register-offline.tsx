"use client";

import { useEffect } from "react";

/** Turns on offline use. Production only, so it never serves stale files in dev. */
export function RegisterOffline() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      // The app works the same without it, just not offline.
      console.warn("Offline mode is off:", error);
    });
  }, []);

  return null;
}
