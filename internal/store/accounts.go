package store

import (
	"context"
	"database/sql"
	"errors"

	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

const (
	AdministratorRole = "administrator"
	MemberRole        = "member"
)

// Account contains only the fields safe to expose in account administration.
type Account struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Role     string `json:"role"`
}

func (s *Store) AccountRole(ctx context.Context, username string) (string, error) {
	return s.q.AccountRole(ctx, username)
}

func (s *Store) ListAccounts(ctx context.Context) ([]Account, error) {
	rows, err := s.q.ListAccounts(ctx)
	if err != nil {
		return nil, err
	}
	accounts := make([]Account, 0, len(rows))
	for _, row := range rows {
		accounts = append(accounts, Account{ID: row.ID, Username: row.Username, Role: row.Role})
	}
	return accounts, nil
}

func (s *Store) CreateMember(ctx context.Context, username, passwordHash string) (Account, error) {
	id, err := s.q.InsertMember(ctx, dbq.InsertMemberParams{Username: username, PasswordHash: passwordHash})
	if errors.Is(err, sql.ErrNoRows) {
		return Account{}, ErrUserExists
	}
	if err != nil {
		return Account{}, err
	}
	return Account{ID: id, Username: username, Role: MemberRole}, nil
}

func (s *Store) AccountUsername(ctx context.Context, id int64) (string, error) {
	username, err := s.q.AccountUsername(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrUnknownUser
	}
	return username, err
}
