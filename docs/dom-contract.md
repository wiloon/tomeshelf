# The DOM contract for reading extensions

This page is for authors of browser extensions, such as word-lookup tools, that read the book text on Tomeshelf's reading pages. It describes the markup Tomeshelf promises on those pages. The decision behind it is ADR-0006 (`docs/adr/0006-dom-contract-for-reading-extensions.md`).

Every Tomeshelf instance is self-hosted on its own domain, so match the markup below, not URLs. URL paths are not part of the contract.

## What a reading page carries

A reading page shows one document of a book: one XHTML file in the book's reading order.

- **`<meta name="generator" content="tomeshelf <version>">`** in the `head`. It marks the page as a Tomeshelf reading page. The version is free text without spaces (a release tag, a commit, or `dev`), so match the `tomeshelf ` prefix rather than a version.
- **`<meta name="tomeshelf:book" content="<book id>">`** in the `head`. The book id is an opaque string, the same on every document of a book and different for every other book in the same instance. An id never names a different book: a book deleted and imported again from the same file keeps its id, so it is the same book. Use it to treat the documents of a book as one book.
- **`<meta name="tomeshelf:restores-position" content="true">`** in the `head`. It declares that Tomeshelf itself reopens a book at its reading position (ADR-0005), so an extension that also tracks reading positions should not offer its own "continue reading" jump on these pages.
- **One `<article id="tomeshelf-content">`** that holds the document's text. It is in the page's main DOM: no iframe and no shadow root holds the text (ADR-0001). When ready, it carries `data-tomeshelf-document="<n>"` (the one-based reading-order index) and `data-tomeshelf-render="<number>"`.
- **`data-tomeshelf-block="<n>"`** on each block. Blocks are the `p`, `h1` to `h6` and `li` elements inside the article. They are numbered per document, from 1, in document order (pre-order, so an `li` comes before a `p` nested in it).

Only Tomeshelf writes this markup. A book's own `data-tomeshelf-*` attributes, `id="tomeshelf-content"` and `meta` elements are removed before the document is shown, so a book cannot forge any of it.

## Moving between documents

Tomeshelf is a single-page app. When the reader moves to another document, the page does not reload:

- The article's content is replaced by the new document, and its blocks are numbered again from 1. Look the article up by its id after a move rather than keeping a reference to it.
- The meta tags stay correct: `tomeshelf:book` keeps the book's id within a book and changes when another book is opened; `tomeshelf:restores-position` stays present on every reading page.
- Pages that are not reading pages, such as the library, carry none of these meta tags.

Watch the page (for example with a `MutationObserver`) to notice a move.

## Pages and scrolling

A reader can show a document as one scroll or as pages (ADR-0010). In the pages layout the article itself scrolls horizontally, one spread of one or two pages at a time, and the window does not scroll. Text on other pages is in the DOM but outside the article's visible box.

- To bring an element into view, call `element.scrollIntoView()`. It works in both layouts; Tomeshelf then aligns the article to the spread holding it.
- The article may contain one empty `<span data-tomeshelf-page-start>`, placed where the visible spread starts, and the text node at that point may be split in two. They move whenever the reader turns a spread. The element holds no text and is not a block, so `textContent` and block numbers are unchanged; don't keep references to text nodes across turns.
- To tell whether text is visible, compare its box with the article's box (`getBoundingClientRect()`), not with the window.
- In the pages layout Tomeshelf draws a reading mark, an arrow beside the line the reader last clicked or selected, outside the article. It holds no book text, is hidden from assistive technology and takes no pointer events, so it never changes the article's text or block numbers. Its markup is not part of the contract.

The layout is not part of the contract: do not depend on the article's CSS.

## Stability

Each item above is a public API. Changing any of them (renaming, removing or moving a tag or attribute, changing what counts as a block or how blocks are numbered, or moving the text out of the main DOM) is a breaking change for extensions. Playwright contract tests in `web/e2e/contract.spec.ts` pin every item.

## Extension Locate, version 1

The ready article advertises `data-tomeshelf-locate="1"` and
`data-tomeshelf-render="<number>"`. The render number is opaque and changes
whenever the reader replaces or places the article's content, including
same-document address changes, or changes the account eligible to save
excerpts. Read it from the live article and convert it
to a number. With no supported capability, use ordinary `scrollIntoView()`.
With the capability present, wait for acknowledgement before revealing text.

1. Add a listener for `tomeshelf:locate-ack` to the live article. Dispatch a
   `CustomEvent("tomeshelf:locate-begin", { detail: { requestId, render } })`
   directly on that article. Use a fresh nonempty string for `requestId`.
2. The reader replies synchronously on the same article. The acknowledgement
   detail is `{ requestId, bookId, document, render, token }`. Match the request
   ID and render. The book ID matches the book meta tag, `document` is the
   one-based reading-order index, and `token` is an opaque reader-issued
   number scoped to this transaction. Only one request can be active. If
   there is no acknowledgement, the reader may still be loading its position
   or handling another move. Retry with a fresh request ID while the render
   is still current.
3. Reveal the target. After the reveal has stopped scrolling, dispatch
   `tomeshelf:locate-complete` with `detail: { ...ack, block, offset }` on the
   same article. `block` is the numeric block number and `offset` is an
   integer UTF-16 offset into that block's `textContent`, from 0 inclusive
   to its length exclusive. Point to the first character of the sentence.
   The reader finishes any pending pages alignment and marks that character's
   line, even on the same spread. In scroll layout it captures the settled
   visible character. A distinct arrival enters temporary navigation and
   preserves the resume position.
4. If reveal fails, stop any ongoing reveal and dispatch
   `tomeshelf:locate-cancel` with the acknowledgement as its detail. A matched
   cancel, invalid coordinate or 5-second timeout restores the departure
   without adding history. A finish with a mismatched acknowledgement is
   ignored. Reader navigation invalidates the request, so late events can
   neither commit nor roll back the reader's new position.

The events are local DOM messages. Tomeshelf owns the reading mark, position
and history; an extension should leave those to the reader.

## Extension excerpt save, version 1

A ready article advertises `data-tomeshelf-excerpt-save="1"` when the signed-in
account can use the private excerpt API (ADR-0021). Save leaves the address,
scroll or spread, reading mark and resume position as they were.

Listen for `tomeshelf:excerpt-save-ack` on the live article, then dispatch
`tomeshelf:excerpt-save` directly on that article as a non-bubbling
`CustomEvent` with the following detail.

```js
{
  requestId, idempotencyKey, bookId, document, render,
  range: { start: { block, offset }, end: { block, offset } }
}
```

- Read `bookId` from the book meta tag and take `document` and `render` as
  numbers from the ready article in the same page load. Tomeshelf derives
  the document href and excerpt text and binds the API call to its current
  account using its own session. The bridge carries no account or credentials.
- Use a fresh `requestId` for each attempt and a unique `idempotencyKey` per
  save. Both are nonempty strings of at most 128 UTF-16 code units.
- Use positive safe integers for block numbers and nonnegative safe integers
  for UTF-16 offsets into each block's `textContent`. The start is inclusive.
  The end is exclusive and may equal the end block's text length. The start
  must precede the end both in block/offset order and in the DOM, including
  for nested blocks. The reader sends the exact nonempty range text, subject
  to the API's 64 KiB limit for the encoded request.

The acknowledgement detail is `{ requestId, status, id? }` on the same
article. Match the request ID. On `saved`, `id` is the numeric excerpt ID.
Other statuses are `stale` for a mismatched book, document or render,
`invalid` for invalid range, key or request size, `conflict` for an
idempotency key already used with different content (HTTP 409),
`unauthorized` for a missing or mismatched session, `unavailable` for a
missing book or route, and `failed` for transport and other server failures.
Allow for a missing acknowledgement if the capability is absent, the event
did not reach the live article directly or the request ID is invalid.

Retry with the original account, book, document, render, key and range, and
a fresh request ID. An identical retry returns the original ID, including
when the first response was lost. Discard an outstanding retry when the
account, book, document, render or page load changes.
