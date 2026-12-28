-- +goose Up
-- Keep the original idempotency key on each excerpt for the previous release's save path.
CREATE TABLE reading_excerpt_aliases (
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    excerpt_id INTEGER NOT NULL REFERENCES reading_excerpts (id) ON DELETE CASCADE,
    href TEXT NOT NULL,
    text TEXT NOT NULL,
    text_range TEXT NOT NULL,
    PRIMARY KEY (user_id, idempotency_key)
);
CREATE INDEX reading_excerpt_aliases_by_excerpt ON reading_excerpt_aliases (excerpt_id);

WITH identified AS (
    SELECT *, excerpt_document_path(href) AS document_path FROM reading_excerpts
), ranked AS (
    SELECT *, first_value(id) OVER (
        PARTITION BY user_id, book_id, document_path, text_range ORDER BY created_at, id
    ) AS survivor
    FROM identified WHERE document_path IS NOT NULL
)
INSERT INTO reading_excerpt_aliases (user_id, idempotency_key, excerpt_id, href, text, text_range)
SELECT user_id, idempotency_key, survivor, href, text, text_range FROM ranked WHERE id != survivor;

DELETE FROM reading_excerpts AS excerpt WHERE EXISTS (
    SELECT 1 FROM reading_excerpt_aliases AS alias
    WHERE alias.user_id = excerpt.user_id AND alias.idempotency_key = excerpt.idempotency_key
);

-- +goose Down
DROP TABLE reading_excerpt_aliases;
