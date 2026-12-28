package server

import (
	"errors"
	"net/http"

	"github.com/wiloon/tomeshelf/internal/library"
	"github.com/wiloon/tomeshelf/internal/store"
)

type locationsJSON struct {
	Progression      *float64 `json:"progression"`
	TotalProgression *float64 `json:"totalProgression,omitempty"`
	CSSSelector      *string  `json:"cssSelector,omitempty"`
	CharacterOffset  *int64   `json:"characterOffset,omitempty"`
}

type textJSON struct {
	Before    *string `json:"before,omitempty"`
	Highlight *string `json:"highlight,omitempty"`
	After     *string `json:"after,omitempty"`
}

// clickedJSON is the character the user last clicked or selected on the
// spread (ADR-0005 Clicked character): its block and offset, its quote, or
// both.
type clickedJSON struct {
	CSSSelector     *string   `json:"cssSelector,omitempty"`
	CharacterOffset *int64    `json:"characterOffset,omitempty"`
	Text            *textJSON `json:"text,omitempty"`
}

type locatorJSON struct {
	Href      string         `json:"href"`
	Locations *locationsJSON `json:"locations"`
	Text      *textJSON      `json:"text,omitempty"`
	Clicked   *clickedJSON   `json:"clicked,omitempty"`
}

type savePositionJSON struct {
	locatorJSON
	TabID    string `json:"tabId"`
	Sequence *int64 `json:"sequence"`
}

func (l locatorJSON) hasProgression() bool {
	return l.Href != "" && l.Locations != nil && l.Locations.Progression != nil &&
		*l.Locations.Progression >= 0 && *l.Locations.Progression <= 1
}

func (l locatorJSON) position(w http.ResponseWriter) (store.ReadingPosition, bool) {
	if (l.Locations.CSSSelector == nil) != (l.Locations.CharacterOffset == nil) {
		writeError(w, http.StatusBadRequest, "cssSelector and characterOffset must both be set or both omitted")
		return store.ReadingPosition{}, false
	}
	if l.Clicked != nil && !validClicked(l.Clicked) {
		writeError(w, http.StatusBadRequest, "clicked needs a non-empty cssSelector with characterOffset ≥ 0, a text.highlight, or both")
		return store.ReadingPosition{}, false
	}
	p := store.ReadingPosition{
		Href: l.Href, Progression: *l.Locations.Progression,
		CSSSelector: l.Locations.CSSSelector, CharacterOffset: l.Locations.CharacterOffset,
		Clicked: toClicked(l.Clicked),
	}
	if l.Text != nil {
		p.TextBefore, p.TextHighlight, p.TextAfter = l.Text.Before, l.Text.Highlight, l.Text.After
	}
	return p, true
}

// validClicked reports whether a clicked character locates something: a
// block selector with a character offset, both or neither, and a quote with a
// highlight when it has one.
func validClicked(c *clickedJSON) bool {
	hasSelector, hasOffset := c.CSSSelector != nil, c.CharacterOffset != nil
	if hasSelector != hasOffset {
		return false
	}
	if hasSelector && (*c.CSSSelector == "" || *c.CharacterOffset < 0) {
		return false
	}
	if c.Text != nil && (c.Text.Highlight == nil || *c.Text.Highlight == "") {
		return false
	}
	return hasSelector || c.Text != nil
}

func toClicked(c *clickedJSON) *store.ClickedCharacter {
	if c == nil {
		return nil
	}
	out := &store.ClickedCharacter{
		CSSSelector:     c.CSSSelector,
		CharacterOffset: c.CharacterOffset,
	}
	if c.Text != nil {
		out.TextBefore = c.Text.Before
		out.TextHighlight = c.Text.Highlight
		out.TextAfter = c.Text.After
	}
	return out
}

func toLocatorJSON(p store.ReadingPosition) locatorJSON {
	loc := &locationsJSON{
		Progression:      &p.Progression,
		TotalProgression: &p.TotalProgression,
		CSSSelector:      p.CSSSelector,
		CharacterOffset:  p.CharacterOffset,
	}
	out := locatorJSON{Href: p.Href, Locations: loc}
	if c := p.Clicked; c != nil {
		out.Clicked = &clickedJSON{CSSSelector: c.CSSSelector, CharacterOffset: c.CharacterOffset}
		if c.TextBefore != nil || c.TextHighlight != nil || c.TextAfter != nil {
			out.Clicked.Text = &textJSON{Before: c.TextBefore, Highlight: c.TextHighlight, After: c.TextAfter}
		}
	}
	if p.TextBefore != nil || p.TextHighlight != nil || p.TextAfter != nil {
		out.Text = &textJSON{
			Before:    p.TextBefore,
			Highlight: p.TextHighlight,
			After:     p.TextAfter,
		}
	}
	return out
}

// getPosition answers the signed-in user's stored reading position for a book.
func (s *site) getPosition(w http.ResponseWriter, r *http.Request) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	p, err := s.books.ReadingPosition(r.Context(), user, id)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, toLocatorJSON(p))
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	default:
		s.apiError(w, err)
	}
}

// putPosition stores a reading position for the signed-in user. The server
// computes total progression and rejects an href outside the reading order.
// A sequence no newer than the tab's highest is ignored (ADR-0005).
func (s *site) putPosition(w http.ResponseWriter, r *http.Request) {
	s.writeLocator(w, r, false)
}

func (s *site) writeLocator(w http.ResponseWriter, r *http.Request, history bool) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := bookID(w, r)
	if !ok {
		return
	}
	var body appendHistoryJSON
	var target any = &body.savePositionJSON
	if history {
		target = &body
	}
	err := decodeJSONBody(w, r, target)
	if err != nil || body.TabID == "" || body.Sequence == nil || *body.Sequence < 1 ||
		!body.hasProgression() {
		writeError(w, http.StatusBadRequest, "the body must be a JSON object with tabId, sequence ≥ 1, href and locations.progression in 0..1")
		return
	}
	p, ok := body.position(w)
	if !ok || !matchesHistoryAccount(w, user, body.ExpectedAccount) {
		return
	}
	ctx := r.Context()
	if history {
		err = s.books.AppendLocationHistory(ctx, user, id, body.TabID, *body.Sequence, p, body.Source)
	} else {
		p.TotalProgression, err = s.books.TotalProgression(ctx, id, p.Href, p.Progression)
		if err == nil {
			_, err = s.books.SaveReadingPosition(ctx, user, id, body.TabID, *body.Sequence, p)
		}
	}
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, library.ErrBadHref):
		writeError(w, http.StatusBadRequest, "href is not in the reading order")
	case errors.Is(err, library.ErrBadHistorySource):
		writeError(w, http.StatusBadRequest, library.ErrBadHistorySource.Error())
	default:
		s.apiError(w, err)
	}
}
