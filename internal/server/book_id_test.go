package server_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/wiloon/tomeshelf/internal/library"
	"github.com/wiloon/tomeshelf/internal/store"
)

func TestABooksIDIsTheSHA256OfItsOriginalAndSurvivesAReimport(t *testing.T) {
	e := newEnv(t, buildFS())
	cookie := e.setup(t)
	first := fixture(t, "chapters.epub")
	second := fixture(t, "epub3.epub")

	id := e.importedID(t, cookie, first)
	if id != sha(first) {
		t.Fatalf("id = %q, want the SHA-256 %q", id, sha(first))
	}
	requireStatus(t, e.deleteBook(t, id, cookie), http.StatusNoContent)

	if again := e.importedID(t, cookie, first); again != id {
		t.Errorf("re-import id = %q, want %q", again, id)
	}
	requireStatus(t, e.deleteBook(t, id, cookie), http.StatusNoContent)
	if other := e.importedID(t, cookie, second); other == id || other != sha(second) {
		t.Errorf("a different file got id %q (deleted book %q, its own SHA-256 %q)", other, id, sha(second))
	}
}

// countingStore counts the calls that carry a book id into the store.
type countingStore struct {
	*store.Store
	calls *atomic.Int64
}

func (c countingStore) Book(ctx context.Context, username, id string) (store.Book, error) {
	c.calls.Add(1)
	return c.Store.Book(ctx, username, id)
}

func (c countingStore) BookFileNamed(ctx context.Context, id string) (bool, error) {
	c.calls.Add(1)
	return c.Store.BookFileNamed(ctx, id)
}

func (c countingStore) DeleteCatalogBook(ctx context.Context, id string) error {
	c.calls.Add(1)
	return c.Store.DeleteCatalogBook(ctx, id)
}

func (c countingStore) RemoveMembership(ctx context.Context, username, id string) error {
	c.calls.Add(1)
	return c.Store.RemoveMembership(ctx, username, id)
}

func (c countingStore) ReadingPosition(ctx context.Context, username, id string) (store.ReadingPosition, error) {
	c.calls.Add(1)
	return c.Store.ReadingPosition(ctx, username, id)
}

func (c countingStore) SaveReadingPosition(ctx context.Context, username, id, tab string, seq int64, p store.ReadingPosition) (store.SaveReadingPositionResult, error) {
	c.calls.Add(1)
	return c.Store.SaveReadingPosition(ctx, username, id, tab, seq, p)
}

func TestEveryBookRouteAnswers404ForAnIdThatIsNotLowercaseSHA256Hex(t *testing.T) {
	var calls atomic.Int64
	e := openEnv(t, buildFS(), envOptions{books: func(st *store.Store) library.Store {
		return countingStore{Store: st, calls: &calls}
	}})
	cookie := e.setup(t)
	book := fixture(t, "chapters.epub")
	valid := e.importedID(t, cookie, book)
	calls.Store(0)

	bad := map[string]string{
		"integer":     "1",
		"uppercase":   strings.ToUpper(valid),
		"63 chars":    valid[:63],
		"65 chars":    valid + "0",
		"non-hex":     strings.Repeat("g", 64),
		"dot dot":     "..",
		"escaped dot": "%2e%2e",
		"traversal":   "..%2f..%2fbooks%2f" + valid,
	}
	routes := []struct {
		method, path, body string
	}{
		{http.MethodDelete, "/api/books/%s", ""},
		{http.MethodDelete, "/api/library/books/%s", ""},
		{http.MethodGet, "/api/books/%s/thumbnail", ""},
		{http.MethodGet, "/api/books/%s/manifest", ""},
		{http.MethodGet, "/api/books/%s/package/OEBPS/text.xhtml", ""},
		{http.MethodGet, "/api/books/%s/position", ""},
		{http.MethodPut, "/api/books/%s/position", saveBody("tab", 1, "OEBPS/text.xhtml", 0.5, "")},
	}
	for name, id := range bad {
		for _, route := range routes {
			t.Run(fmt.Sprintf("%s %s %s", name, route.method, route.path), func(t *testing.T) {
				req := httptest.NewRequest(route.method, fmt.Sprintf(route.path, id), strings.NewReader(route.body))
				req.Header.Set("Content-Type", "application/json")
				req.AddCookie(cookie)
				requireJSONError(t, e.do(t, req), http.StatusNotFound)
			})
		}
	}
	if n := calls.Load(); n != 0 {
		t.Errorf("the store was asked about a book %d times for malformed ids, want 0", n)
	}
	e.requireOnly(t, book)
}
