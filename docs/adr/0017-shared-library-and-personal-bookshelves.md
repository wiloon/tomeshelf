---
status: superseded by ADR-0018
---

# A shared library and personal bookshelves on a private instance

A private instance serves a trusted household (ADR-0009, ADR-0011). Household members want to discover each other's books and each choose the books they keep on their own bookshelf. The earlier per-user library associates availability with import ownership and requires each reader to import the same book to read it. The owner raised this household requirement in #17 and authorized the decision in #222.

On a private instance, the library is the shared catalog of books available to authenticated users. Every imported book joins the shared library by default, regardless of who imported it. A bookshelf is a user's personal selection of library books. Importing a book adds it to the importing user's bookshelf; any authenticated user may browse, open and read library books, and add or remove them from their own bookshelf. Removing a book from a bookshelf changes only that membership. A library book remains available even when no bookshelf contains it.

The administrator manages local accounts (ADR-0009) and may remove a book from the shared library for everyone. Ordinary users may import and manage their own bookshelf memberships. Global removal removes the book's availability and bookshelf memberships and releases the stored original and derived cache under ADR-0007's commit and locking rules; each user's reading position is retained for a later import of the same original. Reading positions remain keyed by user and SHA-256 book ID (ADR-0005, ADR-0015), and settings, resume state and activity remain personal. Book identity, the DOM contract (ADR-0006), sanitization (ADR-0004), and the public instance's browser-only book content boundary (ADR-0011) apply as before.

Existing private-instance imports join the shared library on migration, with each existing user's library entries becoming their personal bookshelf memberships. Resolve duplicate book metadata deterministically by content ID; preserve original files, users, settings and positions. Each rollout increment remains compatible with the previous deployed interface and database during the migration, with legacy references protected until the old release can safely be retired. This ADR takes over library membership and removal semantics from ADR-0007 and ADR-0015; those ADRs continue to own stored-original integrity and book identity respectively.

Default sharing and personal organization meet the household need with a single instance-wide library. An optional private import is a separately prioritized future extension; its authorization and duplicate-file behavior will be decided before implementation. Public instances keep each user's books in their own browser.
