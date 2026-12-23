import { describe, expect, it } from "vitest";
import { initialLocation, transitionLocation } from "./location-state";

const start = { href: "one", locations: { progression: 0.8 } };
const earlier = { href: "one", locations: { progression: 0.2 } };
const other = { href: "two", locations: { progression: 0 } };

describe("reading locations", () => {
  it("moves both positions in normal reading", () => {
    expect(
      transitionLocation(initialLocation(start), {
        kind: "move",
        locator: other,
      }),
    ).toMatchObject({
      viewing: other,
      resume: other,
      mode: "normal",
    });
  });

  it("preserves resume through a jump and temporary moves, then promotes backward", () => {
    let state = initialLocation(start);
    state = transitionLocation(state, { kind: "begin", token: 1 });
    state = transitionLocation(state, {
      kind: "success",
      token: 1,
      locator: other,
    });
    state = transitionLocation(state, { kind: "move", locator: earlier });
    expect(state).toMatchObject({
      viewing: earlier,
      resume: start,
      mode: "temporary",
    });
    expect(transitionLocation(state, { kind: "promote" })).toMatchObject({
      viewing: earlier,
      resume: earlier,
      mode: "normal",
    });
    expect(transitionLocation(state, { kind: "return" })).toMatchObject({
      viewing: start,
      resume: start,
      mode: "normal",
    });
  });

  it("ignores stale completion and preserves positions on failure or cancellation", () => {
    const initial = initialLocation(start);
    let state = transitionLocation(initial, { kind: "begin", token: 1 });
    state = transitionLocation(state, { kind: "begin", token: 2 });
    expect(
      transitionLocation(state, {
        kind: "success",
        token: 1,
        locator: earlier,
      }),
    ).toEqual(state);
    for (const kind of ["failure", "cancel"] as const) {
      expect(transitionLocation(state, { kind, token: 2 })).toEqual(initial);
    }
    state = transitionLocation(state, { kind: "move", locator: other });
    expect(
      transitionLocation(state, {
        kind: "success",
        token: 2,
        locator: earlier,
      }),
    ).toEqual(state);
  });

  it("coalesces a jump to the same marked coordinate despite progression changes", () => {
    const locator = {
      href: "one",
      locations: {
        progression: 0.8,
        cssSelector: '[data-tomeshelf-block="1"]',
        characterOffset: 4,
      },
    };
    const state = transitionLocation(initialLocation(locator), {
      kind: "begin",
      token: 1,
    });
    expect(
      transitionLocation(state, {
        kind: "success",
        token: 1,
        locator: {
          ...locator,
          locations: { ...locator.locations, progression: 0.4 },
        },
      }).mode,
    ).toBe("normal");
  });
});
