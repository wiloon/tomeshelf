-- +goose Up
ALTER TABLE users ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE CHECK (enabled IN (0, 1));

-- Older binaries insert sessions without checking enabled state.
-- +goose StatementBegin
CREATE TRIGGER enabled_account_session BEFORE INSERT ON sessions
WHEN (SELECT enabled FROM users WHERE id = NEW.user_id) = 0
BEGIN
    SELECT RAISE(ABORT, 'account disabled');
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER enabled_account_session;
ALTER TABLE users DROP COLUMN enabled;
