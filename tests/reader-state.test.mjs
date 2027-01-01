import assert from "node:assert/strict";
import test from "node:test";
import { readerState } from "../app/reader-state.ts";
import { EMPTY_TAP_READING } from "../app/tap-tempo.ts";

const off = { status: "off", needsGesture: false, search: "listening", reading: null };
const mic = (more) => ({ ...off, status: "listening", ...more });
const heard = (more) => ({ bpm: null, locked: false, hasSignal: true, ...more });
const tap = (more) => ({ ...EMPTY_TAP_READING, ...more });

const CASES = {
  idle: [off, tap()],
  first: [off, tap({ taps: 1 })],
  measuring: [off, tap({ taps: 3, bpm: 128 })],
  stabilizing: [off, tap({ taps: 7, bpm: 128 })],
  opening: [{ ...off, status: "starting" }, tap()],
  blocked: [{ ...off, status: "blocked" }, tap()],
  unsupported: [{ ...off, status: "unsupported" }, tap()],
  error: [{ ...off, status: "error" }, tap()],
  paused: [mic({ needsGesture: true }), tap()],
  silent: [mic({ reading: heard({ hasSignal: false }) }), tap()],
  listening: [mic({}), tap()],
  analyzing: [mic({ search: "analyzing", reading: heard() }), tap()],
  unclear: [mic({ search: "unclear", reading: heard() }), tap()],
  checking: [mic({ reading: heard({ bpm: 128 }) }), tap()],
  locked: [mic({ reading: heard({ bpm: 128, locked: true }) }), tap()],
};

test("every state has its own words, and says what to do next", () => {
  const labels = new Set();
  for (const [key, args] of Object.entries(CASES)) {
    const now = readerState(...args);
    assert.equal(now.key, key);
    assert.ok(!labels.has(now.label), `${now.label} is used twice`);
    labels.add(now.label);
    if (key !== "locked") assert.ok(now.hint, `${key} has no hint`);
    assert.doesNotMatch(now.label + now.hint, /[\u2013\u2014]/);
    assert.equal(now.tone, { locked: "sure", blocked: "problem", unsupported: "problem", error: "problem" }[key] ?? "quiet");
  }
});

test("tapping takes over from a mic that failed", () => {
  assert.equal(readerState({ ...off, status: "blocked" }, tap({ taps: 9, bpm: 128, locked: true })).key, "locked");
});
