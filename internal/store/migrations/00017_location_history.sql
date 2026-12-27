-- +goose Up
-- Book identity survives catalog removal, just as it does for resume positions.
CREATE TABLE location_history (
    write_order INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    book_id TEXT NOT NULL,
    locator TEXT NOT NULL,
    source TEXT NOT NULL,
    accepted_at INTEGER NOT NULL
);
CREATE INDEX location_history_by_book ON location_history (user_id, book_id, write_order);

CREATE TABLE location_history_tabs (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    book_id TEXT NOT NULL,
    tab_id TEXT NOT NULL,
    highest_sequence INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id, tab_id)
);

-- +goose Down
DROP TABLE location_history_tabs;
DROP TABLE location_history;
