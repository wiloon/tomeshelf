import type { Locator, LocatorClicked } from "./position";

export type ReadingLocation = {
  viewing: Locator;
  resume: Locator;
  mode: "normal" | "temporary";
};

export type LocationState = ReadingLocation & { pending?: number };

export type LocationAction =
  | { kind: "move"; locator: Locator; temporary?: boolean }
  | { kind: "begin" | "failure" | "cancel"; token: number }
  | { kind: "success"; token: number; locator: Locator }
  | { kind: "return" | "promote" };

export function initialLocation(
  viewing: Locator,
  resume = viewing,
): ReadingLocation {
  return { viewing, resume, mode: "normal" };
}

function sameCharacter(a: LocatorClicked, b: LocatorClicked): boolean {
  if (
    a.cssSelector &&
    b.cssSelector &&
    a.characterOffset !== undefined &&
    b.characterOffset !== undefined
  ) {
    return (
      a.cssSelector === b.cssSelector && a.characterOffset === b.characterOffset
    );
  }
  return Boolean(
    a.text?.highlight &&
      a.text.highlight === b.text?.highlight &&
      a.text.before === b.text.before &&
      a.text.after === b.text.after,
  );
}

export function sameLocation(a: Locator, b: Locator): boolean {
  if (a.href !== b.href) return false;
  const anchor = sameCharacter(
    { ...a.locations, text: a.text },
    { ...b.locations, text: b.text },
  );
  const progressionOnly =
    !a.locations.cssSelector &&
    !b.locations.cssSelector &&
    !a.text?.highlight &&
    !b.text?.highlight &&
    a.locations.progression === b.locations.progression;
  return (
    (anchor || progressionOnly) &&
    (a.clicked && b.clicked
      ? sameCharacter(a.clicked, b.clicked)
      : !a.clicked && !b.clicked)
  );
}

export function transitionLocation(
  state: LocationState,
  action: LocationAction,
): LocationState {
  const { pending, ...settled } = state;
  switch (action.kind) {
    case "begin":
      return { ...settled, pending: action.token };
    case "failure":
    case "cancel":
      return pending === action.token ? settled : state;
    case "success":
      if (pending !== action.token) return state;
      if (sameLocation(state.viewing, action.locator)) return settled;
      return { ...settled, viewing: action.locator, mode: "temporary" };
    case "move":
      return state.mode === "normal" && !action.temporary
        ? initialLocation(action.locator)
        : { ...settled, viewing: action.locator, mode: "temporary" };
    case "return":
      return initialLocation(state.resume);
    case "promote":
      return state.mode === "temporary"
        ? initialLocation(state.viewing)
        : state;
  }
}
