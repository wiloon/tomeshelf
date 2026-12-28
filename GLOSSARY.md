# Tomeshelf

A reader for EPUB books, self-hosted or public, built so that word-lookup extensions such as ENX can work on the book text.

## Library

**Book**:
One EPUB publication imported into the library, identified by the content of its original file.
_Avoid_: Ebook file, title, publication (except when quoting Readium)

**Library**:
The books available to read: the household's shared catalog on a private instance ([ADR-0018](docs/adr/0018-shared-library-fresh-data-rollout.md)), and the books imported into the user's own browser on a public instance.
_Avoid_: Collection, shelf

**Bookshelf**:
A user's personal selection of books from the library ([ADR-0018](docs/adr/0018-shared-library-fresh-data-rollout.md)).
_Avoid_: Personal library

**Import**:
Adding a book to the library from an EPUB file the user supplies, from their computer or their cloud drive.
_Avoid_: Upload (the transport, not the act), ingest

**Cloud drive**:
The user's own file storage at a provider such as Google Drive or OneDrive, which a public instance's browser app reads books from on the user's behalf.
_Avoid_: Cloud storage, netdisk, sync

## Instances

**Private instance**:
A Tomeshelf instance for one household or person, which keeps imported books on its own server.
_Avoid_: HomeLab mode, self-hosted mode

**Public instance**:
A Tomeshelf instance open to anyone, whose server never receives a book's content; each user's books stay in their own browser.
_Avoid_: Cloud mode, SaaS, online mode

## Reading

**Document**:
One XHTML file in a book's reading order, shown at its own address.
_Avoid_: Chapter (a document may hold several chapters, or part of one), page, spine item

**Layout**:
How the reader arranges a document on screen: as pages, or as one continuous scroll.
_Avoid_: Mode, view

**Page**:
One column of a document's text in the pages layout, as tall as the window allows.
_Avoid_: Screen, column; never a synonym for document

**Page number**:
A page's estimated place among all the book's pages in the current pages layout; it changes when the layout changes.
_Avoid_: Location, position

**Spread**:
The one or two pages shown at the same time.
_Avoid_: Screen, view, two-page view

**Spread start**:
The first line of a spread's first page, a line of text or a block such as a picture; it stays first when the window or a reading setting changes.
_Avoid_: Anchor (ADR-0005's anchored character is one character), top line

**Repeated lines**:
The last lines of one spread that a turn shows again at the start of the next.
_Avoid_: Overlap, carry-over

**Table of contents entry**:
A named point in a book that the user can jump to; it points into a document, not necessarily at its start.
_Avoid_: Chapter link

**Block**:
A block-level piece of a document's text (a paragraph, heading or list item) that Tomeshelf numbers so it can be found again.
_Avoid_: Paragraph (too narrow), node

**Reading position**:
A precise location in a book, represented by a Locator ([ADR-0020](docs/adr/0020-reading-location-history-and-resume-position.md)).
_Avoid_: Progress (a percentage only)

**Resume position**:
The durable continuation point for normal reading, kept per user and book.

**Viewing position**:
The current tab's reading position, which may differ from the resume position during temporary navigation.

**Temporary navigation**:
Exploring locations without changing the resume position.

**Location history**:
A bounded chronological record of distinct user navigation points in a book.

**Bookmark**:
An explicitly retained reading position whose lifetime is independent of location history.

**Reading excerpt**:
An explicitly saved passage and its range in a book ([ADR-0021](docs/adr/0021-private-reading-excerpts.md)).

**Reading mark**:
The arrow in the margin beside the viewing position's marked line or the spread start. Its appearance indicates normal reading or temporary navigation.
_Avoid_: Bookmark, cursor, caret

**Locator**:
The record that describes a reading position in several redundant ways, so it survives when one way fails.
_Avoid_: CFI, anchor

## Architecture

**Streamer**:
The part that understands the EPUB package and hands out the book's description and its files: on the server in a private instance, in the user's browser in a public instance.
_Avoid_: Parser, backend

**Navigator**:
The browser part that turns a document into readable page content and keeps track of the reading position.
_Avoid_: Renderer, viewer

**DOM contract**:
The promises Tomeshelf's reading pages make about their markup, so that a browser extension can recognise them and find the book text.
_Avoid_: ENX API, integration
