-- +goose Up
ALTER TABLE reading_settings ADD COLUMN theme_preference TEXT NOT NULL DEFAULT 'explicit'
    CHECK (theme_preference IN ('explicit', 'system'));

-- Legacy saves update theme even when its value stays the same. New saves
-- restore the requested preference in the same transaction as the upsert.
-- +goose StatementBegin
CREATE TRIGGER clear_theme_preference AFTER UPDATE OF theme ON reading_settings
BEGIN
    UPDATE reading_settings SET theme_preference = 'explicit' WHERE user_id = NEW.user_id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER clear_theme_preference;
ALTER TABLE reading_settings DROP COLUMN theme_preference;
