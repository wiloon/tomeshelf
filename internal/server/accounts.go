package server

import (
	"errors"
	"net/http"

	"github.com/wiloon/tomeshelf/internal/password"
	"github.com/wiloon/tomeshelf/internal/store"
)

func (s *site) requireAdministrator(w http.ResponseWriter, r *http.Request) bool {
	username, ok := s.requireUser(w, r)
	if !ok {
		return false
	}
	role, err := s.accounts.AccountRole(r.Context(), username)
	if err != nil {
		s.apiError(w, err)
		return false
	}
	if role != store.AdministratorRole {
		writeError(w, http.StatusForbidden, "administrator required")
		return false
	}
	return true
}

func (s *site) listAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdministrator(w, r) {
		return
	}
	accounts, err := s.accounts.ListAccounts(r.Context())
	if err != nil {
		s.apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, accounts)
}

func (s *site) createAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireAdministrator(w, r) {
		return
	}
	creds, ok := readCredentials(w, r)
	if !ok {
		return
	}
	hash, err := password.Hash(creds.Password)
	if err != nil {
		s.apiError(w, err)
		return
	}
	account, err := s.accounts.CreateMember(r.Context(), creds.Username, hash)
	if errors.Is(err, store.ErrUserExists) {
		writeError(w, http.StatusConflict, "username already exists")
		return
	}
	if err != nil {
		s.apiError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, account)
}
