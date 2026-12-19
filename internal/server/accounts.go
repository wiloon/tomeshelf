package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/wiloon/tomeshelf/internal/password"
	"github.com/wiloon/tomeshelf/internal/store"
)

func (s *site) requireAdministrator(w http.ResponseWriter, r *http.Request) (string, bool) {
	username, ok := s.requireUser(w, r)
	if !ok {
		return "", false
	}
	role, err := s.accounts.AccountRole(r.Context(), username)
	if err != nil {
		s.apiError(w, err)
		return "", false
	}
	if role != store.AdministratorRole {
		writeError(w, http.StatusForbidden, "administrator required")
		return "", false
	}
	return username, true
}

func (s *site) listAccounts(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdministrator(w, r); !ok {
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
	if _, ok := s.requireAdministrator(w, r); !ok {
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

func (s *site) resetAccountPassword(w http.ResponseWriter, r *http.Request) {
	caller, ok := s.requireAdministrator(w, r)
	if !ok {
		return
	}
	id, ok := accountID(w, r)
	if !ok {
		return
	}
	var payload struct {
		Password string `json:"password"`
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, credentialBodyLimit))
	if err != nil || json.Unmarshal(data, &payload) != nil {
		writeError(w, http.StatusBadRequest, "the body must be a JSON object with password")
		return
	}
	if payload.Password == "" {
		writeError(w, http.StatusBadRequest, "password must not be empty")
		return
	}
	ctx := r.Context()
	username, err := s.accounts.AccountUsername(ctx, id)
	if errors.Is(err, store.ErrUnknownUser) {
		writeError(w, http.StatusNotFound, "account not found")
		return
	}
	if err != nil {
		s.apiError(w, err)
		return
	}
	if username == caller {
		writeError(w, http.StatusConflict, "cannot reset your own password")
		return
	}
	hash, err := password.Hash(payload.Password)
	if err != nil {
		s.apiError(w, err)
		return
	}
	if err := s.accounts.ResetPassword(ctx, username, hash); errors.Is(err, store.ErrUnknownUser) {
		writeError(w, http.StatusNotFound, "account not found")
	} else if err != nil {
		s.apiError(w, err)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

func accountID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid account id")
		return 0, false
	}
	return id, true
}

func (s *site) setAccountEnabled(enabled bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.requireAdministrator(w, r); !ok {
			return
		}
		id, ok := accountID(w, r)
		if !ok {
			return
		}
		err := s.accounts.SetAccountEnabled(r.Context(), id, enabled)
		switch {
		case errors.Is(err, store.ErrUnknownUser):
			writeError(w, http.StatusNotFound, "account not found")
		case errors.Is(err, store.ErrLastAdministrator):
			writeError(w, http.StatusConflict, err.Error())
		case err != nil:
			s.apiError(w, err)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}
}
