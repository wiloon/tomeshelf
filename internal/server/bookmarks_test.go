package server_test

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
	"github.com/wiloon/tomeshelf/internal/store"
)

type bookmarkResponse struct {
	ID      int64           `json:"id"`
	Locator json.RawMessage `json:"locator"`
}

func bookmarkBody(account, requestID, locator string) string {
	return fmt.Sprintf(`{"expectedAccount":%q,"requestId":%q,"locator":%s}`, account, requestID, locator)
}

func requireBookmarkLocator(t *testing.T, got json.RawMessage, want string) {
	t.Helper()
	var actual, expected any
	if err := json.Unmarshal(got, &actual); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatalf("locator = %s, want %s", got, want)
	}
}

func TestBookmarksCreateAndList(t *testing.T) {
	for _, version := range []string{"fresh", "upgrade"} {
		t.Run(version, func(t *testing.T) {
			dir := t.TempDir()
			if version == "upgrade" {
				db, err := sql.Open("sqlite", filepath.Join(dir, "tomeshelf.db"))
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				provider, err := goose.NewProvider(goose.DialectSQLite3, db, store.Migrations())
				if err != nil {
					t.Fatal(err)
				}
				if _, err := provider.UpTo(t.Context(), 19); err != nil {
					t.Fatal(err)
				}
			}
			checkBookmarkCreation(t, openEnv(t, buildFS(), envOptions{dataDir: dir}))
		})
	}
}

func checkBookmarkCreation(t *testing.T, e env) {
	t.Helper()
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := "/api/books/" + id + "/bookmarks"
	query := "?expectedAccount=" + adminName
	list := func() []bookmarkResponse {
		return decodeJSONResponse[[]bookmarkResponse](t, e.get(t, path+query, admin), http.StatusOK)
	}

	if got := list(); got == nil || len(got) != 0 {
		t.Fatalf("initial bookmarks = %v, want []", got)
	}
	locator := fmt.Sprintf(`{"href":%q,"locations":{"progression":0}}`, href)
	post := func(key, submitted string) *http.Response {
		return e.requestJSON(t, http.MethodPost, path, admin, bookmarkBody(adminName, key, submitted))
	}
	requireJSONError(t, post("", locator), http.StatusBadRequest)
	requireJSONError(t, post("key", `{"href":"missing.xhtml","locations":{"progression":0}}`), http.StatusBadRequest)
	created := decodeJSONResponse[bookmarkResponse](t, post("key", locator), http.StatusOK)
	requireBookmarkLocator(t, created.Locator, fmt.Sprintf(`{"href":%q,"locations":{"progression":0,"totalProgression":0}}`, href))
	e = openEnv(t, buildFS(), envOptions{dataDir: e.dataDir})
	if got := list(); created.ID == 0 || !reflect.DeepEqual(got, []bookmarkResponse{created}) {
		t.Fatalf("listed bookmarks = %+v, want %+v", got, created)
	}
}

func TestBookmarkAccountGuards(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	identity := decodeJSONResponse[struct {
		PrivateBookmarks bool `json:"privateBookmarks"`
	}](t, e.get(t, "/api/me", admin), http.StatusOK)
	if !identity.PrivateBookmarks {
		t.Error("/api/me must advertise privateBookmarks")
	}
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	path := "/api/books/" + id + "/bookmarks"
	locator := fmt.Sprintf(`{"href":%q,"locations":{"progression":0}}`, readingOrderHref(t, e, id, admin, 0))
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		t.Run(method, func(t *testing.T) {
			target := path
			if method == http.MethodDelete {
				target += "/1"
			}
			for _, tc := range []struct {
				session *http.Cookie
				account string
				status  int
			}{{nil, adminName, 401}, {admin, "", 400}, {admin, "other", 403}} {
				url, payload := target, ""
				if method == http.MethodPost {
					payload = bookmarkBody(tc.account, "key", locator)
				} else if tc.account != "" {
					url += "?expectedAccount=" + tc.account
				}
				res := e.requestJSON(t, method, url, tc.session, payload)
				requireJSONError(t, res, tc.status)
				if got := res.Header.Get("Cache-Control"); got != "no-store" {
					t.Errorf("Cache-Control = %q, want no-store", got)
				}
			}
		})
	}
}

func TestBookmarkNormalizedConcurrentRetries(t *testing.T) {
	e := newEnv(t, buildFS())
	admin := e.setup(t)
	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	path := "/api/books/" + id + "/bookmarks"
	locator := func(progression float64, extra string) string {
		return fmt.Sprintf(`{"href":%q,"locations":{"progression":%g%s}}`, href, progression, extra)
	}
	start := make(chan struct{})
	replies := make(chan *http.Response, 3)
	for _, extra := range []string{"", `,"totalProgression":0.9`, `,"totalProgression":0.1`} {
		go func() {
			<-start
			replies <- e.requestJSON(t, http.MethodPost, path, admin, bookmarkBody(adminName, "key", locator(0.5, extra)))
		}()
	}
	close(start)
	first := decodeJSONResponse[bookmarkResponse](t, <-replies, http.StatusOK)
	requireBookmarkLocator(t, first.Locator, locator(0.5, fmt.Sprintf(`,"totalProgression":%g`, 5011.0/10256)))
	for range 2 {
		if got := decodeJSONResponse[bookmarkResponse](t, <-replies, http.StatusOK); !reflect.DeepEqual(got, first) {
			t.Fatalf("retry = %+v, want %+v", got, first)
		}
	}
	requireJSONError(t, e.requestJSON(t, http.MethodPost, path, admin,
		bookmarkBody(adminName, "key", locator(0.6, ""))), http.StatusConflict)
	list := decodeJSONResponse[[]bookmarkResponse](t, e.get(t, path+"?expectedAccount="+adminName, admin), http.StatusOK)
	if !reflect.DeepEqual(list, []bookmarkResponse{first}) {
		t.Fatalf("listed bookmarks = %+v, want %+v", list, first)
	}
}

func TestBookmarkCatalogAndHistoryLifecycle(t *testing.T) {
	e := newEnv(t, buildFS())
	admin, other := e.setup(t), e.otherUser(t, "other")
	epub := fixture(t, "chapters.epub")
	id := e.importedID(t, admin, epub)
	second := e.importedID(t, admin, fixture(t, "epub3.epub"))
	path := func(book string) string { return "/api/books/" + book + "/bookmarks" }
	query := func(account string) string { return "?expectedAccount=" + account }
	post := func(book string, c *http.Cookie, account, key, locator string) *http.Response {
		return e.requestJSON(t, http.MethodPost, path(book), c, bookmarkBody(account, key, locator))
	}
	list := func(book string, c *http.Cookie, account string, want ...bookmarkResponse) {
		t.Helper()
		got := decodeJSONResponse[[]bookmarkResponse](t, e.get(t, path(book)+query(account), c), http.StatusOK)
		if got == nil || len(got) != len(want) || len(want) > 0 && !reflect.DeepEqual(got, want) {
			t.Fatalf("%s bookmarks in %s = %+v, want %+v", account, book, got, want)
		}
	}
	remove := func(book string, c *http.Cookie, account string, bookmarkID int64) *http.Response {
		t.Helper()
		return e.requestJSON(t, http.MethodDelete, fmt.Sprintf("%s/%d%s", path(book), bookmarkID, query(account)), c, "")
	}

	href := readingOrderHref(t, e, id, admin, 0)
	precise := fmt.Sprintf(`{"href":%q,"locations":{"progression":0.5,"cssSelector":"#line","characterOffset":4},
		"text":{"before":"a","highlight":"word","after":"b"},
		"clicked":{"cssSelector":"#clicked","characterOffset":0,"text":{"before":"c","highlight":"click","after":"d"}}}`, href)
	move := fmt.Sprintf(`{"tabId":"tab","sequence":1,"source":"click",%s`, precise[1:])
	requireStatus(t, e.postHistory(t, id, admin, move), http.StatusNoContent)
	copied := e.history(t, id, admin)[0].Locator
	prior := decodeJSONResponse[bookmarkResponse](t, post(id, admin, adminName, "prior", precise), http.StatusOK)
	requireStatus(t, e.putHistoryRetention(t, id, admin, `{"limit":1}`), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, admin, historyBody("tab", 2, href, 0.75, "scroll")), http.StatusNoContent)
	history := e.history(t, id, admin)
	if len(history) != 1 || reflect.DeepEqual(history[0].Locator, copied) {
		t.Fatalf("original history entry was not pruned: %+v", history)
	}
	requireStatus(t, e.membership(t, http.MethodDelete, id, admin), http.StatusNoContent)
	list(id, admin, adminName, prior)
	mine := decodeJSONResponse[bookmarkResponse](t, post(id, admin, adminName, "key", string(copied)), http.StatusOK)
	requireBookmarkLocator(t, mine.Locator, string(copied))
	requireStatus(t, remove(id, admin, adminName, prior.ID), http.StatusNoContent)
	list(id, other, "other")
	list(second, admin, adminName)
	secondHref := readingOrderHref(t, e, second, admin, 0)
	secondLocator := fmt.Sprintf(`{"href":%q,"locations":{"progression":0.2}}`, secondHref)
	secondBookmark := decodeJSONResponse[bookmarkResponse](t, post(second, admin, adminName, "key", secondLocator), http.StatusOK)
	theirs := decodeJSONResponse[bookmarkResponse](t, post(id, other, "other", "key", precise), http.StatusOK)
	requireStatus(t, remove(id, other, "other", mine.ID), http.StatusNoContent)
	requireStatus(t, remove(second, admin, adminName, mine.ID), http.StatusNoContent)
	extra := decodeJSONResponse[bookmarkResponse](t, post(id, admin, adminName, "extra", precise), http.StatusOK)
	requireStatus(t, e.putPosition(t, id, admin, saveBody("tab", 1, href, 0.25, "")), http.StatusNoContent)
	requireStatus(t, remove(id, admin, adminName, extra.ID), http.StatusNoContent)
	requireStatus(t, remove(id, admin, adminName, extra.ID), http.StatusNoContent)
	resume := e.getPosition(t, id, admin)
	requireStatus(t, resume, http.StatusOK)
	requireBookmarkLocator(t, json.RawMessage(body(t, resume)), fmt.Sprintf(`{"href":%q,"locations":{"progression":0.25,"totalProgression":%g}}`, href, 2505.5/10256))
	if got := e.history(t, id, admin); !reflect.DeepEqual(got, history) {
		t.Fatalf("history after bookmark deletion = %+v, want %+v", got, history)
	}
	list(id, admin, adminName, mine)
	list(second, admin, adminName, secondBookmark)
	requireStatus(t, e.deleteBook(t, id, admin), http.StatusNoContent)
	requireJSONError(t, e.get(t, path(id)+query(adminName), admin), http.StatusNotFound)
	requireJSONError(t, post(id, admin, adminName, "key", precise), http.StatusNotFound)
	requireJSONError(t, remove(id, admin, adminName, mine.ID), http.StatusNotFound)
	if got := e.importedID(t, admin, epub); got != id {
		t.Fatalf("reimported book = %s, want %s", got, id)
	}
	list(id, admin, adminName, mine)
	list(id, other, "other", theirs)
}
