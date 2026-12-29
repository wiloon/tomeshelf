import { initialLocation, type ReadingLocation } from "./location-state";
import type { Locator } from "./position";

const key = "tomeshelf-reading-view";

type Recovery = {
  user: string;
  address: string;
  locator: Locator;
  resume: Locator;
  mode: ReadingLocation["mode"];
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function character(value: unknown): boolean {
  if (!object(value)) return false;
  const quote = value.text;
  return (
    (value.cssSelector === undefined ||
      (typeof value.cssSelector === "string" &&
        /^\[data-tomeshelf-block="\d+"\]$/.test(value.cssSelector))) &&
    (value.characterOffset === undefined ||
      (typeof value.characterOffset === "number" &&
        Number.isSafeInteger(value.characterOffset) &&
        value.characterOffset >= 0)) &&
    (quote === undefined ||
      (object(quote) &&
        ["before", "highlight", "after"].every(
          (field) =>
            quote[field] === undefined || typeof quote[field] === "string",
        )))
  );
}

export function validLocator(locator: unknown): locator is Locator {
  if (
    !object(locator) ||
    typeof locator.href !== "string" ||
    !locator.href ||
    !object(locator.locations)
  )
    return false;
  const progression = locator.locations.progression;
  return (
    typeof progression === "number" &&
    progression >= 0 &&
    progression <= 1 &&
    character({ ...locator.locations, text: locator.text }) &&
    (locator.clicked === undefined || character(locator.clicked))
  );
}

export function recoveryLocation(
  raw: string | null,
  user: string,
  address: string,
  href: string,
): ReadingLocation | null {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!object(value) || value.user !== user || value.address !== address)
      return null;
    const locator = value.locator;
    if (!validLocator(locator) || locator.href !== href) return null;
    if (value.resume === undefined && value.mode === undefined)
      return initialLocation(locator);
    if (
      !validLocator(value.resume) ||
      (value.mode !== "normal" && value.mode !== "temporary")
    )
      return null;
    return { viewing: locator, resume: value.resume, mode: value.mode };
  } catch {
    return null;
  }
}

export function recoveryLocator(
  raw: string | null,
  user: string,
  address: string,
  href: string,
): Locator | null {
  return recoveryLocation(raw, user, address, href)?.viewing ?? null;
}

// Only the initial document of a full reload can consume the previous view.
const reloadAddress = performance
  .getEntriesByType?.("navigation")
  .some((entry) => (entry as PerformanceNavigationTiming).type === "reload")
  ? window.location.href
  : null;
let available = reloadAddress !== null;

// A new tab can inherit its opener's sessionStorage. Its first navigation
// starts a new view, including if it is reloaded before identity settles.
if (!available) discardReloadView();

export function discardReloadView(): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage is optional.
  }
}

export function takeReloadView(): string | null {
  if (!available) return null;
  available = false;
  try {
    return window.location.href === reloadAddress
      ? sessionStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

export function saveReloadView(view: Recovery): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(view));
  } catch {
    // Storage may be disabled or full; the ordinary position save still works.
  }
}
