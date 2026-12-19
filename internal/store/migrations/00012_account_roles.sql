-- +goose Up
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('administrator', 'member'));
UPDATE users SET role = 'administrator' WHERE id = (SELECT min(id) FROM users);

-- Keep first-run setup from older binaries compatible with the new schema.
-- +goose StatementBegin
CREATE TRIGGER first_user_administrator AFTER INSERT ON users
WHEN (SELECT count(*) FROM users) = 1
BEGIN
    UPDATE users SET role = 'administrator' WHERE id = NEW.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER first_user_administrator;
ALTER TABLE users DROP COLUMN role;
