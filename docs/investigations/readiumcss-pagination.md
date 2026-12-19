# Scoped ReadiumCSS pagination investigation

Issue #219, base Tomeshelf commit `5234145`. The owner excluded vertical writing and asked that optional typography features be tracked at P3 (#248). This experiment covers horizontal reading. The existing production pagination remains the implementation under [ADR-0010](../adr/0010-paginated-reading-with-css-columns.md), with [ADR-0005](../adr/0005-reading-position-is-a-readium-locator.md), [ADR-0006](../adr/0006-dom-contract-for-reading-extensions.md) and [ADR-0016](../adr/0016-adopt-scoped-readiumcss.md).

## Recommendation

Retain the current pagination. ReadiumCSS provides browser multicolumn styling. Tomeshelf already uses browser multicolumn styling and supplies the spread geometry and navigation. The compatible upstream declarations reproduce that geometry, and the investigation found no measurable advantage to adding an extra adapter and explicitly supplying the column count.

The upstream clipping policy is incompatible with the scroll container and extension navigation. Tomeshelf's spread-start marker, repeated lines, turn history, position restoration, nested scroll handling and estimated page count still require its Navigator. The CSS module supplies no replacement for those algorithms. No ADR supersession or production migration is warranted by these results.

## Source and variants

- Pinned upstream [ReadiumCSS-after.css v2.0.5](https://github.com/readium/css/blob/v2.0.5/css/dist/ReadiumCSS-after.css), SHA-256 `b5bccc8213e16211cf1303469925c6feebc0e1eecb0c5d0bedb6a29000614f4f`. The root layout uses `--RS__colWidth`, `--RS__colCount`, `--RS__colGap`, CSS columns and a viewport-sized root. Its overflow rules use `overflow: clip` when supported. The scroll-mode flag disables columns and resets root viewport dimensions. Applying these document-level rules globally would also affect the app.
- Baseline: unmodified reader on the base commit. Candidate: [throwaway prototype at 91716da](https://github.com/wiloon/tomeshelf/tree/91716da58f2a1e5cb90bfeb01254b5968b37a0cb). The candidate maps the upstream column declarations to the existing article, feeds the column width/count/gap from the same spread metrics, and keeps the existing flex height, hidden scroll container, scrolling mode, semantic overrides and all navigation and Locator logic. Its only reader code changes are the scoped column declarations and count variable. The experiment is a separate build, not a persisted setting.
- The prototype branch also contains the standalone geometry probe, the timing probe, and the temporary ENX resume check. It is reproducible with the repository's normal build and browser tooling. No original publication text was sent to an external service.

## Isolated browser geometry

In Chromium 160.0.8195.19 on macOS, the standalone probe extracted the body of four existing repository EPUB fixture documents from `reader.epub` and `semantics.epub`. It used a minimal article with a 600px page height, 24px gap, and widths 343px (one page at 375px) and 608px (two pages at 1280px). No publisher stylesheet was loaded. This isolation probe checks text geometry, not image loading, full reader styling or navigation.

| Document | 375px text rectangles / scroll width | 1280px text rectangles / scroll width |
| --- | ---: | ---: |
| reader/one | 363 / 8417px | 250 / 10720px |
| semantics/poetry | 26 / 1077px | 22 / 1872px |
| semantics/common | 286 / 5481px | 164 / 5664px |
| semantics/long | 418 / 8050px | 210 / 8192px |

All eight combinations had identical rounded range rectangles, identical textContent and identical positive scroll distances for the baseline and adapted columns (367px or 632px for a single column step). Removing the columns gave the expected vertical scrolling geometry; the minimal common-content sample still had wide content at 375px, which the full reader handles using its semantic overflow rules.

In the isolated upstream clipping variant, setting scrollLeft and calling scrollIntoView yielded horizontal offset zero in every combination. For reader/one the baseline last-block jump moved to 8074px and 9480px. Clipping prevented both. The horizontal RTL variant likewise rejected positive scrollLeft and the same jump moved to -8074px and -9480px. The current `spread-layout.ts` column calculation and `pages-controller.ts` progression assume positive left-relative offsets; an article-wide RTL switch therefore needs its own geometry design. Embedded RTL runs do not imply RTL page progression. Vertical writing is outside scope.

## Built reader regression

Built both binaries using the pinned Tomeshelf lockfile. Playwright 1.66.1 was installed; its matching Chromium 161 download was slow and cancelled after beginning. The first standard E2E invocation failed because the required browser executable was absent. Both builds were then tested with the same already installed Chromium 160.0.8195.19 (temporary explicit executable path, excluded from the prototype commit).

| Check | Baseline | Scoped columns |
| --- | ---: | ---: |
| `contract`, `pages`, `position`, `reading-mark`, `readiumcss`, `reader`, `page-numbers` E2E specs | 171 passed | 171 passed |
| Real pinned ENX offline smoke, including proxy guard | 3 passed | 3 passed |
| Additional ENX + Tomeshelf restore checks at 375px and 1280px | 2 passed | 2 passed |
| Alternating forward/back performance probe at 375px and 1280px | 2 passed | 2 passed |

The built-reader specs cover imported fixtures, single/double spreads, scroll layout, page turns by wheel/keyboard/native touch, nested tables, text selection at page edges, spread-start anchors, repeated lines, page-boundary images and poetry, typography settings and fonts, theme, fragment navigation, saved positions and main-document DOM/numbering. No runtime layout regression was observed in those checks. The isolated clip failure is a concrete reason to retain the hidden horizontal scroll container. The full reader's existing extension scrollIntoView test passed in both variants, including persistence of the move.

ENX was rebuilt in a clean clone at `b779a4e5a0c88105b0166bd0839f587aa379b726` (`git describe --tags --long --match 'chrome-v*'` printed `chrome-v0.7.0-596-gb779a4e5`; version script and manifest printed `0.7.0.596`). Its real Chromium content loader, learning mode, underline ranges, word lookup, anchored popup and keyboard dismissal passed in both reading layouts through turns and setting reflow at the existing 1000px smoke viewport. The fixture's offline proxy/worker request guard passed, with no unexpected traffic. The pinned ENX intentionally suppresses its own resume prompt on Tomeshelf (ENX ADR-088 Decision 5, `readingPositionResume.ts` and `content.tsx`), because the reader owns the position. A fixture returning an ENX saved position verified the absence of that prompt and real visible ENX underlines after reopening a Tomeshelf spread at 375px and 1280px. This checks the actual Tomeshelf resume interaction, alongside the browser contract for programmatic jumps; there is no ENX resume jump button to click on this reader.

### Performance

The extra built-reader probe measured 20 alternating keyboard turns at each viewport in imported `reader.epub`, with width 28rem and 20px font size, timing from the key event through two animation frames. The probe asserted movement on every turn.

| Width | Baseline median / p95 | Scoped median / p95 |
| --- | ---: | ---: |
| 375px | 33.1 / 33.9ms | 33.2 / 33.9ms |
| 1280px | 33.3 / 34.0ms | 33.1 / 33.9ms |

The result is bounded by frame cadence and uses warm turns in one document on one machine. It shows no material regression in this sample; it cannot establish a broad performance gain or long-book latency. The isolated range scan was below 1.1ms in all samples and was subject to warm-layout bias.

## Future work and parity gates

The compatible column declarations add no capability over the existing four CSS column properties and metrics. Keep using the existing implementation. Continue the optional typography backlog (#248) independently. No vertical-writing ticket is needed. If horizontal RTL document progression becomes a product requirement, the smallest next experiment is one existing article with normalized signed scroll coordinates, a direction-aware line/column mapping and explicitly marked RTL fixtures. Require forward/back reachability in reading order, unchanged text and block identifiers, correct fragment and Locator restoration, repeated-line and reading-mark parity at both widths, and the real ENX offline gate. Track that candidate in #248 and scope it before dispatch. A decision changing the ADR-0010 semantics would require an ADR supersession after parity is demonstrated.

No production CSS, code, persistence or release changed in this investigation. No full CI, cross-browser matrix, public-instance browser import, real personal book, or deployment was exercised. The public instance content boundary remains a constraint on subsequent production work.
