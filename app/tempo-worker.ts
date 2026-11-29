/// <reference lib="webworker" />
// Runs the tempo analysis off the main thread so the screen never waits on
// it. The audio worklet sends onset frames straight here over a
// MessageChannel; readings go back to the page twice a second.

import { LiveTempoTracker, type TempoRange } from "./tempo-engine";

export type TempoWorkerIn =
  | { type: "init"; fps: number; range: TempoRange | null; port: MessagePort }
  | { type: "range"; range: TempoRange | null }
  | { type: "hint"; bpm: number | null }
  | { type: "neural"; bpm: number | null }
  | { type: "reset" };

export type TempoWorkerOut = {
  type: "reading";
  reading: ReturnType<LiveTempoTracker["analyze"]>;
  periodMs: number | null;
};

const ANALYSIS_MS = 500;
let tracker: LiveTempoTracker | null = null;

function analyze() {
  if (!tracker) return;
  const reading = tracker.analyze();
  const message: TempoWorkerOut = {
    type: "reading",
    reading,
    periodMs: tracker.periodMs,
  };
  postMessage(message);
}

addEventListener("message", (event: MessageEvent<TempoWorkerIn>) => {
  const message = event.data;
  if (message.type === "init") {
    tracker = new LiveTempoTracker(message.fps);
    tracker.setRange(message.range);
    message.port.onmessage = (frame: MessageEvent<number[]>) => {
      tracker?.push(frame.data[0], frame.data[1], frame.data.slice(2));
    };
    setInterval(analyze, ANALYSIS_MS);
  } else if (message.type === "range") {
    tracker?.setRange(message.range);
    analyze();
  } else if (message.type === "hint") {
    tracker?.setHint(message.bpm);
    analyze();
  } else if (message.type === "neural") {
    tracker?.setNeural(message.bpm);
  } else if (message.type === "reset") {
    tracker?.reset();
    analyze();
  }
});
