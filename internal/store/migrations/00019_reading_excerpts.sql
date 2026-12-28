-- +goose Up
-- Book identity outlives catalog membership, so only the user is a foreign key.
CREATE TABLE reading_excerpts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    book_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    href TEXT NOT NULL,
    text TEXT NOT NULL,
    text_range TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX reading_excerpts_by_book ON reading_excerpts (user_id, book_id, id DESC);

-- +goose Down
DROP TABLE reading_excerpts;
