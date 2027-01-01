"use client";

import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
  useSyncExternalStore,
} from "react";
import { SettingsIcon } from "./icons";
import { openSheet, Sheet } from "./sheet";

// public/color.js puts the saved choice on the page before the first paint.
// Both files know these names and where they are saved.
const LOOKS = {
  white: { name: "White", mode: "dark" },
  paper: { name: "Paper", mode: "light" },
  aqua: { name: "Aqua", mode: "dark" },
  splash: { name: "Splash", mode: "light" },
  neon: { name: "Neon", mode: "dark" },
  purple: { name: "Purple", mode: "dark" },
  grape: { name: "Grape", mode: "dark" },
  crimson: { name: "Red", mode: "dark" },
  blood: { name: "Blood", mode: "light" },
  cream: { name: "Cream", mode: "light" },
  brown: { name: "Brown", mode: "dark" },
} as const;

type Look = keyof typeof LOOKS;
type Theme = {
  name: string;
  /** Where its look is saved. */
  key: string;
  /** What it allows. The first is where it starts. */
  looks: readonly { look: Look; name: string }[];
};

const THEMES = {
  default: {
    name: "Default",
    key: "color",
    looks: (Object.keys(LOOKS) as Look[]).map((look) => ({ look, name: LOOKS[look].name })),
  },
  sabbath: {
    name: "Sabbath",
    key: "color.sabbath",
    looks: [
      { look: "purple", name: "On black" },
      { look: "grape", name: "On purple" },
    ],
  },
  paranoid: {
    name: "Paranoid",
    key: "color.paranoid",
    looks: [
      { look: "crimson", name: "On black" },
      { look: "blood", name: "On red" },
    ],
  },
  goodfoot: {
    name: "Goodfoot",
    key: "color.goodfoot",
    looks: [
      { look: "cream", name: "On cream" },
      { look: "brown", name: "On brown" },
    ],
  },
} as const satisfies Record<string, Theme>;

type ThemeId = keyof typeof THEMES;
const THEME_IDS = Object.keys(THEMES) as ThemeId[];

/** Choices made on this page, for a private window that cannot save them. */
const chosenHere = new Map<string, string>();

function save(key: string, value: string) {
  chosenHere.set(key, value);
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private window: the choice lasts for this page.
  }
}

/** The look a theme had last. */
function lookOf(id: ThemeId): Look {
  const { key, looks }: Theme = THEMES[id];
  let saved = chosenHere.get(key);
  try {
    saved ??= localStorage.getItem(key) ?? undefined;
  } catch {
    // Private window: nothing is saved.
  }
  return (looks.find(({ look }) => look === saved) ?? looks[0]).look;
}

function show(look: Look) {
  const root = document.documentElement;
  const { mode } = LOOKS[look];
  root.dataset.color = look;
  root.dataset.bsTheme = mode;
  root.style.colorScheme = mode;
}

function chooseTheme(id: ThemeId) {
  save("font", id);
  document.documentElement.dataset.font = id;
  show(lookOf(id));
}

function chooseLook(theme: ThemeId, look: Look) {
  save(THEMES[theme].key, look);
  show(look);
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-color", "data-font"],
  });
  return () => observer.disconnect();
}

const useTheme = () =>
  useSyncExternalStore(
    subscribe,
    () => (document.documentElement.dataset.font ?? "default") as ThemeId,
    () => "default" as const,
  );

const useLook = () =>
  useSyncExternalStore(
    subscribe,
    () => (document.documentElement.dataset.color ?? "white") as Look,
    () => "white" as const,
  );

const useDefaultLook = () =>
  useSyncExternalStore(subscribe, () => lookOf("default"), () => "white" as const);

function Choice({
  group,
  value,
  checked,
  onChoose,
  children,
}: {
  group: string;
  value: string;
  checked: boolean;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <label className="choice">
      <input
        className="sr-only"
        type="radio"
        name={group}
        value={value}
        checked={checked}
        onChange={onChoose}
      />
      {children}
    </label>
  );
}

/** The themes and their colors. Each choice shows at once and is remembered. */
export function Settings() {
  const sheetRef = useRef<HTMLDialogElement>(null);
  const theme = useTheme();
  const look = useLook();
  const defaultLook = useDefaultLook();
  const samples: Record<ThemeId, Look> = {
    default: defaultLook,
    sabbath: "grape",
    paranoid: "crimson",
    goodfoot: "cream",
  };

  return (
    <div>
      <button
        className="btn btn-outline-primary btn-icon"
        type="button"
        aria-label="Settings"
        aria-haspopup="dialog"
        onPointerDown={(event: ReactPointerEvent) => event.stopPropagation()}
        onClick={() => openSheet(sheetRef.current)}
      >
        <SettingsIcon />
      </button>
      <Sheet ref={sheetRef} titleId="settings-title" title="Settings">
        <fieldset className="sheet-part choices">
          <legend>Theme</legend>
          <div className="choice-fonts">
            {THEME_IDS.map((id) => (
              <Choice
                key={id}
                group="theme"
                value={id}
                checked={theme === id}
                onChoose={() => chooseTheme(id)}
              >
                <span
                  className={`choice-box font-sample font-sample-${id}`}
                  data-color={samples[id]}
                  data-bs-theme={LOOKS[samples[id]].mode}
                  aria-hidden="true"
                >
                  128
                </span>
                <span className="choice-name">{THEMES[id].name}</span>
              </Choice>
            ))}
          </div>
        </fieldset>
        <fieldset className="sheet-part choices">
          <legend>Color</legend>
          <div className={theme === "default" ? "choice-colors" : "choice-colors choice-flip"}>
            {THEMES[theme].looks.map(({ look: id, name }) => (
              <Choice
                key={id}
                group="color"
                value={id}
                checked={look === id}
                onChoose={() => chooseLook(theme, id)}
              >
                <span className="choice-box swatch" data-color={id} data-bs-theme={LOOKS[id].mode}>
                  <span className="swatch-record" />
                </span>
                <span className="choice-name">{name}</span>
              </Choice>
            ))}
          </div>
        </fieldset>
        <div className="sheet-actions">
          <button className="btn btn-primary" type="button" onClick={() => sheetRef.current?.close()}>
            Done
          </button>
        </div>
      </Sheet>
    </div>
  );
}
