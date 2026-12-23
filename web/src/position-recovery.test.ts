import { describe, expect, it } from "vitest";
import { recoveryLocation, recoveryLocator } from "./position-recovery";

const locator = {
  href: "text/one.xhtml",
  locations: { progression: 0.5 },
  text: { highlight: "a line" },
  clicked: { text: { highlight: "a word" } },
};
const address = "https://example.test/books/1/read/1";
const raw = JSON.stringify({ user: "reader", address, locator });

describe("reload recovery", () => {
  it("recovers the locator for the confirmed user and addressed document", () => {
    expect(recoveryLocator(raw, "reader", address, locator.href)).toEqual(
      locator,
    );
  });

  it.each([
    [null, "reader", address, locator.href],
    ["{", "reader", address, locator.href],
    [raw, "other", address, locator.href],
    [raw, "reader", address.replace("/1/read", "/2/read"), locator.href],
    [raw, "reader", `${address}#fragment`, locator.href],
    [raw, "reader", address, "text/two.xhtml"],
    [raw.replace("0.5", "2"), "reader", address, locator.href],
    [raw.replace('"a word"', "42"), "reader", address, locator.href],
  ])("ignores inapplicable recovery (%s)", (state, user, address, href) => {
    expect(recoveryLocator(state, user, address, href)).toBeNull();
  });
});

it("recovers independent resume across documents and upgrades legacy views", () => {
  const resume = { ...locator, href: "text/two.xhtml" };
  const temporary = JSON.stringify({
    user: "reader",
    address,
    locator,
    resume,
    mode: "temporary",
  });
  expect(recoveryLocation(temporary, "reader", address, locator.href)).toEqual({
    viewing: locator,
    resume,
    mode: "temporary",
  });
  expect(recoveryLocation(raw, "reader", address, locator.href)).toEqual({
    viewing: locator,
    resume: locator,
    mode: "normal",
  });
  expect(
    recoveryLocation(
      temporary.replace('"temporary"', '"unknown"'),
      "reader",
      address,
      locator.href,
    ),
  ).toBeNull();
  expect(
    recoveryLocation(
      temporary.replace('"text/two.xhtml"', "42"),
      "reader",
      address,
      locator.href,
    ),
  ).toBeNull();
});
