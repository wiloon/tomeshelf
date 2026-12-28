package server_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
	"github.com/wiloon/tomeshelf/internal/store"
)

const excerptText = "One 𐐷 sentence.\nAcross blocks."
const excerptRange = `{"start":{"block":1,"offset":0},"end":{"block":2,"offset":14}}`

type excerptResponse struct {
	ID        int64
	Href      string
	Text      string
	Range     json.RawMessage
	CreatedAt time.Time
	Created   *bool
}

func excerptsPath(id string) string {
	return "/api/books/" + id + "/excerpts"
}

func excerptBody(href, account, key, text, span string) string {
	return fmt.Sprintf(`{"href":%q,"expectedAccount":%q,"idempotencyKey":%q,"text":%q,"range":%s}`, href, account, key, text, span)
}

func (e env) requestJSON(t *testing.T, method, path string, c *http.Cookie, payload string) *http.Response {
	t.Helper()
	req := jsonRequest(method, path, payload)
	if c != nil {
		req.AddCookie(c)
	}
	return e.do(t, req)
}

func decodeJSONResponse[T any](t *testing.T, res *http.Response, status int) T {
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
	requireJSONError(t, e.requestJSON(t, http.MethodPost, path, nil, "invalid"), http.StatusUnauthorized)
	created := decodeJSONResponse[excerptResponse](t, e.requestJSON(t, http.MethodPost, path, admin,
		excerptBody(href, adminName, "first", excerptText, excerptRange)), http.StatusCreated)
	if created.ID <= 0 || created.Href != href || created.Text != excerptText ||
		string(created.Range) != excerptRange || created.CreatedAt.IsZero() {
		t.Fatalf("created excerpt = %+v, range = %s", created, created.Range)
	}

	if err := e.store.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := openEnv(t, buildFS(), envOptions{dataDir: e.dataDir})
	got := decodeJSONResponse[[]excerptResponse](t, restarted.get(t, path, admin), http.StatusOK)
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
		return e.requestJSON(t, http.MethodPost, path, admin, payload)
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
	if got := decodeJSONResponse[[]excerptResponse](t, e.get(t, path, admin), http.StatusOK); got == nil || len(got) != 0 {
		t.Fatalf("excerpts after rejected writes = %+v, want []", got)
	}
}

func TestExcerptListBindsExpectedAccountAcrossCookieSwitch(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	const readerName = "other"
	reader := e.otherUser(t, readerName)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := excerptsPath(id)
	created := decodeJSONResponse[excerptResponse](t, e.requestJSON(t, http.MethodPost, path, reader,
		excerptBody(href, readerName, "key", excerptText, excerptRange)), http.StatusCreated)

	for _, tc := range []struct {
		name, expected string
		status         int
	}{
		{"stale account", adminName, http.StatusForbidden},
		{"current account", readerName, http.StatusOK},
		{"omitted account", "", http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := path
			if tc.expected != "" {
				target += "?" + url.Values{"expectedAccount": {tc.expected}}.Encode()
			}
			res := e.get(t, target, reader)
			if tc.status == http.StatusForbidden {
				requireJSONError(t, res, tc.status)
			} else {
				got := decodeJSONResponse[[]excerptResponse](t, res, tc.status)
				if len(got) != 1 || got[0].ID != created.ID || got[0].Text != excerptText {
					t.Fatalf("excerpts = %+v, want reader's excerpt %+v", got, created)
				}
			}
			if got := res.Header.Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
		})
	}
}

func TestExcerptRetriesAreScopedToAccount(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	second := e.importedID(t, admin, fixture(t, "epub3.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	post := func(id string, user *http.Cookie, payload string) *http.Response {
		return e.requestJSON(t, http.MethodPost, excerptsPath(id), user, payload)
	}
	payload := excerptBody(href, adminName, "key", excerptText, excerptRange)
	now := time.Now().Truncate(time.Millisecond)
	e.store.Now = func() time.Time { return now }
	created := decodeJSONResponse[excerptResponse](t, post(id, admin, payload), http.StatusCreated)
	if !created.CreatedAt.Equal(now) {
		t.Fatalf("createdAt = %s, want %s", created.CreatedAt, now)
	}
	now = now.Add(time.Second)
	conflicts := []struct{ book, payload string }{
		{id, excerptBody(href, adminName, "key", "Changed", excerptRange)},
		{id, excerptBody("missing.xhtml", adminName, "key", excerptText, excerptRange)},
		{second, payload},
	}
	for _, conflict := range conflicts {
		res := post(conflict.book, admin, conflict.payload)
		if res.StatusCode != http.StatusConflict || strings.TrimSpace(body(t, res)) != `{"error":"idempotency key already used"}` {
			t.Fatalf("conflicting retry returned status %d or disclosed the original excerpt", res.StatusCode)
		}
	}
	retry := decodeJSONResponse[excerptResponse](t, post(id, admin, payload), http.StatusCreated)
	if retry.ID != created.ID || !retry.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("retry returned %+v, want original %+v", retry, created)
	}
	theirs := decodeJSONResponse[excerptResponse](t, post(id, other, excerptBody(href, "other", "key", "Their text", excerptRange)), http.StatusCreated)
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
		res := e.requestJSON(t, http.MethodPost, path, c, excerptBody(href, account, "key", excerptText, excerptRange))
		return decodeJSONResponse[excerptResponse](t, res, http.StatusCreated).ID
	}
	list := func(book string, c *http.Cookie, want ...int64) {
		t.Helper()
		got := decodeJSONResponse[[]excerptResponse](t, e.get(t, excerptsPath(book), c), http.StatusOK)
		if got == nil || len(got) != len(want) || len(want) == 1 && got[0].ID != want[0] {
			t.Fatalf("listed excerpts = %+v, want IDs %v", got, want)
		}
	}
	remove := func(book string, c *http.Cookie, account string, excerpt int64) *http.Response {
		t.Helper()
		return e.requestJSON(t, http.MethodDelete, fmt.Sprintf("%s/%d", excerptsPath(book), excerpt), c,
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
	requireJSONError(t, e.requestJSON(t, http.MethodPost, path, admin,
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

func TestExcerptSavesDeduplicateByDocumentAndRange(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := excerptsPath(id)
	post := func(href, key, text, span string) *http.Response {
		return e.requestJSON(t, http.MethodPost, path, admin, excerptBody(href, adminName, key, text, span))
	}
	original := decodeJSONResponse[excerptResponse](t, post(href, "first", excerptText, excerptRange), http.StatusCreated)
	alias := "./" + href + "?query=1#fragment"
	for range 2 {
		got := decodeJSONResponse[excerptResponse](t, post(alias, "alias", "Different selection text", excerptRange), http.StatusCreated)
		if got.ID != original.ID || !got.CreatedAt.Equal(original.CreatedAt) || got.Href != href || got.Text != excerptText ||
			got.Created == nil || *got.Created {
			t.Fatalf("deduplicated save or retry = %+v, want original %+v with created false", got, original)
		}
	}
	if original.Created == nil || !*original.Created {
		t.Fatalf("first save = %+v, want created true", original)
	}
	requireJSONError(t, post(href, "alias", "Different selection text", excerptRange), http.StatusConflict)
	requireJSONError(t, post(alias, "alias", excerptText, excerptRange), http.StatusConflict)
	distinct := strings.Replace(excerptRange, `"offset":14`, `"offset":15`, 1)
	requireJSONError(t, post(alias, "alias", "Different selection text", distinct), http.StatusConflict)
	for _, span := range []string{distinct, strings.Replace(excerptRange, `"block":1`, `"block":2`, 1)} {
		got := decodeJSONResponse[excerptResponse](t, post(href, span, excerptText, span), http.StatusCreated)
		if got.ID == original.ID || got.Created == nil || !*got.Created {
			t.Fatalf("distinct range %s returned %+v", span, got)
		}
	}
	requireStatus(t, e.requestJSON(t, http.MethodDelete, fmt.Sprintf("%s/%d", path, original.ID), admin,
		fmt.Sprintf(`{"expectedAccount":%q}`, adminName)), http.StatusNoContent)
	resaved := decodeJSONResponse[excerptResponse](t, post(alias, "alias", excerptText, excerptRange), http.StatusCreated)
	if resaved.ID == original.ID || resaved.Created == nil || !*resaved.Created {
		t.Fatalf("save after deletion = %+v, want a new excerpt", resaved)
	}
	got := decodeJSONResponse[excerptResponse](t, post(href, "first", excerptText, excerptRange), http.StatusCreated)
	if got.ID != resaved.ID || got.Created == nil || *got.Created {
		t.Fatalf("save using deleted original key = %+v, want resaved excerpt %+v", got, resaved)
	}
}

func TestExcerptPostReplaysMergedKeys(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	alias := href + "#saved"
	if err := e.store.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", e.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, store.Migrations())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(t.Context(), 20); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO reading_excerpts (id, user_id, book_id, idempotency_key, href, text, text_range, created_at)
		SELECT 1, id, ?, 'original', ?, ?, ?, 1000 FROM users WHERE username = ?
		UNION ALL SELECT 2, id, ?, 'duplicate', ?, 'submitted text', ?, 2000 FROM users WHERE username = ?`,
		id, href, excerptText, excerptRange, adminName, id, alias, excerptRange, adminName); err != nil {
		t.Fatal(err)
	}

	upgraded := openEnv(t, buildFS(), envOptions{dataDir: e.dataDir})
	post := func(book, key, href, text, span string) *http.Response {
		return upgraded.requestJSON(t, http.MethodPost, excerptsPath(book), admin, excerptBody(href, adminName, key, text, span))
	}
	for _, req := range []struct{ key, href, text string }{
		{"original", href, excerptText}, {"duplicate", alias, "submitted text"},
	} {
		got := decodeJSONResponse[excerptResponse](t, post(id, req.key, req.href, req.text, excerptRange), http.StatusCreated)
		if got.ID != 1 || got.CreatedAt.UnixMilli() != 1000 || got.Href != href || got.Text != excerptText ||
			got.Created == nil || *got.Created {
			t.Fatalf("retry of %q = %+v, want original with created false", req.key, got)
		}
	}
	second := upgraded.importedID(t, admin, fixture(t, "epub3.epub"))
	requireJSONError(t, post(second, "duplicate", alias, "submitted text", excerptRange), http.StatusConflict)
	requireJSONError(t, post(id, "duplicate", href, "submitted text", excerptRange), http.StatusConflict)
	requireJSONError(t, post(id, "duplicate", alias, excerptText, excerptRange), http.StatusConflict)
	requireJSONError(t, post(id, "duplicate", alias, "submitted text",
		strings.Replace(excerptRange, `"offset":14`, `"offset":15`, 1)), http.StatusConflict)
}
