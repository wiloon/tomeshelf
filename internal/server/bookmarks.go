package server

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/wiloon/tomeshelf/internal/library"
	"github.com/wiloon/tomeshelf/internal/store"
)

type bookmarkJSON struct {
	ID      int64       `json:"id"`
	Locator locatorJSON `json:"locator"`
}

func toBookmarkJSON(bookmark store.Bookmark) bookmarkJSON {
	return bookmarkJSON{ID: bookmark.ID, Locator: toLocatorJSON(bookmark.Locator)}
}

func (s *site) bookmarks(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	book, ok := bookID(w, r)
	if !ok {
		return
	}

	var body struct {
		expectedAccountJSON
		RequestID string      `json:"requestId"`
		Locator   locatorJSON `json:"locator"`
	}
	if r.Method == http.MethodPost {
		if err := decodeJSONBody(w, r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "the body must be a JSON object")
			return
		}
	} else {
		body.ExpectedAccount = r.URL.Query().Get("expectedAccount")
	}
	if !body.matches(w, user) {
		return
	}

	ctx := r.Context()
	switch r.Method {
	case http.MethodPost:
		if body.RequestID == "" || !body.Locator.hasProgression() {
			writeError(w, http.StatusBadRequest, "the body must include requestId and a locator with href and locations.progression in 0..1")
			return
		}
		locator, ok := body.Locator.position(w)
		if !ok {
			return
		}
		bookmark, err := s.books.CreateBookmark(ctx, user, book, body.RequestID, locator)
		if err != nil {
			s.bookmarkError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, toBookmarkJSON(bookmark))
	case http.MethodDelete:
		id, err := strconv.ParseInt(r.PathValue("bookmarkID"), 10, 64)
		if err != nil {
			id = 0
		}
		if err := s.books.DeleteBookmark(ctx, user, book, id); err != nil {
			s.bookmarkError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	default:
		bookmarks, err := s.books.ListBookmarks(ctx, user, book)
		if err != nil {
			s.bookmarkError(w, err)
			return
		}
		out := make([]bookmarkJSON, 0, len(bookmarks))
		for _, bookmark := range bookmarks {
			out = append(out, toBookmarkJSON(bookmark))
		}
		writeJSON(w, http.StatusOK, out)
	}
}

func (s *site) bookmarkError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrUnknownBook):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, library.ErrBadHref):
		writeError(w, http.StatusBadRequest, library.ErrBadHref.Error())
	case errors.Is(err, store.ErrBookmarkConflict):
		writeError(w, http.StatusConflict, store.ErrBookmarkConflict.Error())
	default:
		s.apiError(w, err)
	}
}
