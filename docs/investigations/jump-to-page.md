# Approximate jump-to-page investigation

Issue #299. Evaluate jumping from the estimated page indicator using the actual Navigator before choosing a navigation policy. The applicable decisions are [ADR-0010](../adr/0010-paginated-reading-with-css-columns.md), [ADR-0005](../adr/0005-reading-position-is-a-readium-locator.md), [ADR-0001](../adr/0001-render-book-text-into-the-main-document.md), [ADR-0006](../adr/0006-dom-contract-for-reading-extensions.md) and [ADR-0011](../adr/0011-private-and-public-instances.md).

## Recommendation

Proceed to an owner-reviewed design for an approximate book-wide jump using the estimates already available. Resolve the request once to a document and local ordinal. The Navigator can open that document, measure its unmarked flow, clamp the ordinal, and show the line or block starting that column using its normal marker. A jump may land on a different displayed page number, even when the local placement is accurate. Show the resulting number and explain that estimates have changed. Ask for a fresh request if layout changes while a jump is pending; the resize trial below demonstrates why silently interpreting the old number in the new layout can be misleading.

Use the existing reading-position capture after the jump has settled. Resume by Locator. The image test demonstrates that restoring the target content can show a different spread. Page numbers remain transient layout measurements. Any change to ADR-0010 navigation or ADR-0005 position semantics needs separate owner approval.

## Source and reproducibility

Base `04cf9bc72f47f58bf749dda62177e982de19b8b3`. The [prototype patch](jump-to-page-prototype.patch) is an isolated build recipe, pinned to that base (zero-context diff). It modifies PageNumbers, the spread controller, ReaderPage and the existing page-number browser spec only when explicitly applied. The patch is retained with this investigation and applied only in the disposable build. The patch exposes a temporary prompt on the existing page indicator and a browser event for the experiment harness, with diagnostics in body data attributes. It reuses the real reader and private-instance position API. Public-instance estimates and targets would be computed in the browser using the existing manifest and Navigator; the experiment adds no server endpoint or page-number persistence and the production public-instance content boundary remains in force. Public-instance import was not exercised.

From a checkout containing this investigation, use a disposable worktree and the normal build/test entry point:

```sh
prototype_patch="$(pwd)/docs/investigations/jump-to-page-prototype.patch"
git worktree add --detach ../tomeshelf-jump-299 04cf9bc72f47f58bf749dda62177e982de19b8b3
cd ../tomeshelf-jump-299
git apply --unidiff-zero "$prototype_patch"
task e2e -- page-numbers.spec.ts --workers=1
```

The tests create a fresh local private server and import the existing hand-made `reader.epub` or `image-only.epub` fixtures. To run just the experiment, append `-g 'jump prototype'`. The spec prints JSON for each request and each resume. The real page indicator is clicked for the first jump at both widths. The other requests dispatch the prototype event, including requests when the indicator is unavailable. The local server and scratch data are cleaned up by the E2E harness.

Chromium 161.0.8219.4 on Linux, Playwright 1.66.1. Initial settings from the existing page-number spec: 18px font, line height 1.6, width 38rem, default font, light theme, pages layout, auto spread, repeated lines 1, wheel turns pages enabled. Viewports are 390×800 (single) and 1280×800 (two-page). After reopening document three, switch to the other viewport, increase font to 19px, then request a jump with unavailable estimates; open document one through Contents and try again with a fresh estimate. In the in-flight test the request starts at 390×800 and the response for document two is held while resizing to 1280×800, with the font unchanged.

## Fixed reference and metrics

At submission, snapshot the estimated count vector C, with indices in reading order, and the measured-document set. The original inclusive boundaries of document i are [1 + sum(C before i), sum(C through i)]. Resolve requested page P within those boundaries to document i and local page L = P - sum(C before i). Keep that pair even if subsequent measurements replace estimates. The experiment uses one-based document numbers in the tables, zero-based indices in the JSON.

For the settled displayed range [F, T], signed distance is F - P if P < F, T - P if P > T, and 0 otherwise. Positive means the resulting spread is later. The same function applied to L and the settled local range measures local positioning error. Estimation drift is reported separately as the change in the prefix sum and the change in the target count (unmarked measured target count minus original C[i]). The global distance also depends on which side of the settled spread contains the requested number. With two pages visible, a prefix change can be absorbed by the range, so report the metrics independently. The settled count vector also includes the marker's effects. If the new book estimate is unavailable, global distance and prefix drift are undefined, while the local range can still be measured.

The Navigator first removes its previous marker by showing the document start, measures the last content column, selects the first line in the clamped target column, and shows that line through the ordinary spread-start logic. A marker can break a column early and reflow all content after it. A measured count is therefore the latest marked layout count, and even the local ordinal is relative to a layout, not an immutable anchor. Compare the unmarked count with the settled document count to see marker drift. These fixture jumps happened to have equal unmarked and settled counts; the metrics do not establish that equality for other books or repeated-line turn histories. No reference-measurement document loads occurred; the only measurement is of the destination's actual article.

## Browser results

Counts and boundaries use original request-time values. The request column is a count of additional XHTML document HTTP requests between submission and the settled spread (not assets, manifest, position saves, setup, Contents navigation or resume). Cached documents can be opened with zero HTTP requests. M lists the documents measured at submission. Δprefix and Δcount are the estimation drift defined above, and local error uses the resolved local target. A dash means unavailable or inapplicable.

| Layout | Requested | C at request; M | Doc / local | C after | Settled / total | Distance | Δprefix / Δcount | Local error | Requests | Anchor |
| --- | ---: | --- | --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| 390 | 0 | [19, 17, 1] | — | — | unavailable / rejected | — | — | — | 0 | — |
| 390 | 3 | [19, 17, 1]; 1 | 1 / 3 | [19, 17, 1] | 3 / 37 | +0 | +0 / +0 | +0 | 0 | 967 |
| 390 | 19 | [19, 17, 1]; 1 | 1 / 19 | [19, 17, 1] | 19 / 37 | +0 | +0 / +0 | +0 | 0 | 11286 |
| 390 | 20 | [19, 17, 1]; 1 | 2 / 1 | [19, 18, 1] | 20 / 38 | +0 | +0 / +1 | +0 | 1 | 0 |
| 390 | 2 | [19, 18, 1]; 1,2 | 1 / 2 | [19, 18, 1] | 2 / 38 | +0 | +0 / +0 | +0 | 0 | 279 |
| 390 | 25 | [19, 18, 1]; 1,2 | 2 / 6 | [19, 18, 1] | 25 / 38 | +0 | +0 / +0 | +0 | 0 | 3311 |
| 390 | 2 | [20, 18, 1]; 2 | 1 / 2 | [19, 18, 1] | 2 / 38 | +0 | +0 / -1 | +0 | 0 | 279 |
| 390 | 37 | [19, 17, 1]; 1 | 3 / 1 | [19, 18, 1] | 38 / 38 | +1 | +1 / +0 | +0 | 1 | 0 |
| 1280, 19px | 1 | — | — | — | unavailable / rejected | — | — | — | 0 | — |
| 1280, 19px | 3 | [18, 17, 1]; 3,1 | 1 / 3 | [18, 17, 1] | 3–4 / 36 | +0 | +0 / +0 | +0 | 0 | 881 |
| 1280 | 0 | [16, 14, 1] | — | — | unavailable / rejected | — | — | — | 0 | — |
| 1280 | 3 | [16, 14, 1]; 1 | 1 / 3 | [16, 14, 1] | 3–4 / 31 | +0 | +0 / +0 | +0 | 0 | 967 |
| 1280 | 16 | [16, 14, 1]; 1 | 1 / 16 | [16, 14, 1] | 16 / 31 | +0 | +0 / +0 | +0 | 0 | 10552 |
| 1280 | 17 | [16, 14, 1]; 1 | 2 / 1 | [16, 16, 1] | 17–18 / 33 | +0 | +0 / +2 | +0 | 1 | 0 |
| 1280 | 2 | [16, 16, 1]; 1,2 | 1 / 2 | [16, 16, 1] | 2–3 / 33 | +0 | +0 / +0 | +0 | 0 | 279 |
| 1280 | 22 | [16, 16, 1]; 1,2 | 2 / 6 | [16, 16, 1] | 22–23 / 33 | +0 | +0 / +0 | +0 | 0 | 3311 |
| 1280 | 2 | [18, 16, 1]; 2 | 1 / 2 | [16, 16, 1] | 2–3 / 33 | +0 | +0 / -2 | +0 | 0 | 279 |
| 1280 | 31 | [16, 14, 1]; 1 | 3 / 1 | [16, 15, 1] | 32 / 32 | +1 | +1 / +0 | +0 | 1 | 0 |
| 390, 19px | 1 | — | — | — | unavailable / rejected | — | — | — | 0 | — |
| 390, 19px | 3 | [21, 20, 1]; 3,1 | 1 / 3 | [21, 20, 1] | 3 / 42 | +0 | +0 / +0 | +0 | 0 | 881 |
| image 1280 | 5 | — | — | — | unavailable / rejected | — | — | — | 0 | — |
| image 1280 | 5 | [5, 16, 1]; 1,2 | 1 / 5 | [5, 16, 1] | 5 / 22 | +0 | +0 / +0 | +0 | 0 | 0 |
| 390→1280 in flight | 36 | [19, 17, 1]; 1 | 2 / 17 | [18, 16, 1] | 34 / 35 | -2 | -1 / -1 | -1 | 1 | 10906 |

### Save and resume

The harness leaves via My Bookshelf, reads the saved Locator and reopens the book from its library link. Text anchors are the Navigator spread-start keys (offsets in its text) and the Locator block and character offset. The image case reports image ordinals visible in the article instead; its text anchor of zero cannot distinguish images. Resume resets the estimate history, so the entire book estimate can change or disappear even when the same content is restored.

| Layout | Document | Saved block / character or progression | Jump anchor → restored | Restored local spread |
| --- | --- | --- | --- | --- |
| 390 | 2 | 40 / 0 | 3311 → 3311 | 6 / 18 |
| 390 | 1 | 13 / 0 | 279 → 279 | 2 / 19 |
| 390 | 3 | 1 / 0 | 0 → 0 | 1 / 1 |
| 1280, 19px | 1 | 20 / 0 | 881 → 881 | 3–4 / 18 |
| 1280 | 2 | 40 / 0 | 3311 → 3311 | 6–7 / 16 |
| 1280 | 1 | 13 / 0 | 279 → 279 | 2–3 / 16 |
| 1280 | 3 | 1 / 0 | 0 → 0 | 1 / 1 |
| 390, 19px | 1 | 20 / 0 | 881 → 881 | 3 / 21 |
| image 1280 | 1 | progression 1 | image 5 → images 4, 5 | 4–5 / 5 |
| 390→1280 in flight | 2 | 120 / 0 | 10906 → 10906 | 16 / 16 |

At 390px, the jump from the first document into the unmeasured second document increased its estimate from 17 to 18. At 1280px it increased from 14 to 16. The first page of the second document still matched the request because the prefix stayed measured. After resume from document one, jumping directly to the last document changed the estimated prefix by +1 at both widths, despite zero local positioning error. When resizing while document two loaded, the fixed target of local 17 was clamped to 16, with prefix drift -1 and local error -1. The displayed page 34 was two pages earlier than the requested 36.

For the image fixture no estimate was available on opening the image-only document. Reading into document two supplied the ratio; a jump back to page 5 then showed only image 5. Resume used progression 1 and showed images 4 and 5. This is a limitation of progression-based restoration in text-free documents, even though the requested image remains visible. A jump should save the actual arrived Locator and report an approximate page, not promise to reproduce a page number later.

## Alternatives and limitations

| Approach | Benefits | Costs and limitations |
| --- | --- | --- |
| Current measured document only | No document requests; local ordinal can be measured from current column flow | Book-wide number can still drift as prefix estimates change; cannot jump beyond the current document |
| Previously measured documents | A cached target may need no HTTP requests; use the same local placement | Counts are invalidated by layout changes, and the measured count may include the old marker |
| Snapshot all estimated boundaries and open only the resolved document (experiment) | At most one additional document request in the trials; local placement works with unmeasured targets | Destination and local ordinal can differ from a fully measured book; estimate drift and clamping are visible |
| Scale local ordinal by the newly measured target count or map to progression | Can reuse the existing progression fallback; may help a jump near an estimated document end | Changes the resolved local target, and the scroll range depends on spread width and the marker; image resume illustrates the ambiguity. Would need a separate comparison against the fixed local reference |
| Measure all intervening documents, then resolve globally | Better estimate of boundaries for one layout | Additional document loads and layouts, potentially the entire book, conflicting with ADR-0010's no-extra-document measurement policy. A layout change can invalidate the work |

The experiment covers two widths, two fixtures, one browser, and a small set of ordinal targets. It does not establish a distribution of error across long books, late image/font loads, other browsers, arbitrary book structures or repeated-line turn histories. No prefetch strategy or proportional-placement variant was benchmarked. The temporary prompt is a way to drive the experiment, not a proposed final dialog. The event and diagnostic state are experimental only.

## Draft implementation issue for owner review

**Change:** Add an approximate jump control from the estimated page indicator in pages layout. Use a labelled button showing the range and total, opening a keyboard-accessible dialog with an integer input labelled “Estimated page” and the current valid range. Focus the input, submit with Enter, cancel with Escape and return focus to the trigger. Provide a visible, associated validation error for empty, non-integer or out-of-range submissions. While loading, disable further submission, indicate progress and allow cancellation. If estimates disappear, explain their unavailability and offer Contents navigation. If the layout or estimate changes before submission, refresh the range and require confirmation of the new target. If it changes during navigation, ask for a new request when the destination is ready. Show the settled range and a polite status announcement when it differs from the original request. Save the actual settled reading position through the ordinary position queue. Decide the handling of clicked characters and image-only restoration with the owner before implementation.

**Acceptance draft:** Reuse page-numbers.spec.ts and both fixtures. Assert integer validation, escape/focus restoration, no action in scroll mode or unavailable estimate, boundary and cross-document targets, no additional measurement requests, the fixed-reference signed error reporting, cancellation on layout changes, and actual save/resume content anchors at single and double spreads. Exercise the private and public browser Streamers and existing contract/position/pages suites. Public-instance book content and estimates remain browser-local. Approve any navigation or position semantics that change an ADR in a separate decision issue first.

## Verification scope

The built prototype passed all 17 tests in page-numbers.spec.ts (13 existing plus 4 experiment cases). Type checking passed. Before the prototype was applied, both text jump tests failed waiting for the result (undefined); the initial image trial also revealed the expected absent estimate. The prototype's image scenario was revised to measure the text document through ordinary turns and retry. No deployment, cross-browser matrix, ENX extension run, full CI, or production public-instance import was performed. The patch is stored under investigation documentation, so none of its source or tests enter the normal application build.
