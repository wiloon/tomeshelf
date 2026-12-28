package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

const excerptText = "One 𐐷 sentence.\nAcross blocks."
const excerptRange = `{"start":{"block":1,"offset":0},"end":{"block":2,"offset":14}}`

type excerptResponse struct {
	ID        int64
	Href      string
	Text      string
	Range     json.RawMessage
	CreatedAt time.Time
}

func excerptsPath(id string) string {
	return "/api/books/" + id + "/excerpts"
}

func excerptBody(href, account, key, text, span string) string {
	return fmt.Sprintf(`{"href":%q,"expectedAccount":%q,"idempotencyKey":%q,"text":%q,"range":%s}`, href, account, key, text, span)
}

func (e env) excerptRequest(t *testing.T, method, path string, c *http.Cookie, payload string) *http.Response {
	t.Helper()
	req := jsonRequest(method, path, payload)
	if c != nil {
		req.AddCookie(c)
	}
	return e.do(t, req)
}

func decodeExcerptResponse[T any](t *testing.T, res *http.Response, status int) T {
	t.Helper()
	requireStatus(t, res, status)
	var value T
	if err := json.Unmarshal([]byte(body(t, res)), &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestExcerptCreateAndListAcrossRestart(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := excerptsPath(id)

	requireJSONError(t, e.get(t, path), http.StatusUnauthorized)
	requireJSONError(t, e.excerptRequest(t, http.MethodPost, path, nil, "invalid"), http.StatusUnauthorized)
	created := decodeExcerptResponse[excerptResponse](t, e.excerptRequest(t, http.MethodPost, path, admin,
		excerptBody(href, adminName, "first", excerptText, excerptRange)), http.StatusCreated)
	if created.ID <= 0 || created.Href != href || created.Text != excerptText ||
		string(created.Range) != excerptRange || created.CreatedAt.IsZero() {
		t.Fatalf("created excerpt = %+v, range = %s", created, created.Range)
	}

	if err := e.store.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := openEnv(t, buildFS(), envOptions{dataDir: e.dataDir})
	got := decodeExcerptResponse[[]excerptResponse](t, restarted.get(t, path, admin), http.StatusOK)
	if len(got) != 1 || got[0].ID != created.ID || got[0].Text != excerptText || got[0].Href != href ||
		string(got[0].Range) != excerptRange || !got[0].CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("persisted excerpts = %+v, want %+v", got, created)
	}
}

func TestExcerptCreateValidatesRangeAndAccount(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := excerptsPath(id)
	post := func(payload string) *http.Response {
		return e.excerptRequest(t, http.MethodPost, path, admin, payload)
	}

	for name, span := range map[string]string{
		"missing offset":  `{"start":{"block":1},"end":{"block":2,"offset":0}}`,
		"null offset":     strings.Replace(excerptRange, `"offset":0`, `"offset":null`, 1),
		"zero block":      strings.Replace(excerptRange, `"block":1`, `"block":0`, 1),
		"unsafe block":    strings.Replace(excerptRange, `"block":2`, `"block":9007199254740992`, 1),
		"unsafe offset":   strings.Replace(excerptRange, `"offset":14`, `"offset":9007199254740992`, 1),
		"negative offset": strings.Replace(excerptRange, `"offset":0`, `"offset":-1`, 1),
		"fraction":        strings.Replace(excerptRange, `"offset":0`, `"offset":0.5`, 1),
		"reversed":        strings.Replace(excerptRange, `"block":1`, `"block":3`, 1),
		"equal":           `{"start":{"block":1,"offset":0},"end":{"block":1,"offset":0}}`,
	} {
		t.Run(name, func(t *testing.T) {
			requireJSONError(t, post(excerptBody(href, adminName, "invalid", excerptText, span)), http.StatusBadRequest)
		})
	}
	requireJSONError(t, post(excerptBody("missing.xhtml", adminName, "invalid", excerptText, excerptRange)), http.StatusBadRequest)
	requireJSONError(t, post(excerptBody(href, "", "invalid", excerptText, excerptRange)), http.StatusBadRequest)
	requireJSONError(t, post(excerptBody(href, "other", "invalid", excerptText, excerptRange)), http.StatusForbidden)
	if got := decodeExcerptResponse[[]excerptResponse](t, e.get(t, path, admin), http.StatusOK); got == nil || len(got) != 0 {
		t.Fatalf("excerpts after rejected writes = %+v, want []", got)
	}
}

func TestExcerptRetriesAreScopedToAccount(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	second := e.importedID(t, admin, fixture(t, "epub3.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	secondHref := readingOrderHref(t, e, second, admin, 0)
	post := func(id string, user *http.Cookie, payload string) *http.Response {
		return e.excerptRequest(t, http.MethodPost, excerptsPath(id), user, payload)
	}
	payload := excerptBody(href, adminName, "key", excerptText, excerptRange)
	now := time.Now().Truncate(time.Millisecond)
	e.store.Now = func() time.Time { return now }
	created := decodeExcerptResponse[excerptResponse](t, post(id, admin, payload), http.StatusCreated)
	if !created.CreatedAt.Equal(now) {
		t.Fatalf("createdAt = %s, want %s", created.CreatedAt, now)
	}
	now = now.Add(time.Second)
	conflicts := []struct{ book, payload string }{
		{id, excerptBody(href, adminName, "key", "Changed", excerptRange)},
		{second, excerptBody(secondHref, adminName, "key", excerptText, excerptRange)},
	}
	for _, conflict := range conflicts {
		res := post(conflict.book, admin, conflict.payload)
		if res.StatusCode != http.StatusConflict || strings.TrimSpace(body(t, res)) != `{"error":"idempotency key already used"}` {
			t.Fatalf("conflicting retry returned status %d or disclosed the original excerpt", res.StatusCode)
		}
	}
	retry := decodeExcerptResponse[excerptResponse](t, post(id, admin, payload), http.StatusCreated)
	if retry.ID != created.ID || !retry.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("retry returned %+v, want original %+v", retry, created)
	}
	theirs := decodeExcerptResponse[excerptResponse](t, post(id, other, excerptBody(href, "other", "key", "Their text", excerptRange)), http.StatusCreated)
	if theirs.ID == created.ID || theirs.Text != "Their text" {
		t.Fatalf("other account's save returned %+v", theirs)
	}
}

func TestExcerptDeletionAndCatalogLifecycle(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	epub := fixture(t, "chapters.epub")
	id := e.importedID(t, admin, epub)
	second := e.importedID(t, admin, fixture(t, "epub3.epub"))
	path := excerptsPath(id)
	href := readingOrderHref(t, e, id, admin, 0)
	create := func(c *http.Cookie, account string) int64 {
		t.Helper()
		res := e.excerptRequest(t, http.MethodPost, path, c, excerptBody(href, account, "key", excerptText, excerptRange))
		return decodeExcerptResponse[excerptResponse](t, res, http.StatusCreated).ID
	}
	list := func(book string, c *http.Cookie, want ...int64) {
		t.Helper()
		got := decodeExcerptResponse[[]excerptResponse](t, e.get(t, excerptsPath(book), c), http.StatusOK)
		if got == nil || len(got) != len(want) || len(want) == 1 && got[0].ID != want[0] {
			t.Fatalf("listed excerpts = %+v, want IDs %v", got, want)
		}
	}
	remove := func(book string, c *http.Cookie, account string, excerpt int64) *http.Response {
		t.Helper()
		return e.excerptRequest(t, http.MethodDelete, fmt.Sprintf("%s/%d", excerptsPath(book), excerpt), c,
			fmt.Sprintf(`{"expectedAccount":%q}`, account))
	}

	mine := create(admin, adminName)
	list(id, other)
	list(second, admin)
	theirs := create(other, "other")
	requireJSONError(t, remove(id, nil, adminName, mine), http.StatusUnauthorized)
	requireJSONError(t, remove(id, admin, "other", mine), http.StatusForbidden)
	requireJSONError(t, remove(id, other, "other", mine), http.StatusNotFound)
	requireJSONError(t, remove(second, admin, adminName, mine), http.StatusNotFound)

	requireStatus(t, e.membership(t, http.MethodDelete, id, admin), http.StatusNoContent)
	list(id, admin, mine)
	requireStatus(t, e.deleteBook(t, id, admin), http.StatusNoContent)
	requireJSONError(t, e.get(t, path, admin), http.StatusNotFound)
	requireJSONError(t, e.get(t, path, other), http.StatusNotFound)
	requireJSONError(t, remove(id, admin, adminName, mine), http.StatusNotFound)
	requireJSONError(t, e.excerptRequest(t, http.MethodPost, path, admin,
		excerptBody(href, adminName, "new", excerptText, excerptRange)), http.StatusNotFound)
	if got := e.importedID(t, admin, epub); got != id {
		t.Fatalf("reimported book = %s, want %s", got, id)
	}
	list(id, admin, mine)
	list(id, other, theirs)

	requireStatus(t, remove(id, admin, adminName, mine), http.StatusNoContent)
	requireStatus(t, e.deleteBook(t, id, admin), http.StatusNoContent)
	e.importedID(t, admin, epub)
	list(id, admin)
	list(id, other, theirs)
}
