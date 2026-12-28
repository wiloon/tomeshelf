---
status: accepted
---

# Retain reading excerpts after catalog removal

[ADR-0021](0021-private-reading-excerpts.md) makes a reading excerpt personal to
the user and book on a private instance. Administrators can remove a book from
the shared catalog for everyone. This decision resolves #393.

## Decision

Global catalog removal retains each user's reading excerpts under the book
identity defined by [ADR-0015](0015-a-books-id-is-the-sha-256-of-its-original.md).
Readers cannot list or reopen the excerpts while the book is absent. Reimporting
the identical EPUB restores each user's access to their own excerpts, following
the reading-position lifecycle in
[ADR-0018](0018-shared-library-fresh-data-rollout.md).

Removing a book from a personal bookshelf only removes the membership. Explicit
excerpt deletion removes the saved excerpt, so a later import cannot restore it.
