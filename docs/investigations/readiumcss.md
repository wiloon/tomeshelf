# ReadiumCSS as the Tomeshelf typography base

[Issue #14](https://github.com/wiloon/tomeshelf/issues/14) investigates the
ReadiumCSS option in [ADR-0003](../adr/0003-drop-the-books-css-in-v1.md).

## Recommendation

Keep Tomeshelf's typography. The adapted ReadiumCSS defaults could style book
text in the main document while preserving the tested ENX interactions. The
experiment demonstrated a different heading scale and paragraph indentation.
The existing reader passed the same ENX checks. There is no measured improvement
in reading or extension behavior to justify replacing the current styles.

Adopting ReadiumCSS would add an upstream dependency and require Tomeshelf to
keep its integration aligned with pagination, user settings, themes, and the
markup that survives EPUB sanitization. Revisit the option if a concrete
typography problem shows what the replacement would improve.

## Experiment

The local prototype ran on Tomeshelf commit `2a03e71` with
[ReadiumCSS 2.0.5](https://github.com/readium/css/releases/tag/v2.0.5),
Playwright Chromium 160, and the unpacked ENX E2E extension build `0.7.0.596`.
All three variants opened the repository's CC0 `testdata/books/reader.epub`
in the actual reader. The browser viewport was 1000 × 700, with the dark
theme, 20 px font size, 1.7 line height, and 32 rem reading width. Each
variant was measured in both scroll and pages layouts.

| Variant                                            | First heading size | Paragraph first-line indent | ReadiumCSS indent variable on the article |
| -------------------------------------------------- | -----------------: | --------------------------: | ----------------------------------------- |
| Tomeshelf baseline                                 |              35 px |                        0 px | absent                                    |
| All three ReadiumCSS modules scoped to the article |              35 px |                        0 px | absent                                    |
| ReadiumCSS default module adapted to the article   |           28.48 px |                       20 px | `1em`                                     |

The wrap-only variant applied the `before`, `default`, and `after` styles
in a low-priority layer scoped to `#tomeshelf-content`. Namespace declarations
stayed at stylesheet level, and the comparison omitted document-wide
`@page` and viewport rules. The adapted variant used the default module,
mapped its `:root` and `body` rules to `:scope`, and supplied article-local font
and color inputs. The experiment temporarily removed three overlapping
Tomeshelf declarations affecting heading size, heading line height, and block
margins so the ReadiumCSS rules could take effect.

## Compatibility

Across the three variants, the article's text and block numbers matched. Its font
size and line height remained 20 px and 34 px. The pages layout retained 512 px
columns and hidden horizontal overflow. The sampled styles on `html`, `body`,
the Settings button, and a paragraph outside the article matched the baseline.

The actual ENX content script created review-word underline ranges, opened the
popover when a word was clicked, and rendered a fixture definition in both
layouts against the baseline and adapted variants. In pages mode, turning a
page brought another underlined word into the visible spread. The test supplied
the review list and dictionary response at the extension's message boundary.
The four existing Chromium DOM contract tests also passed.

This is a desktop Chromium compatibility result for one EPUB. Live ENX sign-in
and dictionary requests, CJK and right-to-left content, and narrow layouts were
outside the experiment. The fixture does not establish visual equivalence for
Tomeshelf's special treatment of poetry, letters, and epigraphs.

## Integration cost

- `@scope` limits which elements a selector can match. Inside Tomeshelf's
  article, `:root` still denotes the document root, and the EPUB's original
  `html` and `body` elements are absent. The wrap-only variant therefore
  failed to set the default module's document-level typography variables on
  the article. [ReadiumCSS stylesheet order](https://readium.org/css/docs/CSS06-stylesheets_order.html)
- Tomeshelf's normal unlayered declarations take priority over normal
  declarations in a layer. The priority order for `!important` reverses this
  relationship. An integration would have to select which styling each
  stylesheet owns and check both kinds of declarations on upstream updates.
  [MDN cascade layers](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/%40layer)
- The `before` module includes language-specific typography, hyphenation,
  and fragmentation rules. The `after` module includes viewport height,
  columns, clipping, and switches carried in root-level styles. Mapping all
  those rules to the article would give them control over parts of layout
  already handled by the Tomeshelf reader. The small working adaptation
  deliberately used only the default module. [ReadiumCSS implementation details](https://readium.org/css/docs/CSS18-further_details.html)
