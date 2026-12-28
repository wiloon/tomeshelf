---
status: accepted
---

# Private Tomeshelf instances own their reading excerpts

A reader who saves a sentence needs to reread the quoted text and return to its
place in the book. A bookmark under [ADR-0020](0020-reading-location-history-and-resume-position.md)
keeps a reading position. A reading excerpt also preserves a text range and
the text it contains. This decision resolves #387.

## Decision

Private Tomeshelf instances persist the full excerpt and its range in their own
database, scoped to the signed-in user and book. The user can see and reopen the
excerpt on any device signed into that instance. Reopening is temporary navigation
and preserves the resume position, as in ADR-0020. Server-backed excerpts are a
private-instance feature. The public-instance boundary in
[ADR-0011](0011-private-and-public-instances.md) keeps book text in the browser.

ENX keeps its pinned sentences in extension storage under
[ENX ADR-081](https://github.com/wiloon/enx/blob/main/docs/architecture/adr-081-local-reading-position-and-pinned-sentences.md).
On an explicit pin from a supported private reader, ENX may also ask Tomeshelf to
save an excerpt. An additive, versioned capability under
[ADR-0006](0006-dom-contract-for-reading-extensions.md) lets the extension discover
that option. The reader resolves the range against its current ready document and
uses its own authenticated session to save it. The page bridge carries a request,
not proof of identity or authorization. Retrying the same save returns the same
record. The saved range includes an end position as well as the Locate start.

## Consequences

Each product continues to work on its own. When Tomeshelf cannot save the
excerpt, ENX retains the local pin and can report the separate result. Each
product manages deletion for its own copy. This permits independent releases
without sharing accounts, synchronizing deletions or sending pinned text to
the ENX server.
