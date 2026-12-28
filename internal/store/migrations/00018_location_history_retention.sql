-- +goose Up
-- Keep settings by book identity across catalog removal, like history entries.
CREATE TABLE location_history_retention (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    book_id TEXT NOT NULL,
    retain_count INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id)
);

-- +goose Down
DROP TABLE location_history_retention;
