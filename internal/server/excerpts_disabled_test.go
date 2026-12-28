package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wiloon/tomeshelf/internal/store"
)

func TestDisabledExcerptRoutesReturnNotFound(t *testing.T) {
	accounts, err := store.Open(t.Context(), t.TempDir()+"/tomeshelf.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = accounts.Close() })
	session, err := accounts.CreateAdmin(t.Context(), "reader", "unused")
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: session.Token}
	handler := newHandler(nil, nil, accounts, nil, nil, 0, false)
	me := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	request.AddCookie(cookie)
	handler.ServeHTTP(me, request)
	var identity struct {
		PrivateExcerpts bool `json:"privateExcerpts"`
	}
	if err := json.Unmarshal(me.Body.Bytes(), &identity); err != nil || me.Code != http.StatusOK || identity.PrivateExcerpts {
		t.Fatalf("/api/me = %d %s, want signed-in identity without excerpt support", me.Code, me.Body)
	}
	const collection = "/api/books/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/excerpts"
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, collection},
		{http.MethodPost, collection},
		{http.MethodDelete, collection + "/1"},
	} {
		t.Run(tc.method, func(t *testing.T) {
			w := httptest.NewRecorder()
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader("malformed"))
			req.AddCookie(cookie)
			handler.ServeHTTP(w, req)
			if w.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", w.Code)
			}
		})
	}
}
