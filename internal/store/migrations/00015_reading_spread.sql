-- +goose Up
ALTER TABLE reading_settings ADD COLUMN spread TEXT NOT NULL DEFAULT 'auto';

-- +goose Down
ALTER TABLE reading_settings DROP COLUMN spread;
