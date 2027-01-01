"use client";

import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useRef,
  useSyncExternalStore,
} from "react";
import { AddIcon, CheckIcon, CompassIcon, ShareIcon } from "./icons";
import { type InstallWay, installWay, isApplePhone, isSafari } from "./install-state";

const DISMISSED_KEY = "install.dismissed";
/** Sent on window when the answer may have changed. color.js sends it too. */
const CHANGED = "installchange";

/** Chrome and Edge only, so TypeScript does not know it. */
type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};
type InstallWindow = Window & {
  /** Kept by public/color.js, because it can come before React starts. */
  installPrompt?: InstallPrompt | null;
};

/** Opened from the home screen, without the browser around it. */
export function isInstalled() {
  return (
    matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

let dismissedNow = false;

function wasDismissed() {
  try {
    return dismissedNow || localStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return dismissedNow;
  }
}

function dismiss() {
  dismissedNow = true;
  try {
    localStorage.setItem(DISMISSED_KEY, "1");
  } catch {
    // Private window: it stays away for this visit.
  }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void) {
  const display = matchMedia("(display-mode: standalone)");
  window.addEventListener(CHANGED, onChange);
  display.addEventListener("change", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    display.removeEventListener("change", onChange);
  };
}

const currentWay = (): InstallWay =>
  installWay({
    installed: isInstalled(),
    dismissed: wasDismissed(),
    canPrompt: Boolean((window as InstallWindow).installPrompt),
    applePhone: isApplePhone(navigator),
  });

function Step({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="install-step">
      <span className="install-icon">{icon}</span>
      <span>{children}</span>
    </li>
  );
}

/** A quiet button while nothing is going on, and the steps on an iPhone. */
export function InstallApp({ quiet }: { quiet: boolean }) {
  const way = useSyncExternalStore(subscribe, currentWay, () => "none" as const);
  const sheetRef = useRef<HTMLDialogElement>(null);

  const install = useCallback(async () => {
    const host = window as InstallWindow;
    const prompt = host.installPrompt;
    if (!prompt) {
      sheetRef.current?.showModal();
      return;
    }
    // Each one works once. The browser sends another if it is needed.
    host.installPrompt = null;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === "dismissed") dismiss();
    else window.dispatchEvent(new Event(CHANGED));
  }, []);

  if (way === "none") return null;
  const close = () => sheetRef.current?.close();
  // Nothing in here is a tap on the beat.
  const hold = (event: ReactPointerEvent) => event.stopPropagation();

  return (
    <>
      {quiet && (
        <button
          className="btn btn-outline-primary install-button"
          type="button"
          aria-haspopup={way === "steps" ? "dialog" : undefined}
          onPointerDown={hold}
          onClick={install}
        >
          Install app
        </button>
      )}
      {way === "steps" && (
        <dialog
          ref={sheetRef}
          className="install-sheet"
          aria-labelledby="install-title"
          onPointerDown={hold}
          onClick={(event) => {
            // The dialog itself is only hit outside its content.
            if (event.target === event.currentTarget) close();
          }}
        >
          <div className="install-content">
            <h2 className="modal-title" id="install-title">
              Put it on your home screen
            </h2>
            <ol className="install-steps">
              <Step icon={isSafari(navigator) ? <CheckIcon /> : <CompassIcon />}>
                {isSafari(navigator) ? "You are in Safari" : "Open this page in Safari"}
              </Step>
              <Step icon={<ShareIcon />}>
                Tap Share. It may be under the three dots.
              </Step>
              <Step icon={<AddIcon />}>Choose Add to Home Screen</Step>
              <Step icon={<span aria-hidden="true">Add</span>}>Tap Add in the corner</Step>
            </ol>
            <p className="install-note">
              Then open it once while you are online. After that it works offline.
            </p>
            <div className="install-actions">
              <button className="btn btn-primary" type="button" onClick={close}>
                Done
              </button>
              <button
                className="btn btn-outline-primary"
                type="button"
                onClick={() => {
                  close();
                  dismiss();
                }}
              >
                Do not show again
              </button>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
