-- +goose Up
CREATE TABLE catalog_books (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 64 AND id NOT GLOB '*[^0-9a-f]*'),
    title TEXT NOT NULL,
    authors TEXT NOT NULL
);

CREATE TABLE bookshelf_memberships (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    id TEXT NOT NULL REFERENCES catalog_books (id) ON DELETE CASCADE,
    imported_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX bookshelf_memberships_book ON bookshelf_memberships (id);

-- Preserve rows when opening older databases; the supported rollout uses fresh data.
INSERT INTO catalog_books (id, title, authors)
SELECT id, title, authors FROM books WHERE TRUE ORDER BY user_id
ON CONFLICT (id) DO NOTHING;
INSERT INTO bookshelf_memberships (user_id, id, imported_at)
SELECT user_id, id, imported_at FROM books;
DROP TABLE books;

-- +goose Down
-- The supported shared-library rollout starts with fresh data.
