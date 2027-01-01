// What the screen says in every state. Pure, so each one can be tested.

import type { TapReading } from "./tap-tempo";

/** Taps before a reading is more than a first guess. */
const SETTLING_TAPS = 5;

export type ListenStatus =
  | "off"
  | "starting"
  | "listening"
  | "blocked"
  | "unsupported"
  | "error";

/** How the search for a beat is going. */
export type Search = "listening" | "analyzing" | "unclear";

export type ReaderState = {
  key:
    | "idle"
    | "first"
    | "measuring"
    | "stabilizing"
    | "locked"
    | "opening"
    | "paused"
    | "silent"
    | Search
    | "checking"
    | Exclude<ListenStatus, "off" | "starting" | "listening">;
  label: string;
  /** What to do about it, or nothing when nothing is needed. */
  hint: string;
  /** Sure: the number can be trusted. Problem: the mic cannot be used. */
  tone: "quiet" | "sure" | "problem";
};

type Live = {
  status: ListenStatus;
  needsGesture: boolean;
  search: Search;
  reading: { bpm: number | null; locked: boolean; hasSignal: boolean } | null;
};

const state = (
  key: ReaderState["key"],
  label: string,
  hint = "",
  tone: ReaderState["tone"] = "quiet",
): ReaderState => ({ key, label, hint, tone });

const SEARCHING: Record<Search, ReaderState> = {
  listening: state("listening", "LISTENING", "Play some music near the mic."),
  analyzing: state("analyzing", "FINDING THE BEAT", "Hold on a few seconds."),
  unclear: state("unclear", "NO CLEAR BEAT", "Tap along to help, or move closer."),
};

function micState({ needsGesture, reading, search }: Live): ReaderState {
  if (needsGesture) return state("paused", "MIC PAUSED", "Tap anywhere to carry on.");
  if (reading && !reading.hasSignal) {
    return state("silent", "NO SOUND", "Turn the music up, or move closer.");
  }
  if (reading?.locked) return state("locked", "BPM LOCKED", "", "sure");
  if (reading?.bpm != null) {
    return state("checking", "CHECKING", "Making sure of this number.");
  }
  return SEARCHING[search];
}

function tapState(tap: TapReading): ReaderState {
  if (tap.locked) return state("locked", "BPM LOCKED", "Keep tapping to fine tune.", "sure");
  if (tap.bpm === null) return state("first", "KEEP TAPPING", "One more tap for a first number.");
  return tap.taps < SETTLING_TAPS
    ? state("measuring", "MEASURING", "A first guess. Keep tapping.")
    : state("stabilizing", "STABILIZING", "Nearly there. Keep tapping.");
}

export function readerState(live: Live, tap: TapReading): ReaderState {
  if (live.status === "listening") return micState(live);
  // Tapping works whatever the mic is doing.
  if (tap.taps > 0) return tapState(tap);
  switch (live.status) {
    case "starting":
      return state("opening", "OPENING MIC", "Allow the microphone if asked.");
    case "blocked":
      return state("blocked", "MIC BLOCKED", "Allow it in your browser settings, or tap the beat.", "problem");
    case "unsupported":
      return state("unsupported", "MIC NOT SUPPORTED", "Use https and a current browser, or tap the beat.", "problem");
    case "error":
      return state("error", "NO MIC FOUND", "Check it is connected and free, or tap the beat.", "problem");
    default:
      return state("idle", "TAP THE BEAT", "Tap anywhere, or listen with the mic.");
  }
}
