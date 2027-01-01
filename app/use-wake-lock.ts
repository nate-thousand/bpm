import { useEffect } from "react";

/** Keeps the screen on while the app is in front, where the browser can. */
export function useWakeLock() {
  useEffect(() => {
    let cancelled = false;
    let held: WakeLockSentinel | null = null;

    const release = () => {
      void held?.release().catch(() => undefined);
      held = null;
    };
    const request = async () => {
      if (cancelled || held || document.visibilityState !== "visible") return;
      try {
        const sentinel = await navigator.wakeLock?.request("screen");
        if (!sentinel) return;
        if (cancelled || document.visibilityState !== "visible") {
          await sentinel.release();
          return;
        }
        held = sentinel;
        sentinel.addEventListener("release", () => {
          if (held === sentinel) held = null;
        });
      } catch {
        // Refused, for example on low battery. The app works without it.
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void request();
      else release();
    };

    void request();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, []);
}
