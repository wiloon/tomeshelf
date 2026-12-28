-- +goose Up
-- Bookmarks survive catalog removal, so the book ID has no foreign key.
CREATE TABLE bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    book_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    locator TEXT NOT NULL,
    UNIQUE (user_id, book_id, request_id)
);
CREATE INDEX bookmarks_by_book ON bookmarks (user_id, book_id, id);

-- +goose Down
DROP TABLE bookmarks;
