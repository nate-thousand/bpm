"use client";

import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import { CheckIcon, InfoIcon, MicIcon, TapIcon } from "./icons";
import { openSheet, Sheet, SheetStep } from "./sheet";

/** What the app is, why, and how to use it. */
export function Info() {
  const sheetRef = useRef<HTMLDialogElement>(null);
  const hold = (event: ReactPointerEvent) => event.stopPropagation();

  return (
    <div>
      <button
        className="btn btn-outline-primary btn-icon"
        type="button"
        aria-label="About Tap Sabbath"
        aria-haspopup="dialog"
        onPointerDown={hold}
        onClick={() => openSheet(sheetRef.current)}
      >
        <InfoIcon />
      </button>
      <Sheet ref={sheetRef} titleId="info-title" title="Tap Sabbath">
        <section className="sheet-part">
          <h3>What</h3>
          <p>It finds the tempo of a song, in beats per minute (BPM).</p>
        </section>
        <section className="sheet-part">
          <h3>Why</h3>
          <p>Know how fast a record is before you mix it. The app does the math on every beat.</p>
        </section>
        <section className="sheet-part">
          <h3>How</h3>
          <ol className="sheet-steps">
            <SheetStep icon={<TapIcon />}>Tap the screen on every beat, or press the Space bar.</SheetStep>
            <SheetStep icon={<MicIcon />}>Or press Listen and let it hear the music.</SheetStep>
            <SheetStep icon={<CheckIcon />}>Wait for BPM LOCKED. Before that, the number is a guess.</SheetStep>
          </ol>
        </section>
        <p className="sheet-note">The sound stays on this device. Nothing is recorded or sent.</p>
        <div className="sheet-actions">
          <button className="btn btn-primary" type="button" onClick={() => sheetRef.current?.close()}>
            Done
          </button>
        </div>
      </Sheet>
    </div>
  );
}
