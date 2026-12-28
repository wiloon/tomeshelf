package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDisabledExcerptRoutesReturnNotFound(t *testing.T) {
	handler := newHandler(nil, nil, nil, nil, nil, 0, false)
	const collection = "/api/books/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/excerpts"
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, collection},
		{http.MethodPost, collection},
		{http.MethodDelete, collection + "/1"},
	} {
		t.Run(tc.method, func(t *testing.T) {
			w := httptest.NewRecorder()
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader("malformed"))
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "unused"})
			handler.ServeHTTP(w, req)
			if w.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", w.Code)
			}
		})
	}
}
