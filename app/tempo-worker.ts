/// <reference lib="webworker" />
// Runs the tempo analysis off the main thread so the screen never waits on
// it. The audio worklet sends onset frames straight here over a
// MessageChannel; readings go back to the page four times a second.

import {
  ANALYSIS_SECONDS,
  LiveTempoTracker,
  type NeuralAnswer,
  type TempoRange,
} from "./tempo-engine";

export type TempoWorkerIn =
  | { type: "init"; fps: number; range: TempoRange | null; port: MessagePort }
  | { type: "range"; range: TempoRange | null }
  | { type: "hint"; bpm: number | null }
  | { type: "neural"; answer: NeuralAnswer | null }
  | { type: "reset" };

export type TempoWorkerOut = {
  type: "reading";
  reading: ReturnType<LiveTempoTracker["analyze"]>;
};

let tracker: LiveTempoTracker | null = null;
/** False while no sound arrives, so a paused mic costs nothing. */
let fresh = false;

function analyze() {
  if (!tracker) return;
  const reading = tracker.analyze();
  const message: TempoWorkerOut = {
    type: "reading",
    reading,
  };
  postMessage(message);
}

addEventListener("message", (event: MessageEvent<TempoWorkerIn>) => {
  const message = event.data;
  if (message.type === "init") {
    tracker = new LiveTempoTracker(message.fps);
    tracker.setRange(message.range);
    message.port.onmessage = (frame: MessageEvent<number[][]>) => {
      for (const [flux, rms, ...bands] of frame.data) tracker?.push(flux, rms, bands);
      fresh = true;
    };
    setInterval(() => {
      if (fresh) analyze();
      fresh = false;
    }, ANALYSIS_SECONDS * 1000);
  } else if (message.type === "range") {
    tracker?.setRange(message.range);
    analyze();
  } else if (message.type === "hint") {
    tracker?.setHint(message.bpm);
    analyze();
  } else if (message.type === "neural") {
    tracker?.setNeural(message.answer);
  } else if (message.type === "reset") {
    tracker?.reset();
    analyze();
  }
});
