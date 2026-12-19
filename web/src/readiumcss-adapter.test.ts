// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scopeBefore, scopeDefault } from "../readiumcss";

describe("ReadiumCSS build adaptation", () => {
  it.each([
    "@page { margin: 0; }",
    "@import url('outside.css'); p { color: red; }",
    "@font-face { font-family: book; }",
    "@media print { body { margin: 0; } }",
    ":scope + p { color: red; }",
    "html body p { color: red; }",
    "p { & + body { color: red; } }",
  ])("rejects unreviewed selector or global rule %s", (css) => {
    expect(() => scopeDefault(css)).toThrow(/Unexpected ReadiumCSS/);
  });
});

describe("ReadiumCSS before selection", () => {
  const source = readFileSync(
    new URL("../vendor/readiumcss/ReadiumCSS-before.css", import.meta.url),
    "utf8",
  );

  it("selects only reviewed rules in the content scope", () => {
    expect(scopeBefore(source)).toBe(
      [
        "@layer readiumcss {",
        "@scope (#tomeshelf-content) {",
        "pre{white-space:pre-wrap;}",
        '[lang]:lang(de){hyphenate-character:"\\002D";}',
        "h1, h2, h3, h4, h5, h6{hyphens:none;}",
        "h1, h2, h3, h4, h5, h6{break-inside:avoid;}",
        "}",
        "}",
        "",
      ].join("\n"),
    );
  });

  it.each(["@import 'outside.css';", "}", "body + aside{color:red;}"])(
    "rejects any changed source including %s",
    (change) =>
      expect(() => scopeBefore(source + change)).toThrow(
        /ReadiumCSS pin changed/,
      ),
  );
});
