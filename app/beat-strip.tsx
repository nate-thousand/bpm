"use client";

import { type Ref, useImperativeHandle, useRef } from "react";

const DOT_COUNT = 8;
/** Dots behind the lit one that still fade. */
const TRAIL = 2;

export type BeatStripHandle = {
  /** Lights the next dot. */
  step: () => void;
  clear: () => void;
};

/**
 * Eight lamps that move one step per beat: your taps in tap mode, the song's
 * own beats in mic mode. Steps skip React, so a beat is on screen in the same
 * frame.
 */
export function BeatStrip({ ref }: { ref: Ref<BeatStripHandle> }) {
  const dots = useRef<Array<HTMLSpanElement | null>>([]);
  const at = useRef(-1);
  const steps = useRef(0);

  useImperativeHandle(ref, () => {
    const paint = () => {
      dots.current.forEach((dot, i) => {
        if (!dot) return;
        const age = (at.current - i + DOT_COUNT) % DOT_COUNT;
        if (age <= TRAIL && age < steps.current) dot.dataset.age = String(age);
        else delete dot.dataset.age;
      });
    };
    return {
      step: () => {
        steps.current += 1;
        at.current = (at.current + 1) % DOT_COUNT;
        paint();
      },
      clear: () => {
        at.current = -1;
        steps.current = 0;
        paint();
      },
    };
  }, []);

  return (
    <div className="beat-strip" aria-hidden="true">
      {Array.from({ length: DOT_COUNT }, (_, i) => (
        <span
          key={i}
          ref={(node) => {
            dots.current[i] = node;
          }}
          className="beat-dot"
        />
      ))}
    </div>
  );
}
