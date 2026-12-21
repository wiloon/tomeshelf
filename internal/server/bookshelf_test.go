package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/wiloon/tomeshelf/internal/store"
)

func (e env) membership(t *testing.T, method, id string, cookie *http.Cookie) *http.Response {
	t.Helper()
	req := httptest.NewRequest(method, "/api/bookshelf/"+id+"?username=admin", strings.NewReader(`{"username":"admin"}`))
	if cookie != nil {
		req.AddCookie(cookie)
	}
	return e.do(t, req)
}

func TestBookshelfMembershipRoutes(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	book := coverEPUB(t, "Shared", &cover{"cover.jpg", "image/jpeg", jpegImage(t, 600, 900)})
	id := e.importedID(t, admin, book)
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		for _, bookID := range []string{"bad", absentID, id} {
			requireJSONError(t, e.membership(t, method, bookID, nil), http.StatusUnauthorized)
		}
		for _, bookID := range []string{"bad", absentID} {
			requireJSONError(t, e.membership(t, method, bookID, other), http.StatusNotFound)
		}
	}
	requireStatus(t, e.get(t, thumbnailPath(id), admin), http.StatusOK)
	href := readingOrderHref(t, e, id, admin, 0)
	const settings = `{"fontSize":24,"lineHeight":1.9,"width":30,"theme":"dark","layout":"scroll","wheelTurnsPages":false,"font":"literata","repeatedLines":0,"spread":"two"}`
	positions := map[*http.Cookie]string{}
	for i, reader := range []*http.Cookie{admin, other} {
		requireStatus(t, e.putSettings(t, reader, settings), http.StatusNoContent)
		requireStatus(t, e.putPosition(t, id, reader, saveBody("tab", 2, href, 0.3+float64(i)*0.5, "")), http.StatusNoContent)
		positions[reader] = body(t, e.getPosition(t, id, reader))
	}
	now := e.store.Now()
	e.store.Now = func() time.Time { return now }
	requireStatus(t, e.membership(t, http.MethodPut, id, other), http.StatusNoContent)
	e.store.Now = func() time.Time { return now.Add(time.Second) }
	requireStatus(t, e.membership(t, http.MethodPut, id, other), http.StatusNoContent)
	check := func(reader *http.Cookie, member bool) {
		t.Helper()
		books := e.books(t, reader)
		if member {
			if len(books) != 1 || books[0].ID != id || (reader == other && books[0].ImportedAt != now.Unix()) {
				t.Fatalf("bookshelf = %+v", books)
			}
		} else if len(books) != 0 {
			t.Fatalf("bookshelf = %+v", books)
		}
		res := e.get(t, "/api/library/books", reader)
		requireStatus(t, res, http.StatusOK)
		var catalog []store.CatalogBook
		if err := json.Unmarshal([]byte(body(t, res)), &catalog); err != nil {
			t.Fatal(err)
		}
		if len(catalog) != 1 || catalog[0].ID != id || catalog[0].InBookshelf != member || (catalog[0].ImportedAt != nil) != member {
			t.Fatalf("catalog = %+v", catalog)
		}
	}
	check(admin, true)
	check(other, true)
	for _, reader := range []*http.Cookie{admin, other} {
		for range 2 {
			requireStatus(t, e.membership(t, http.MethodDelete, id, reader), http.StatusNoContent)
		}
		check(reader, false)
		if reader == admin {
			check(other, true)
		}
	}
	check(admin, false)
	requireStatus(t, e.get(t, manifestPath(id), other), http.StatusOK)
	requireStatus(t, e.get(t, packagePath(id, href), other), http.StatusOK)
	if !e.exists(t, originalPath(book)) || !e.exists(t, thumbPath(book)) {
		t.Fatal("original or thumbnail removed")
	}
	for _, reader := range []*http.Cookie{admin, other} {
		requireSettings(t, e, reader, settings)
		if got := body(t, e.getPosition(t, id, reader)); got != positions[reader] {
			t.Fatalf("position after removal = %s, want %s", got, positions[reader])
		}
	}
	e.store.Now = func() time.Time { return now }
	requireStatus(t, e.membership(t, http.MethodPut, id, other), http.StatusNoContent)
	if err := e.store.Close(); err != nil {
		t.Fatal(err)
	}
	e = openEnv(t, buildFS(), envOptions{dataDir: e.dataDir})
	check(admin, false)
	check(other, true)
	requireStatus(t, e.putPosition(t, id, other, saveBody("tab", 1, href, 0.1, "")), http.StatusNoContent)
	if got := body(t, e.getPosition(t, id, other)); got != positions[other] {
		t.Fatalf("stale tab changed position: %s", got)
	}
	requireSettings(t, e, other, settings)
}
