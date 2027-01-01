"use client";

import type { ReactNode, PointerEvent as ReactPointerEvent, RefObject } from "react";

/** Opens at the top. The browser would scroll to the first button instead. */
export function openSheet(sheet: HTMLDialogElement | null) {
  // Closing hands focus back to the button, where the Space bar would open the
  // sheet again instead of counting a beat. Keyboard users keep their place.
  const button = document.activeElement;
  if (button instanceof HTMLElement && !button.matches(":focus-visible")) button.blur();
  sheet?.showModal();
  // The browser picks the first choice, not the chosen one.
  sheet?.querySelector<HTMLElement>("input:checked")?.focus({ preventScroll: true });
  sheet?.scrollTo(0, 0);
}

/** A small window over the app. Closes with its button, Escape or a tap outside. */
export function Sheet({
  ref,
  titleId,
  title,
  children,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  titleId: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      // Nothing in here is a tap on the beat.
      onPointerDown={(event: ReactPointerEvent) => event.stopPropagation()}
      onClick={(event) => {
        // The dialog itself is only hit outside its content.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="sheet-content">
        <h2 className="modal-title" id={titleId}>
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}

export function SheetStep({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="sheet-step">
      <span className="sheet-icon">{icon}</span>
      <span>{children}</span>
    </li>
  );
}
