# Scoped ReadiumCSS modules

The three upstream files in this directory come from [ReadiumCSS v2.0.5](https://github.com/readium/css/tree/v2.0.5), specifically `css/dist/ReadiumCSS-default.css`, `css/dist/ReadiumCSS-before.css` and `LICENSE` (renamed `LICENSE.txt`). They are vendored verbatim under the BSD 3-Clause license. The build needs no download of these files.

`task build:web` runs the adapter in `web/readiumcss.ts` and emits `web/dist/readiumcss/default.css`, `before.css` and `LICENSE.txt`. The normal binary embeds all three. The stylesheets are available at `/readiumcss/default.css` and `/readiumcss/before.css`; the app loads them in the built binary and Vite development server, after Tailwind’s layers.

The adapter keeps namespace declarations at stylesheet level, maps standalone document roots to `:scope`, and wraps the flat rules in `@scope (#tomeshelf-content)` inside `@layer readiumcss`. Global at-rules and unfamiliar selector syntax fail the build. Normal unlayered Tomeshelf declarations win over this layer; important declarations reverse layer precedence. The pinned default contains no important declarations. The selected before rules likewise contain no important declarations. The after module and before-module document layout are excluded.

The reader settings effect continues to apply Tomeshelf’s existing root settings and theme variables. Article-local aliases map `--reading-font-size` to `--RS__baseFontSize`, the selected font stack to `--RS__baseFontFamily` and `--RS__compFontFamily`, and `--text-link` to both `--RS__linkColor` and `--RS__visitedColor`. The adapted upstream body, heading and link declarations supply font size, heading family and link colors. The unlayered article rule retains the body font family and general and heading line heights because the default module supplies no equivalent declarations. Tomeshelf retains the page text/background theme, shared text/control width, spread geometry, link underlining and semantic overrides for its existing reading behavior. The aliases resolve only within the article, so root cleanup on leaving the reader continues to restore the surrounding app.

To update the pin, download the same three files from the new release tag, review their diff and license, update the tag here and the SHA-256 digests in `web/readiumcss.ts` (`sha256sum web/vendor/readiumcss/ReadiumCSS-*.css`). Review any new selectors, at-rules and important declarations before adapting them. Run `task build:web` to regenerate and `task e2e -- e2e/readiumcss.spec.ts e2e/contract.spec.ts e2e/reader.spec.ts e2e/pages.spec.ts` to verify the served asset and reader behavior. Update the browser test's expected release and rule count after reviewing the changes.

## Before-module selection

The build verifies the SHA-256 of the entire verbatim source before extracting
four reviewed declarations. The adapter requires the exact source selector and
declaration, then emits only the explicitly listed adapted selectors inside the
same layer and content scope as the default module.

| Upstream selector and declaration                                                                    | Adapted selector         | Rendering benefit                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pre { white-space: pre-wrap }`                                                                      | `pre`                    | In scroll layout, long lines with spaces wrap while preserving whitespace, avoiding horizontal scrolling for typical preformatted text.                                                   |
| `body { hyphenate-character: "\002D" }`                                                              | `[lang]:lang(de)`        | Consistent hyphen glyph for explicitly marked German text with discretionary hyphens. German is the tested language; document-level language metadata is currently lost during rendering. |
| `h1, h2, h3, h4, h5, h6, dt, figcaption, pre, caption, address, center, code, var { hyphens: none }` | `h1, h2, h3, h4, h5, h6` | Keep discretionary hyphens out of headings.                                                                                                                                               |
| `h1, h2, h3, h4, h5, h6, dt, figure, tr { break-inside: avoid }`                                     | `h1, h2, h3, h4, h5, h6` | Keep a heading that fits within one page together.                                                                                                                                        |

The local article's overflow wrapping remains necessary for unbroken words
in general prose. In scroll layout, the selected pre rule complements the retained maximum
width and horizontal scrolling fallback for unusually wide preformatted
content. In pages, an unlayered override preserves source lines and
in-page horizontal scrolling, as required by the existing page-count
regression test for a wide pre at the end of a document. Local heading sizing, compact line height, balancing and
break-after avoidance remain in force. Media sizing, page-height limits and
figure fragmentation stay local because the upstream important maximum
height would override the page-height limit even inside a layer. Table
scrolling, cell borders and compact cell text, and poetry line hanging and
indentation stay local because the upstream box model and generic paragraph
rules do not account for Tomeshelf's semantic styling and page markers.
The imported CC0 normalization fixture exercises these rules in both layouts.

Further candidates require separate verification:

- Propagate sanitized document-level language metadata before adopting
  language-dependent font families, automatic hyphenation or broader
  hyphenate-character rules. The app's English root is not book metadata.
- Verify inline and document-level RTL and CJK layout, glyph selection,
  line breaking and emphasis before adopting their specialized language rules.
- Test tab sizing, numeric variants, code typography and broader
  fragmentation independently. Row fragmentation needs a table layout that
  fragments reliably, and figure avoidance already has a local page rule.
- Keep viewport, zoom, root variables and pagination out of this adaptation;
  they assume Readium's own layout engine. Article-based pages and reading
  position restoration continue to use Tomeshelf's implementation.
