package server

import (
	"errors"
	"net/http"

	"github.com/wiloon/tomeshelf/internal/store"
)

type appendHistoryJSON struct {
	savePositionJSON
	Source string `json:"source"`
}

type historyEntryJSON struct {
	Locator    locatorJSON `json:"locator"`
	Source     string      `json:"source"`
	AcceptedAt string      `json:"acceptedAt"`
	WriteOrder int64       `json:"writeOrder"`
}

// postHistory accepts one move. A tab sends moves serially for each book,
// awaiting success before sending the next sequence or a jump's arrival.
func (s *site) postHistory(w http.ResponseWriter, r *http.Request) {
	s.writeLocator(w, r, true)
}

func (s *site) getHistory(w http.ResponseWriter, r *http.Request) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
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
