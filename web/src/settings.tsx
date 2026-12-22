import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { minTextWidthRem, type Spread } from "./pages";
import { createSaveQueue, type SaveStatus } from "./save-queue";

export type Theme = "light" | "dark" | "sepia";

export type Layout = "pages" | "scroll";

export type Font = "default" | "literata" | "charter" | "source-serif-4";

export type ReadingSettings = {
  fontSize: number;
  lineHeight: number;
  width: number;
  theme: Theme;
  themePreference: "explicit" | "system";
  layout: Layout;
  spread: Spread;
  font: Font;
  wheelTurnsPages: boolean;
  // How many lines a turn repeats in the pages layout (ADR-0010).
  repeatedLines: number;
};

export const defaultFontStack =
  '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

export const defaultSettings: ReadingSettings = {
  fontSize: 18,
  lineHeight: 1.6,
  width: 38,
  theme: "light",
  themePreference: "explicit",
  layout: "pages",
  spread: "auto",
  font: "default",
  wheelTurnsPages: true,
  repeatedLines: 1,
};

export function fontFamilyStack(font: Font): string {
  switch (font) {
    case "literata":
      return `"Literata", ${defaultFontStack}`;
    case "charter":
      return `"Charter", ${defaultFontStack}`;
    case "source-serif-4":
      return `"Source Serif 4", ${defaultFontStack}`;
    default:
      return defaultFontStack;
  }
}

type Stepped = "fontSize" | "lineHeight" | "width" | "repeatedLines";

const ranges: Record<Stepped, { min: number; max: number; step: number }> = {
  fontSize: { min: 14, max: 28, step: 1 },
  lineHeight: { min: 1.2, max: 2, step: 0.1 },
  width: { min: minTextWidthRem, max: 48, step: 2 },
  repeatedLines: { min: 0, max: 3, step: 1 },
};

const themes: { value: Theme | "system"; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "sepia", label: "Sepia" },
  { value: "system", label: "System" },
];

const layouts: { value: Layout; label: string }[] = [
  { value: "pages", label: "Pages" },
  { value: "scroll", label: "Scroll" },
];

const fonts: { value: Font; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "literata", label: "Literata" },
  { value: "charter", label: "Charter" },
  { value: "source-serif-4", label: "Source Serif 4" },
];

type SettingsState = {
  settings: ReadingSettings;
  // The user's change: it applies at once and is saved.
  setSettings: (settings: ReadingSettings) => void;
  // Fetches the saved settings and applies them, unless the user changed a
  // setting meanwhile or a change is not saved yet. Returns a function that
  // ignores the answer.
  load: () => () => void;
  // True once the initial load has settled (success or failure).
  loadSettled: boolean;
  loadFailed: boolean;
  saveStatus: SaveStatus;
  retry: () => void;
  reset: () => void;
};

const SettingsContext = createContext<SettingsState | null>(null);

async function fetchSettings(): Promise<ReadingSettings> {
  const res = await fetch("/api/settings?themePreference=1");
  if (!res.ok) {
    throw new Error(`/api/settings answered ${res.status}`);
  }
  return res.json();
}

// keepalive lets a save in flight outlive the page closing or reloading.
async function putSettings(settings: ReadingSettings) {
  const res = await fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
    keepalive: true,
  });
  if (!res.ok) {
    throw new Error(`/api/settings answered ${res.status}`);
  }
}

// The reading settings and their save queue live at the app level, so moving
// between pages neither drops a save nor loses a change, and the next reader
// opened uses the current settings at once.
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [generation, setGeneration] = useState(0);
  return (
    <SettingsSession key={generation} reset={() => setGeneration((n) => n + 1)}>
      {children}
    </SettingsSession>
  );
}

function SettingsSession({
  children,
  reset,
}: {
  children: ReactNode;
  reset: () => void;
}) {
  const [settings, setLocal] = useState(defaultSettings);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadSettled, setLoadSettled] = useState(false);
  const changes = useRef(0);
  const [queue] = useState(() =>
    createSaveQueue<ReadingSettings>({
      delay: 500,
      send: putSettings,
      onStatus: setSaveStatus,
    }),
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        queue.hidden();
      }
    };
    const onPageHide = () => queue.pagehide();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [queue]);

  const setSettings = useCallback(
    (next: ReadingSettings) => {
      changes.current++;
      setLocal(next);
      queue.change(next);
    },
    [queue],
  );

  const load = useCallback(() => {
    let ignored = false;
    const changesBefore = changes.current;
    const saveOutstanding = queue.status() !== "saved";
    fetchSettings().then(
      (saved) => {
        if (ignored) {
          return;
        }
        setLoadFailed(false);
        if (
          !saveOutstanding &&
          changes.current === changesBefore &&
          queue.status() === "saved"
        ) {
          setLocal(saved);
        }
        setLoadSettled(true);
      },
      () => {
        if (!ignored) {
          setLoadFailed(true);
          setLoadSettled(true);
        }
      },
    );
    return () => {
      ignored = true;
    };
  }, [queue]);

  return (
    <SettingsContext
      value={{
        settings,
        setSettings,
        load,
        loadSettled,
        loadFailed,
        saveStatus,
        retry: queue.retry,
        reset: () => {
          queue.dispose();
          reset();
        },
      }}
    >
      {children}
    </SettingsContext>
  );
}

export function useReadingSettings(): SettingsState {
  const state = useContext(SettingsContext);
  if (!state) {
    throw new Error("useReadingSettings needs a SettingsProvider");
  }
  return state;
}

export function changesLayout(a: ReadingSettings, b: ReadingSettings) {
  return (
    a.fontSize !== b.fontSize ||
    a.lineHeight !== b.lineHeight ||
    a.width !== b.width ||
    a.layout !== b.layout ||
    (b.layout === "pages" && a.spread !== b.spread) ||
    a.font !== b.font
  );
}

// Puts the settings on the root element, where the reading page's CSS reads
// them. The style is set through the CSSOM, which the CSP allows.
export function applyToPage(settings: ReadingSettings) {
  const root = document.documentElement;
  root.style.setProperty("--reading-font-size", `${settings.fontSize}px`);
  root.style.setProperty("--reading-line-height", String(settings.lineHeight));
  root.style.setProperty("--reading-width", `${settings.width}rem`);
  root.style.setProperty(
    "--reading-font-family",
    fontFamilyStack(settings.font),
  );
  root.dataset.readingLayout = settings.layout;
  root.dataset.readingFont = settings.font;
}

// Takes the settings off the root element, so other pages look as before.
export function clearFromPage() {
  const root = document.documentElement;
  for (const name of [
    "--reading-font-size",
    "--reading-line-height",
    "--reading-width",
    "--reading-font-family",
  ]) {
    root.style.removeProperty(name);
  }
  delete root.dataset.readingTheme;
  delete root.dataset.readingLayout;
  delete root.dataset.readingFont;
}

function Stepper({
  name,
  setting,
  format,
}: {
  name: string;
  setting: Stepped;
  format: (value: number) => string;
}) {
  const { settings, setSettings } = useReadingSettings();
  const { min, max, step } = ranges[setting];
  const value = settings[setting];
  const change = (direction: 1 | -1) => {
    const next = Math.round((value + direction * step) * 10) / 10;
    setSettings({
      ...settings,
      [setting]: Math.min(max, Math.max(min, next)),
    });
  };
  return (
    <div className="flex items-center justify-between gap-4">
      <span>{name}</span>
      <div className="reading-stepper">
        <button
          type="button"
          aria-label={`Decrease ${name.toLowerCase()}`}
          disabled={value <= min}
          onClick={() => change(-1)}
        >
          −
        </button>
        <output aria-label={name} className="flex-1 text-center tabular-nums">
          {format(value)}
        </output>
        <button
          type="button"
          aria-label={`Increase ${name.toLowerCase()}`}
          disabled={value >= max}
          onClick={() => change(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}

function Segments<K extends "layout" | "spread">({
  name,
  setting,
  choices,
}: {
  name: string;
  setting: K;
  choices: { value: ReadingSettings[K]; label: string }[];
}) {
  const { settings, setSettings } = useReadingSettings();
  return (
    <fieldset className="reading-segment-group">
      <legend>{name}</legend>
      <div className="reading-segments">
        {choices.map(({ value, label }) => (
          <label key={value}>
            <input
              type="radio"
              name={`reading-${setting}`}
              value={value}
              checked={settings[setting] === value}
              onChange={() => setSettings({ ...settings, [setting]: value })}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// A nonmodal panel stays in the viewport even when the reader scrolls.
export function SettingsPanel({
  id,
  trigger,
  onDismiss,
}: {
  id: string;
  trigger: RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
}) {
  const { settings, setSettings, loadFailed, saveStatus, retry } =
    useReadingSettings();
  const panel = useRef<HTMLDialogElement>(null);
  const [fontsOpen, setFontsOpen] = useState(false);
  const currentFont =
    fonts.find((font) => font.value === settings.font)?.label ?? "Default";
  useLayoutEffect(() => {
    const button = trigger.current;
    const dialog = panel.current;
    if (!button || !dialog) return;
    const position = () => {
      const box = button.getBoundingClientRect();
      const margin = 12;
      const top = Math.min(
        Math.max(margin, box.bottom + 8),
        Math.max(margin, window.innerHeight - 180),
      );
      const left = Math.max(
        margin,
        Math.min(
          box.right - dialog.offsetWidth,
          document.documentElement.clientWidth - dialog.offsetWidth - margin,
        ),
      );
      dialog.style.top = `${top}px`;
      dialog.style.left = `${left}px`;
      dialog.style.maxHeight = `${window.innerHeight - top - margin}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(button);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [trigger]);

  const close = useCallback(() => {
    onDismiss();
    trigger.current?.focus({ preventScroll: true });
  }, [onDismiss, trigger]);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        (panel.current && event.composedPath().includes(panel.current)) ||
        (trigger.current && event.composedPath().includes(trigger.current))
      )
        return;
      onDismiss();
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    // A reading selection can end without a click. Capture the press too,
    // leaving the reader and lookup extensions to handle the gesture.
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("click", outside, true);
      document.removeEventListener("keydown", onEscape);
    };
  }, [close, onDismiss, trigger]);
  return (
    <dialog
      open
      id={id}
      aria-label="Reading settings"
      ref={panel}
      className="reading-settings"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">Reading settings</h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="reading-toolbar-control"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <section className="reading-settings-group">
          <h3>Typography</h3>
          <Stepper
            name="Font size"
            setting="fontSize"
            format={(v) => `${v} px`}
          />
          <Stepper
            name="Line height"
            setting="lineHeight"
            format={(v) => v.toFixed(1)}
          />
          <Stepper
            name="Text width"
            setting="width"
            format={(v) => `${v} rem`}
          />
          <div className="flex items-center justify-between gap-4">
            <span>Font</span>
            <button
              type="button"
              className="reading-font-trigger"
              aria-label={`Font: ${currentFont}`}
              aria-expanded={fontsOpen}
              onClick={() => setFontsOpen(!fontsOpen)}
              style={{ fontFamily: fontFamilyStack(settings.font) }}
            >
              {currentFont}
              <span aria-hidden="true">{fontsOpen ? "▴" : "▾"}</span>
            </button>
          </div>
          {fontsOpen && (
            <fieldset
              aria-label="Font choices"
              className="reading-font-choices"
            >
              {fonts.map(({ value, label }) => (
                <label
                  key={value}
                  style={{ fontFamily: fontFamilyStack(value) }}
                >
                  <input
                    type="radio"
                    name="reading-font"
                    value={value}
                    checked={settings.font === value}
                    onChange={() => setSettings({ ...settings, font: value })}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
        </section>
        <section className="reading-settings-group">
          <h3>Reading layout</h3>
          <Segments name="Layout" setting="layout" choices={layouts} />
          {settings.layout === "pages" && (
            <>
              <Segments
                name="Spread"
                setting="spread"
                choices={[
                  { value: "auto", label: "Auto" },
                  { value: "single", label: "Single page" },
                  { value: "two", label: "Two pages" },
                ]}
              />
              <label className="reading-wheel">
                Wheel turns pages
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={settings.wheelTurnsPages}
                  checked={settings.wheelTurnsPages}
                  onChange={(event) =>
                    setSettings({
                      ...settings,
                      wheelTurnsPages: event.target.checked,
                    })
                  }
                />
              </label>
              <Stepper
                name="Repeated lines"
                setting="repeatedLines"
                format={(v) => String(v)}
              />
            </>
          )}
        </section>
        <section className="reading-settings-group">
          <h3>Appearance</h3>
          <fieldset className="reading-segment-group">
            <legend>Theme</legend>
            <div className="reading-theme-cards">
              {themes.map(({ value, label }) => (
                <label key={value} className="reading-theme-card">
                  <input
                    type="radio"
                    name="reading-theme"
                    value={value}
                    checked={
                      (settings.themePreference === "system"
                        ? "system"
                        : settings.theme) === value
                    }
                    onChange={() =>
                      setSettings(
                        value === "system"
                          ? { ...settings, themePreference: "system" }
                          : {
                              ...settings,
                              theme: value,
                              themePreference: "explicit",
                            },
                      )
                    }
                  />
                  <span
                    aria-hidden="true"
                    className="reading-theme-sample"
                    data-theme-preview={value}
                  >
                    {value === "system" ? (
                      <>
                        <span data-theme-preview="light">Aa</span>
                        <span data-theme-preview="dark">Aa</span>
                      </>
                    ) : (
                      "Aa"
                    )}
                  </span>
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </section>
        <div aria-live="polite" className="flex flex-col gap-1 text-sm">
          {loadFailed && <p>Your saved settings could not be loaded.</p>}
          {saveStatus === "saving" && <p>Saving…</p>}
          {saveStatus === "failed" && (
            <p className="flex items-center gap-2">
              Not saved
              <button type="button" onClick={retry} className="underline">
                Retry
              </button>
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
