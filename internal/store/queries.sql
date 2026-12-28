-- name: CountUsers :one
SELECT count(*) FROM users;

-- name: InsertFirstUser :one
INSERT INTO users (username, password_hash)
SELECT CAST(sqlc.arg(username) AS TEXT), CAST(sqlc.arg(password_hash) AS TEXT)
WHERE NOT EXISTS (SELECT 1 FROM users)
RETURNING id;

-- name: GetUserByUsername :one
SELECT id, password_hash FROM users WHERE username = ?;

-- name: InsertSession :exec
INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?);

-- name: InsertSessionIfPasswordHash :execrows
INSERT INTO sessions (token_hash, user_id, expires_at)
SELECT CAST(sqlc.arg(token_hash) AS BLOB), id, CAST(sqlc.arg(expires_at) AS INTEGER)
FROM users
WHERE id = sqlc.arg(user_id) AND password_hash = sqlc.arg(password_hash) AND enabled = TRUE;

-- name: GetSessionUsername :one
SELECT users.username
FROM sessions JOIN users ON users.id = sessions.user_id
WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.enabled = TRUE;

-- name: DeleteSession :exec
DELETE FROM sessions WHERE token_hash = ?;

-- name: UpdatePasswordHash :one
UPDATE users SET password_hash = ? WHERE username = ?
RETURNING id;

-- name: DeleteUserSessions :exec
DELETE FROM sessions WHERE user_id = ?;

-- name: InsertCatalogBook :exec
INSERT INTO catalog_books (id, title, authors) VALUES (?, ?, ?)
ON CONFLICT (id) DO NOTHING;

-- name: InsertBook :one
INSERT INTO bookshelf_memberships (user_id, id, imported_at)
VALUES ((SELECT id FROM users WHERE username = sqlc.arg(username)), sqlc.arg(id), sqlc.arg(imported_at))
ON CONFLICT (user_id, id) DO NOTHING
RETURNING id;

-- name: ListBooks :many
SELECT bookshelf_memberships.id, catalog_books.title, catalog_books.authors
FROM bookshelf_memberships JOIN users ON users.id = bookshelf_memberships.user_id
JOIN catalog_books ON catalog_books.id = bookshelf_memberships.id
WHERE users.username = ?
ORDER BY catalog_books.title COLLATE NOCASE, bookshelf_memberships.id;

-- name: ListCatalogBooks :many
SELECT catalog_books.id, catalog_books.title, catalog_books.authors, bookshelf_memberships.imported_at, reading_positions.total_progression, reading_positions.saved_at
FROM catalog_books
LEFT JOIN users ON users.username = ?
LEFT JOIN bookshelf_memberships ON bookshelf_memberships.id = catalog_books.id AND bookshelf_memberships.user_id = users.id
LEFT JOIN reading_positions ON reading_positions.book_id = catalog_books.id AND reading_positions.user_id = users.id
ORDER BY catalog_books.id;

-- name: GetBook :one
SELECT bookshelf_memberships.id, catalog_books.title, catalog_books.authors, bookshelf_memberships.imported_at
FROM bookshelf_memberships JOIN users ON users.id = bookshelf_memberships.user_id
JOIN catalog_books ON catalog_books.id = bookshelf_memberships.id
WHERE users.username = sqlc.arg(username) AND bookshelf_memberships.id = sqlc.arg(id);

-- name: DeleteBook :one
DELETE FROM bookshelf_memberships
WHERE bookshelf_memberships.id = sqlc.arg(id) AND bookshelf_memberships.user_id = (SELECT users.id FROM users WHERE users.username = sqlc.arg(username))
RETURNING user_id;

-- name: BookFileNamed :one
SELECT EXISTS (SELECT 1 FROM catalog_books WHERE id = ?);

-- name: DeleteCatalogBook :execrows
DELETE FROM catalog_books WHERE id = ?;

-- name: GetReadingSettings :one
SELECT reading_settings.font_size, reading_settings.line_height, reading_settings.width, reading_settings.theme, reading_settings.layout, reading_settings.font, reading_settings.wheel_turns_pages, reading_settings.repeated_lines, reading_settings.spread, reading_settings.theme_preference
FROM reading_settings JOIN users ON users.id = reading_settings.user_id
WHERE users.username = ?;

-- name: PutReadingSettings :execrows
INSERT INTO reading_settings (user_id, font_size, line_height, width, theme, layout, font, wheel_turns_pages, repeated_lines, spread)
SELECT id, sqlc.arg(font_size), sqlc.arg(line_height), sqlc.arg(width), sqlc.arg(theme), sqlc.arg(layout), sqlc.arg(font), sqlc.arg(wheel_turns_pages), sqlc.arg(repeated_lines), sqlc.arg(spread)
FROM users WHERE username = sqlc.arg(username)
ON CONFLICT (user_id) DO UPDATE SET
    font_size = excluded.font_size,
    line_height = excluded.line_height,
    width = excluded.width,
    theme = excluded.theme,
    layout = excluded.layout,
    font = excluded.font,
    wheel_turns_pages = excluded.wheel_turns_pages,
    repeated_lines = excluded.repeated_lines,
    spread = excluded.spread;

-- name: PutThemePreference :exec
UPDATE reading_settings SET theme_preference = sqlc.arg(theme_preference)
WHERE user_id = (SELECT id FROM users WHERE username = sqlc.arg(username));

-- name: GetAvailableBookForUser :one
SELECT catalog_books.id FROM users CROSS JOIN catalog_books
WHERE users.username = sqlc.arg(username) AND catalog_books.id = sqlc.arg(book_id);

-- name: InsertLocationHistory :exec
INSERT INTO location_history (user_id, book_id, locator, source, accepted_at)
SELECT id, sqlc.arg(book_id), sqlc.arg(locator), sqlc.arg(source), sqlc.arg(accepted_at)
FROM users WHERE username = sqlc.arg(username);

-- name: AdvanceLocationHistorySequence :execrows
INSERT INTO location_history_tabs (user_id, book_id, tab_id, highest_sequence)
SELECT id, sqlc.arg(book_id), sqlc.arg(tab_id), sqlc.arg(sequence)
FROM users WHERE username = sqlc.arg(username)
ON CONFLICT (user_id, book_id, tab_id) DO UPDATE SET
    highest_sequence = excluded.highest_sequence
WHERE excluded.highest_sequence > location_history_tabs.highest_sequence;

-- name: ListLocationHistory :many
SELECT write_order, locator, source, accepted_at
FROM location_history
WHERE user_id = (SELECT id FROM users WHERE username = sqlc.arg(username))
  AND book_id = sqlc.arg(book_id)
ORDER BY write_order DESC
LIMIT sqlc.arg(max_entries);

-- name: PruneLocationHistory :exec
DELETE FROM location_history WHERE write_order IN (
    SELECT entry.write_order FROM location_history AS entry
    WHERE entry.user_id = (SELECT id FROM users WHERE username = sqlc.arg(username))
      AND entry.book_id = sqlc.arg(book_id)
    ORDER BY entry.write_order DESC
    LIMIT -1 OFFSET sqlc.arg(retain_count)
);

-- name: GetLocationHistoryRetention :one
SELECT retain_count FROM location_history_retention
WHERE user_id = (SELECT id FROM users WHERE username = sqlc.arg(username))
  AND book_id = sqlc.arg(book_id);

-- name: PutLocationHistoryRetention :exec
INSERT INTO location_history_retention (user_id, book_id, retain_count)
SELECT id, sqlc.arg(book_id), sqlc.arg(retain_count)
FROM users WHERE username = sqlc.arg(username)
ON CONFLICT (user_id, book_id) DO UPDATE SET retain_count = excluded.retain_count;

-- name: GetReadingPosition :one
SELECT reading_positions.href, reading_positions.progression, reading_positions.total_progression,
       reading_positions.css_selector, reading_positions.character_offset,
       reading_positions.text_before, reading_positions.text_highlight, reading_positions.text_after,
       reading_positions.clicked_css_selector, reading_positions.clicked_character_offset,
       reading_positions.clicked_text_before, reading_positions.clicked_text_highlight, reading_positions.clicked_text_after
FROM reading_positions
JOIN users ON users.id = reading_positions.user_id
JOIN catalog_books ON catalog_books.id = reading_positions.book_id
WHERE users.username = sqlc.arg(username) AND reading_positions.book_id = sqlc.arg(book_id);

-- name: UpsertReadingPosition :execrows
INSERT INTO reading_positions (
    user_id, book_id, href, progression, total_progression,
    css_selector, character_offset, text_before, text_highlight, text_after,
    clicked_css_selector, clicked_character_offset,
    clicked_text_before, clicked_text_highlight, clicked_text_after, saved_at
)
SELECT users.id, catalog_books.id, sqlc.arg(href), sqlc.arg(progression), sqlc.arg(total_progression),
       sqlc.arg(css_selector), sqlc.arg(character_offset),
       sqlc.arg(text_before), sqlc.arg(text_highlight), sqlc.arg(text_after),
       sqlc.arg(clicked_css_selector), sqlc.arg(clicked_character_offset),
       sqlc.arg(clicked_text_before), sqlc.arg(clicked_text_highlight), sqlc.arg(clicked_text_after),
       sqlc.arg(saved_at)
FROM users CROSS JOIN catalog_books
WHERE users.username = sqlc.arg(username) AND catalog_books.id = sqlc.arg(book_id)
ON CONFLICT (user_id, book_id) DO UPDATE SET
    href = excluded.href,
    progression = excluded.progression,
    total_progression = excluded.total_progression,
    css_selector = excluded.css_selector,
    character_offset = excluded.character_offset,
    text_before = excluded.text_before,
    text_highlight = excluded.text_highlight,
    text_after = excluded.text_after,
    clicked_css_selector = excluded.clicked_css_selector,
    clicked_character_offset = excluded.clicked_character_offset,
    clicked_text_before = excluded.clicked_text_before,
    clicked_text_highlight = excluded.clicked_text_highlight,
    clicked_text_after = excluded.clicked_text_after,
    saved_at = excluded.saved_at;

-- name: GetTabHighestSequence :one
SELECT reading_position_tabs.highest_sequence
FROM reading_position_tabs
JOIN users ON users.id = reading_position_tabs.user_id
JOIN catalog_books ON catalog_books.id = reading_position_tabs.book_id
WHERE users.username = sqlc.arg(username) AND reading_position_tabs.book_id = sqlc.arg(book_id) AND reading_position_tabs.tab_id = sqlc.arg(tab_id);

-- name: UpsertTabHighestSequence :execrows
INSERT INTO reading_position_tabs (user_id, book_id, tab_id, highest_sequence)
SELECT users.id, catalog_books.id, sqlc.arg(tab_id), sqlc.arg(highest_sequence)
FROM users CROSS JOIN catalog_books
WHERE users.username = sqlc.arg(username) AND catalog_books.id = sqlc.arg(book_id)
ON CONFLICT (user_id, book_id, tab_id) DO UPDATE SET
    highest_sequence = excluded.highest_sequence;

-- name: ListBooksWithProgress :many
SELECT bookshelf_memberships.id, catalog_books.title, catalog_books.authors, bookshelf_memberships.imported_at, reading_positions.total_progression, reading_positions.saved_at
FROM bookshelf_memberships
JOIN catalog_books ON catalog_books.id = bookshelf_memberships.id
JOIN users ON users.id = bookshelf_memberships.user_id
LEFT JOIN reading_positions ON reading_positions.user_id = bookshelf_memberships.user_id AND reading_positions.book_id = bookshelf_memberships.id
WHERE users.username = ?
ORDER BY catalog_books.title COLLATE NOCASE, bookshelf_memberships.id;

-- name: AccountRole :one
SELECT role FROM users WHERE username = ?;

-- name: ListAccounts :many
SELECT id, username, role, enabled FROM users ORDER BY id;

-- name: InsertMember :one
INSERT INTO users (username, password_hash) VALUES (?, ?)
ON CONFLICT (username) DO NOTHING
RETURNING id;

-- name: AccountUsername :one
SELECT username FROM users WHERE id = ?;

-- name: SetAccountEnabled :one
UPDATE users SET enabled = sqlc.arg(enabled)
WHERE users.id = sqlc.arg(id) AND (
    sqlc.arg(enabled) = TRUE OR users.enabled = FALSE OR users.role != 'administrator'
    OR EXISTS (SELECT 1 FROM users AS other WHERE other.id != users.id AND other.role = 'administrator' AND other.enabled = TRUE)
)
RETURNING id;

-- name: InsertReadingExcerpt :one
INSERT INTO reading_excerpts (user_id, book_id, idempotency_key, href, text, text_range, created_at)
SELECT id, sqlc.arg(book_id), sqlc.arg(idempotency_key), sqlc.arg(href), sqlc.arg(text), sqlc.arg(text_range), sqlc.arg(created_at)
FROM users WHERE username = sqlc.arg(username)
ON CONFLICT (user_id, idempotency_key) DO NOTHING
RETURNING *;

-- name: GetReadingExcerptByKey :one
-- An alias accepted before a rollback takes precedence if the older code reuses its key.
WITH account AS (
    SELECT id FROM users WHERE username = sqlc.arg(username)
), bindings AS (
    SELECT excerpt_id, href, text, text_range, 0 AS priority
    FROM reading_excerpt_aliases WHERE reading_excerpt_aliases.user_id = (SELECT id FROM account) AND reading_excerpt_aliases.idempotency_key = sqlc.arg(idempotency_key)
    UNION ALL
    SELECT id, href, text, text_range, 1 AS priority
    FROM reading_excerpts WHERE reading_excerpts.user_id = (SELECT id FROM account) AND reading_excerpts.idempotency_key = sqlc.arg(idempotency_key)
)
SELECT sqlc.embed(reading_excerpts), bindings.href AS request_href,
    bindings.text AS request_text, bindings.text_range AS request_range
FROM bindings
JOIN reading_excerpts ON reading_excerpts.id = bindings.excerpt_id
ORDER BY bindings.priority LIMIT 1;

-- name: GetReadingExcerptByRange :one
SELECT reading_excerpts.* FROM reading_excerpts JOIN users ON users.id = reading_excerpts.user_id
WHERE users.username = sqlc.arg(username) AND book_id = sqlc.arg(book_id) AND text_range = sqlc.arg(text_range)
    AND excerpt_document_path(href) = excerpt_document_path(CAST(sqlc.arg(href) AS TEXT))
ORDER BY created_at, reading_excerpts.id LIMIT 1;

-- name: InsertReadingExcerptAlias :exec
INSERT INTO reading_excerpt_aliases (user_id, idempotency_key, excerpt_id, href, text, text_range)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ListReadingExcerpts :many
SELECT reading_excerpts.* FROM reading_excerpts JOIN users ON users.id = reading_excerpts.user_id
WHERE users.username = sqlc.arg(username) AND book_id = sqlc.arg(book_id)
ORDER BY reading_excerpts.id DESC;

-- name: DeleteReadingExcerpt :execrows
DELETE FROM reading_excerpts
WHERE user_id = (SELECT users.id FROM users WHERE username = sqlc.arg(username))
  AND book_id = sqlc.arg(book_id) AND reading_excerpts.id = sqlc.arg(id);

-- name: InsertBookmark :one
INSERT INTO bookmarks (user_id, book_id, request_id, locator)
VALUES ((SELECT id FROM users WHERE username = sqlc.arg(username)), sqlc.arg(book_id), sqlc.arg(request_id), sqlc.arg(locator))
ON CONFLICT (user_id, book_id, request_id) DO UPDATE SET locator = excluded.locator
WHERE bookmarks.locator = excluded.locator
RETURNING id;

-- name: ListBookmarks :many
SELECT bookmarks.id, locator FROM bookmarks JOIN users ON users.id = bookmarks.user_id
WHERE users.username = sqlc.arg(username) AND book_id = sqlc.arg(book_id)
ORDER BY bookmarks.id;

-- name: DeleteBookmark :exec
DELETE FROM bookmarks
WHERE user_id = (SELECT id FROM users WHERE username = sqlc.arg(username))
  AND book_id = sqlc.arg(book_id) AND bookmarks.id = sqlc.arg(id);
