package server

import (
	"errors"
	"net/http"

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

func (s *site) readingExcerpts(w http.ResponseWriter, r *http.Request) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodPost {
		excerpts, err := s.books.ListReadingExcerpts(r.Context(), user, id)
		if err != nil {
			s.excerptError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, excerpts)
		return
	}

	var body struct {
		ExpectedAccount string           `json:"expectedAccount"`
		IdempotencyKey  string           `json:"idempotencyKey"`
		Href            string           `json:"href"`
		Text            string           `json:"text"`
		Range           excerptRangeJSON `json:"range"`
	}
	if err := decodeJSONBody(w, r, &body); err != nil ||
		body.IdempotencyKey == "" || body.Href == "" || body.Text == "" || !body.Range.valid() {
		writeError(w, http.StatusBadRequest, "the body must include idempotencyKey, href, text and an ordered range")
		return
	}
	if body.ExpectedAccount == "" {
		writeError(w, http.StatusBadRequest, "expectedAccount is required")
		return
	}
	if body.ExpectedAccount != user {
		writeError(w, http.StatusForbidden, "expectedAccount does not match the session")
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

func (s *site) excerptError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, library.ErrBadHref):
		writeError(w, http.StatusBadRequest, library.ErrBadHref.Error())
	case errors.Is(err, store.ErrExcerptConflict):
		writeError(w, http.StatusConflict, store.ErrExcerptConflict.Error())
	default:
		s.apiError(w, err)
	}
}
