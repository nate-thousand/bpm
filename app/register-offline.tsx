"use client";

import { useEffect } from "react";
import { isInstalled } from "./install-app";

/** Away this long, and the app looks for a newer version when it returns. */
const AWAY_MS = 10 * 60 * 1000;
/** The first seconds belong to the person, not to a 21 MB download. */
const KEEP_MIC_AFTER_MS = 5000;

/** Nothing tapped, heard or opened, so a reload takes nothing away. */
const isIdle = () =>
  document.querySelector('[data-state="idle"]') !== null &&
  document.querySelector("dialog[open]") === null;

/**
 * Turns on offline use and keeps the app up to date. Production only, so it
 * never serves stale files in dev.
 */
export function RegisterOffline() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    const workers = navigator.serviceWorker;
    if (!workers) return;

    workers.register("/sw.js").catch((error) => {
      // The app works the same without it, just not offline.
      console.warn("Offline mode is off:", error);
    });
    const tell = (message: "check" | "keep-mic") =>
      void workers.ready.then(({ active }) => active?.postMessage(message));

    let timer = 0;
    if (isInstalled()) {
      // Ask the browser not to clear the saved files when space runs low.
      void navigator.storage?.persist?.().catch(() => undefined);
      const { connection } = navigator as Navigator & {
        connection?: { saveData?: boolean };
      };
      if (!connection?.saveData) {
        timer = window.setTimeout(() => tell("keep-mic"), KEEP_MIC_AFTER_MS);
      }
    }

    // An installed app can stay open for days, so it has to ask.
    let leftAt = 0;
    let updated = false;
    const reloadIfIdle = () => {
      if (updated && isIdle()) window.location.reload();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        leftAt = Date.now();
        return;
      }
      reloadIfIdle();
      if (leftAt && Date.now() - leftAt > AWAY_MS) tell("check");
    };
    const onMessage = (event: MessageEvent) => {
      if (event.data !== "updated") return;
      updated = true;
      // Busy: it waits for the next return, or the next start.
      reloadIfIdle();
    };
    document.addEventListener("visibilitychange", onVisibility);
    workers.addEventListener("message", onMessage);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      workers.removeEventListener("message", onMessage);
    };
  }, []);

  return null;
}
