import { describe, expect, it } from "vitest";
import { scopeDefault } from "../readiumcss";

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
