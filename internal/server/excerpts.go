package server

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/wiloon/tomeshelf/internal/library"
	"github.com/wiloon/tomeshelf/internal/store"
)

const maxSafeInteger = 1<<53 - 1

type excerptEndpointJSON struct {
	Block  int64  `json:"block"`
	Offset *int64 `json:"offset"`
}

func (e excerptEndpointJSON) valid() bool {
	return e.Block > 0 && e.Block <= maxSafeInteger &&
		e.Offset != nil && *e.Offset >= 0 && *e.Offset <= maxSafeInteger
}

type excerptRangeJSON struct {
	Start excerptEndpointJSON `json:"start"`
	End   excerptEndpointJSON `json:"end"`
}

func (r excerptRangeJSON) valid() bool {
	return r.Start.valid() && r.End.valid() &&
		(r.Start.Block < r.End.Block || r.Start.Block == r.End.Block && *r.Start.Offset < *r.End.Offset)
}

func (s *site) registerReadingExcerpts(mux *http.ServeMux, private bool) {
	const collection = "/api/books/{id}/excerpts"
	const item = collection + "/{excerptID}"
	if !private {
		mux.HandleFunc(collection, http.NotFound)
		mux.HandleFunc(item, http.NotFound)
		return
	}
	mux.HandleFunc("GET "+collection, s.readingExcerpts)
	mux.HandleFunc("POST "+collection, s.readingExcerpts)
	mux.HandleFunc("DELETE "+item, s.readingExcerpts)
}

func (s *site) readingExcerpts(w http.ResponseWriter, r *http.Request) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodPost:
		s.createReadingExcerpt(w, r, user, id)
	case http.MethodDelete:
		s.deleteReadingExcerpt(w, r, user, id)
	default:
		excerpts, err := s.books.ListReadingExcerpts(r.Context(), user, id)
		if err != nil {
			s.excerptError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, excerpts)
	}
}

type excerptAccountJSON struct {
	ExpectedAccount string `json:"expectedAccount"`
}

func (a excerptAccountJSON) matches(w http.ResponseWriter, user string) bool {
	switch {
	case a.ExpectedAccount == "":
		writeError(w, http.StatusBadRequest, "expectedAccount is required")
	case a.ExpectedAccount != user:
		writeError(w, http.StatusForbidden, "expectedAccount does not match the session")
	default:
		return true
	}
	return false
}

func (s *site) createReadingExcerpt(w http.ResponseWriter, r *http.Request, user, id string) {
	var body struct {
		excerptAccountJSON
		IdempotencyKey string           `json:"idempotencyKey"`
		Href           string           `json:"href"`
		Text           string           `json:"text"`
		Range          excerptRangeJSON `json:"range"`
	}
	if err := decodeJSONBody(w, r, &body); err != nil ||
		body.IdempotencyKey == "" || body.Href == "" || body.Text == "" || !body.Range.valid() {
		writeError(w, http.StatusBadRequest, "the body must include idempotencyKey, href, text and an ordered range")
		return
	}
	if !body.matches(w, user) {
		return
	}
	excerpt, err := s.books.CreateReadingExcerpt(r.Context(), user, id, body.IdempotencyKey, store.ExcerptContent{
		Href: body.Href, Text: body.Text,
		Range: store.ExcerptRange{
			Start: store.ExcerptEndpoint{Block: body.Range.Start.Block, Offset: *body.Range.Start.Offset},
			End:   store.ExcerptEndpoint{Block: body.Range.End.Block, Offset: *body.Range.End.Offset},
		},
	})
	if err != nil {
		s.excerptError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, excerpt)
}

func (s *site) deleteReadingExcerpt(w http.ResponseWriter, r *http.Request, user, bookID string) {
	excerptID, err := strconv.ParseInt(r.PathValue("excerptID"), 10, 64)
	if err != nil || excerptID < 1 {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	var body excerptAccountJSON
	if err := decodeJSONBody(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "the body must include expectedAccount")
		return
	}
	if !body.matches(w, user) {
		return
	}
	if err := s.books.DeleteReadingExcerpt(r.Context(), user, bookID, excerptID); err != nil {
		s.excerptError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *site) excerptError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrUnknownBook), errors.Is(err, store.ErrUnknownExcerpt):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, library.ErrBadHref):
		writeError(w, http.StatusBadRequest, library.ErrBadHref.Error())
	case errors.Is(err, store.ErrExcerptConflict):
		writeError(w, http.StatusConflict, store.ErrExcerptConflict.Error())
	default:
		s.apiError(w, err)
	}
}
