// Whether and how Tap Sabbath can be installed here. Pure, so it can be tested.

export type InstallWay =
  /** Installed already, not possible here, or not wanted. */
  | "none"
  /** The browser has its own install window. */
  | "prompt"
  /** iPhone and iPad: only by hand, so the steps are shown. */
  | "steps";

type Device = { userAgent: string; maxTouchPoints: number };

/** An iPad says it is a Mac, but no Mac has a touch screen. */
export function isApplePhone({ userAgent, maxTouchPoints }: Device) {
  return (
    /iPhone|iPad|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  );
}

/** Safari itself, not another browser or an app showing a web page. */
export function isSafari({ userAgent }: Device) {
  return (
    /Version\/[\d.]+.*Safari\//.test(userAgent) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\/|Instagram|FBA[NV]/.test(userAgent)
  );
}

export function installWay(now: {
  installed: boolean;
  dismissed: boolean;
  canPrompt: boolean;
  applePhone: boolean;
}): InstallWay {
  if (now.installed || now.dismissed) return "none";
  if (now.canPrompt) return "prompt";
  return now.applePhone ? "steps" : "none";
}
