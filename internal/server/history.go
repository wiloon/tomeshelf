package server

import (
	"errors"
	"net/http"

	"github.com/wiloon/tomeshelf/internal/store"
)

type appendHistoryJSON struct {
	savePositionJSON
	Source          string  `json:"source"`
	ExpectedAccount *string `json:"expectedAccount"`
}

type historyEntryJSON struct {
	Locator    locatorJSON `json:"locator"`
	Source     string      `json:"source"`
	AcceptedAt string      `json:"acceptedAt"`
	WriteOrder int64       `json:"writeOrder"`
}

type historyRetentionJSON struct {
	Limit           *int64  `json:"limit"`
	ExpectedAccount *string `json:"expectedAccount,omitempty"`
}

func expectedHistoryAccount(r *http.Request) *string {
	if values := r.URL.Query()["expectedAccount"]; len(values) > 0 {
		return &values[0]
	}
	return nil
}

// postHistory accepts one move. A tab sends moves serially for each book,
// awaiting success before sending the next sequence or a jump's arrival.
func (s *site) postHistory(w http.ResponseWriter, r *http.Request) {
	s.writeLocator(w, r, true)
}

func (s *site) getHistory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	if !matchesHistoryAccount(w, user, expectedHistoryAccount(r)) {
		return
	}
	entries, err := s.books.ListLocationHistory(r.Context(), user, id)
	switch {
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	case err != nil:
		s.apiError(w, err)
	default:
		out := make([]historyEntryJSON, 0, len(entries))
		for _, entry := range entries {
			out = append(out, historyEntryJSON{
				Locator:    toLocatorJSON(entry.Locator),
				Source:     entry.Source,
				AcceptedAt: entry.AcceptedAt.UTC().Format("2006-01-02T15:04:05.000Z"),
				WriteOrder: entry.WriteOrder,
			})
		}
		writeJSON(w, http.StatusOK, out)
	}
}

func matchesHistoryAccount(w http.ResponseWriter, user string, expected *string) bool {
	if expected != nil && *expected != user {
		writeError(w, http.StatusForbidden, "history account does not match the session")
		return false
	}
	return true
}

func (s *site) historyRetention(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		w.Header().Set("Cache-Control", "no-store")
	}
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}

	var limit int64
	var err error
	var account string
	if r.Method == http.MethodPut {
		var body historyRetentionJSON
		if err := decodeJSONBody(w, r, &body); err != nil || body.Limit == nil {
			writeError(w, http.StatusBadRequest, store.ErrBadHistoryRetention.Error())
			return
		}
		if !matchesHistoryAccount(w, user, body.ExpectedAccount) {
			return
		}
		err = s.books.SetLocationHistoryRetention(r.Context(), user, id, *body.Limit)
	} else {
		expected := expectedHistoryAccount(r)
		if !matchesHistoryAccount(w, user, expected) {
			return
		}
		if expected != nil {
			account = user
		}
		limit, err = s.books.LocationHistoryRetention(r.Context(), user, id)
	}

	switch {
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, store.ErrBadHistoryRetention):
		writeError(w, http.StatusBadRequest, err.Error())
	case err != nil:
		s.apiError(w, err)
	case r.Method == http.MethodPut:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeJSON(w, http.StatusOK, struct {
			Limit   int64  `json:"limit"`
			Account string `json:"account,omitempty"`
		}{limit, account})
	}
}
