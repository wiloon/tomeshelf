package server_test

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

func historyPath(id string) string {
	return fmt.Sprintf("/api/books/%s/history", id)
}

func (e env) postHistory(t *testing.T, id string, c *http.Cookie, payload string) *http.Response {
	t.Helper()
	req := jsonRequest(http.MethodPost, historyPath(id), payload)
	if c != nil {
		req.AddCookie(c)
	}
	return e.do(t, req)
}

func (e env) putHistoryRetention(t *testing.T, id string, c *http.Cookie, payload string) *http.Response {
	t.Helper()
	req := jsonRequest(http.MethodPut, historyPath(id)+"/retention", payload)
	if c != nil {
		req.AddCookie(c)
	}
	return e.do(t, req)
}

func (e env) requireHistoryRetention(t *testing.T, id string, c *http.Cookie, limit int64) {
	t.Helper()
	res := e.get(t, historyPath(id)+"/retention", c)
	requireStatus(t, res, http.StatusOK)
	want := fmt.Sprintf(`{"limit":%d}`, limit)
	if got := strings.TrimSpace(body(t, res)); got != want {
		t.Fatalf("retention response = %s, want %s", got, want)
	}
}

func historyBody(tab string, seq int64, href string, progression float64, source string) string {
	b := saveBody(tab, seq, href, progression, "")
	return b[:len(b)-1] + fmt.Sprintf(`,"source":%q}`, source)
}

type historyEntry struct {
	Locator    json.RawMessage `json:"locator"`
	Source     string          `json:"source"`
	AcceptedAt string          `json:"acceptedAt"`
	WriteOrder int64           `json:"writeOrder"`
}

func (e env) history(t *testing.T, id string, c *http.Cookie) []historyEntry {
	t.Helper()
	res := e.get(t, historyPath(id), c)
	requireStatus(t, res, http.StatusOK)
	var entries []historyEntry
	if err := json.Unmarshal([]byte(body(t, res)), &entries); err != nil {
		t.Fatal(err)
	}
	if entries == nil {
		t.Fatal("history must be a JSON array")
	}
	return entries
}

func TestHistoryCapabilityAndExpectedAccount(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	res := e.get(t, "/api/me", admin)
	requireStatus(t, res, http.StatusOK)
	var identity struct {
		PrivateHistory bool `json:"privateHistory"`
	}
	if err := json.Unmarshal([]byte(body(t, res)), &identity); err != nil || !identity.PrivateHistory {
		t.Fatalf("private history capability = %t, decode error = %v", identity.PrivateHistory, err)
	}

	id := e.importedID(t, admin, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	legacy := historyBody("tab", 1, href, 0.25, "click")
	bound := legacy[:len(legacy)-1] + fmt.Sprintf(`,"expectedAccount":%q}`, me(t, e, admin))
	requireJSONError(t, e.postHistory(t, id, other, bound), http.StatusForbidden)
	if got := e.history(t, id, other); len(got) != 0 {
		t.Fatalf("mismatched account received history: %+v", got)
	}
	requireStatus(t, e.postHistory(t, id, admin, bound), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, other, legacy), http.StatusNoContent)

	getBound := historyPath(id) + "?expectedAccount=admin"
	requireJSONError(t, e.get(t, getBound, other), http.StatusForbidden)
	res = e.get(t, getBound, admin)
	requireStatus(t, res, http.StatusOK)
	if got := res.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("history cache control = %q, want no-store", got)
	}
	if got := e.history(t, id, other); len(got) != 1 {
		t.Fatalf("legacy GET after switching accounts: %+v", got)
	}
}

func TestHistoryListsDistinctMovesInWriteOrder(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	c := e.setup(t)
	id := e.importedID(t, c, fixture(t, "chapters.epub"))
	first := readingOrderHref(t, e, id, c, 0)
	second := readingOrderHref(t, e, id, c, 1)
	if got := e.history(t, id, c); len(got) != 0 {
		t.Fatalf("initial history = %+v", got)
	}

	now := time.UnixMilli(1700000000123)
	e.store.Now = func() time.Time { return now }
	sources := []string{"page-turn", "scroll", "click", "jump-departure", "jump-arrival"}
	for i, source := range sources[:4] {
		requireStatus(t, e.postHistory(t, id, c, historyBody("tab", int64(i+1), first, float64(i)/4, source)), http.StatusNoContent)
	}
	now = now.Add(-1123 * time.Millisecond)
	arrival := fmt.Sprintf(`{"tabId":"tab","sequence":5,"source":"jump-arrival","href":%q,
		"locations":{"progression":0.5,"totalProgression":0.1,"cssSelector":"#block","characterOffset":4},
		"text":{"before":"a","highlight":"b","after":"c"},
		"clicked":{"cssSelector":"#clicked","characterOffset":6,"text":{"before":"d","highlight":"e","after":"f"}}}`, second)
	requireStatus(t, e.postHistory(t, id, c, arrival), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, c, arrival), http.StatusNoContent)
	equivalent := fmt.Sprintf(`{"tabId":"tab","sequence":6,"source":"scroll","href":%q,
		"locations":{"progression":0.7,"cssSelector":"#block","characterOffset":4},
		"clicked":{"cssSelector":"#clicked","characterOffset":6}}`, second)
	requireStatus(t, e.postHistory(t, id, c, equivalent), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, c, historyBody("tab", 6, first, 0, "page-turn")), http.StatusNoContent)

	entries := e.history(t, id, c)
	if len(entries) != len(sources) {
		t.Fatalf("history has %d entries, want %d: %+v", len(entries), len(sources), entries)
	}
	for i, entry := range entries {
		wantTime := "2023-11-14T22:13:20.123Z"
		if i == 0 {
			wantTime = "2023-11-14T22:13:19.000Z"
		}
		if entry.Source != sources[len(sources)-1-i] || entry.AcceptedAt != wantTime ||
			entry.WriteOrder <= 0 || i > 0 && entries[i-1].WriteOrder <= entry.WriteOrder {
			t.Errorf("entry %d has wrong source, acceptance time or order: %+v", i, entry)
		}
	}

	want := fmt.Sprintf(`{"href":%q,
		"locations":{"progression":0.5,"totalProgression":%g,"cssSelector":"#block","characterOffset":4},
		"text":{"before":"a","highlight":"b","after":"c"},
		"clicked":{"cssSelector":"#clicked","characterOffset":6,"text":{"before":"d","highlight":"e","after":"f"}}}`, second, 10139.0/10256)
	var gotLocator, wantLocator map[string]any
	if err := json.Unmarshal(entries[0].Locator, &gotLocator); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &wantLocator); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(gotLocator, wantLocator) {
		t.Errorf("arrival Locator = %s, want %s", entries[0].Locator, want)
	}
	var departure struct {
		Href      string `json:"href"`
		Locations struct {
			Progression float64 `json:"progression"`
		} `json:"locations"`
	}
	if err := json.Unmarshal(entries[1].Locator, &departure); err != nil {
		t.Fatal(err)
	}
	if departure.Href != first || departure.Locations.Progression != 0.75 {
		t.Errorf("departure Locator = %s, want %q at 0.75", entries[1].Locator, first)
	}
}

func TestHistoryRejectsInvalidAppendsBeforeCatalogAccess(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	c := e.setup(t)
	id := e.importedID(t, c, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, c, 0)
	valid := historyBody("tab", 1, href, 0.25, "click")
	for _, tc := range []struct {
		name, payload string
	}{
		{"malformed", valid[:len(valid)-1]},
		{"trailing JSON", valid + ` null`},
		{"unknown field", valid[:len(valid)-1] + `,"typo":true}`},
		{"no source", saveBody("tab", 1, href, 0.25, "")},
		{"unknown source", historyBody("tab", 1, href, 0.25, "restore")},
		{"empty tab", historyBody("", 1, href, 0.25, "click")},
		{"zero sequence", historyBody("tab", 0, href, 0.25, "click")},
		{"negative sequence", historyBody("tab", -1, href, 0.25, "click")},
		{"fractional sequence", strings.Replace(valid, `"sequence":1`, `"sequence":1.5`, 1)},
		{"overflowing sequence", strings.Replace(valid, `"sequence":1`, `"sequence":9223372036854775808`, 1)},
		{"missing sequence", strings.Replace(valid, `"sequence":1,`, "", 1)},
		{"empty href", historyBody("tab", 1, "", 0.25, "click")},
		{"missing progression", strings.Replace(valid, `"progression":0.25`, "", 1)},
		{"progression out of range", historyBody("tab", 1, href, 1.1, "click")},
		{"incomplete anchor", strings.Replace(valid, `"progression":0.25`, `"progression":0.25,"characterOffset":1`, 1)},
		{"invalid clicked", valid[:len(valid)-1] + `,"clicked":{"cssSelector":"#block","characterOffset":-1}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireJSONError(t, e.postHistory(t, absentID, c, tc.payload), http.StatusBadRequest)
			requireJSONError(t, e.postHistory(t, id, c, tc.payload), http.StatusBadRequest)
		})
	}
	requireJSONError(t, e.postHistory(t, id, c, historyBody("tab", 1, "missing.xhtml", 0.25, "click")), http.StatusBadRequest)
	if got := e.history(t, id, c); len(got) != 0 {
		t.Fatalf("invalid appends added %d entries", len(got))
	}
	for _, seq := range []int64{1, math.MaxInt64} {
		payload := historyBody("tab", seq, href, float64(seq%4)/4, "scroll")
		requireStatus(t, e.postHistory(t, id, c, payload), http.StatusNoContent)
	}
	if got := e.history(t, id, c); len(got) != 2 {
		t.Fatalf("corrected and maximum-sequence appends left %d entries", len(got))
	}
}

func TestHistoryFollowsCatalogAvailabilityAndIsPersonal(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	admin := e.setup(t)
	other := e.otherUser(t, "other")
	epub := fixture(t, "chapters.epub")
	id := e.importedID(t, admin, epub)
	second := e.importedID(t, admin, fixture(t, "epub3.epub"))
	href := readingOrderHref(t, e, id, admin, 0)
	secondHref := readingOrderHref(t, e, second, admin, 0)
	next := historyBody("tab", 2, href, 0.5, "scroll")
	requireJSONError(t, e.get(t, historyPath(id)), http.StatusUnauthorized)
	requireJSONError(t, e.postHistory(t, id, nil, "invalid"), http.StatusUnauthorized)

	e.seedZeroMembership(t, id)
	requireStatus(t, e.putHistoryRetention(t, id, admin, `{"limit":2}`), http.StatusNoContent)
	e.requireHistoryRetention(t, id, admin, 2)
	e.requireHistoryRetention(t, id, other, 100)
	e.requireHistoryRetention(t, second, admin, 100)
	requireStatus(t, e.postHistory(t, id, admin, historyBody("tab", 1, href, 0.25, "page-turn")), http.StatusNoContent)
	for _, key := range []struct {
		id   string
		user *http.Cookie
	}{{id, other}, {second, admin}} {
		if got := e.history(t, key.id, key.user); len(got) != 0 {
			t.Fatalf("history leaked to another user or book: %+v", got)
		}
	}
	requireStatus(t, e.postHistory(t, id, other, historyBody("tab", 1, href, 0.75, "click")), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, second, admin, historyBody("tab", 1, secondHref, 0.4, "scroll")), http.StatusNoContent)
	if got := e.history(t, second, admin); len(got) != 1 || got[0].Source != "scroll" {
		t.Fatalf("second book's history = %+v, want one scroll move", got)
	}
	mine, theirs := e.history(t, id, admin), e.history(t, id, other)
	if len(mine) != 1 || mine[0].Source != "page-turn" || len(theirs) != 1 || theirs[0].Source != "click" {
		t.Fatalf("account histories = %+v and %+v", mine, theirs)
	}

	requireStatus(t, e.deleteBook(t, id, admin), http.StatusNoContent)
	requireJSONError(t, e.get(t, historyPath(id), admin), http.StatusNotFound)
	requireJSONError(t, e.get(t, historyPath(id)+"/retention", admin), http.StatusNotFound)
	requireJSONError(t, e.putHistoryRetention(t, id, admin, `{"limit":1}`), http.StatusNotFound)
	requireJSONError(t, e.postHistory(t, id, admin, next), http.StatusNotFound)
	if reimported := e.importedID(t, admin, epub); reimported != id {
		t.Fatalf("identical book reimported as %s, want %s", reimported, id)
	}
	e.requireHistoryRetention(t, id, admin, 2)
	requireStatus(t, e.postHistory(t, id, admin, historyBody("tab", 1, href, 0.9, "scroll")), http.StatusNoContent)
	if got := e.history(t, id, admin); !reflect.DeepEqual(got, mine) {
		t.Fatalf("reimport and stale retry returned %+v, want %+v", got, mine)
	}
	requireStatus(t, e.postHistory(t, id, admin, next), http.StatusNoContent)
	if got := e.history(t, id, admin); len(got) != 2 || got[0].Source != "scroll" {
		t.Fatalf("retry of write rejected during removal returned %+v", got)
	}
}

func TestHistoryAndLegacyResumeWritesAreIndependent(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	c := e.setup(t)
	id := e.importedID(t, c, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, c, 0)
	move := historyBody("tab", 1, href, 0.5, "scroll")

	requireJSONError(t, e.putPosition(t, id, c, move), http.StatusBadRequest)
	requireStatus(t, e.putPosition(t, id, c, saveBody("tab", 1, href, 0.25, "")), http.StatusNoContent)
	before := e.getPosition(t, id, c)
	requireStatus(t, before, http.StatusOK)
	saved := body(t, before)
	if !strings.Contains(saved, `"progression":0.25`) {
		t.Fatalf("resume Locator = %s, want progression 0.25", saved)
	}

	requireStatus(t, e.postHistory(t, id, c, move), http.StatusNoContent)
	entries := e.history(t, id, c)
	if len(entries) != 1 || !strings.Contains(string(entries[0].Locator), `"progression":0.5`) {
		t.Fatalf("history = %+v, want one move at progression 0.5", entries)
	}
	requireStatus(t, e.postHistory(t, id, c, historyBody("other-tab", 1, href, 0.75, "click")), http.StatusNoContent)
	newest := e.history(t, id, c)[:1]
	requireStatus(t, e.putHistoryRetention(t, id, c, `{"limit":1}`), http.StatusNoContent)
	if got := e.history(t, id, c); !reflect.DeepEqual(got, newest) {
		t.Fatalf("history after lowering retention = %+v, want %+v", got, newest)
	}
	requireStatus(t, e.postHistory(t, id, c, move), http.StatusNoContent)
	if got := e.history(t, id, c); !reflect.DeepEqual(got, newest) {
		t.Fatalf("replayed evicted move changed history to %+v", got)
	}
	after := e.getPosition(t, id, c)
	requireStatus(t, after, http.StatusOK)
	if got := body(t, after); got != saved {
		t.Fatalf("resume Locator after retention change = %s, want %s", got, saved)
	}
}

func TestHistoryRetentionAPI(t *testing.T) {
	e := openEnv(t, buildFS(), envOptions{})
	c := e.setup(t)
	id := e.importedID(t, c, fixture(t, "chapters.epub"))
	href := readingOrderHref(t, e, id, c, 0)
	e.requireHistoryRetention(t, id, c, 100)
	requireJSONError(t, e.get(t, historyPath(id)+"/retention"), http.StatusUnauthorized)
	requireJSONError(t, e.putHistoryRetention(t, id, nil, `{"limit":1}`), http.StatusUnauthorized)
	for _, unavailable := range []string{"invalid", strings.Repeat("f", 64)} {
		requireJSONError(t, e.get(t, historyPath(unavailable)+"/retention", c), http.StatusNotFound)
		requireJSONError(t, e.putHistoryRetention(t, unavailable, c, `{"limit":1}`), http.StatusNotFound)
	}
	requireStatus(t, e.putHistoryRetention(t, id, c, `{"limit":1000}`), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, c, historyBody("tab", 1, href, 0.25, "scroll")), http.StatusNoContent)
	requireStatus(t, e.postHistory(t, id, c, historyBody("tab", 2, href, 0.5, "scroll")), http.StatusNoContent)
	before := e.history(t, id, c)
	path := historyPath(id) + "/retention"
	head := jsonRequest(http.MethodHead, path, "")
	head.AddCookie(c)
	headResponse := e.do(t, head)
	requireStatus(t, headResponse, http.StatusOK)
	if got := headResponse.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("retention HEAD Cache-Control = %q", got)
	}
	mismatch := e.get(t, path+"?expectedAccount=other", c)
	requireStatus(t, mismatch, http.StatusForbidden)
	var rejected map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body(t, mismatch)), &rejected); err != nil ||
		rejected["error"] == nil || rejected["limit"] != nil {
		t.Fatalf("mismatched retention returned %v, want an error without a limit", rejected)
	}
	if got := mismatch.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("mismatched retention Cache-Control = %q", got)
	}
	account := me(t, e, c)
	matching := e.get(t, path+"?expectedAccount="+account, c)
	requireStatus(t, matching, http.StatusOK)
	if got := matching.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("matching retention Cache-Control = %q", got)
	}
	want := fmt.Sprintf(`{"limit":1000,"account":%q}`, account)
	if got := strings.TrimSpace(body(t, matching)); got != want {
		t.Fatalf("guarded retention response = %s, want %s", got, want)
	}
	requireJSONError(t, e.putHistoryRetention(t, id, c, `{"limit":1,"expectedAccount":"other"}`), http.StatusForbidden)
	e.requireHistoryRetention(t, id, c, 1000)
	if got := e.history(t, id, c); !reflect.DeepEqual(got, before) {
		t.Fatalf("mismatched account changed history to %+v", got)
	}
	for _, invalid := range []string{
		`{}`, `null`, `[]`, `{"limit":null}`, `{"limit":1.5}`, `{"limit":"1"}`,
		`{"limit":0}`, `{"limit":1001}`, `{"limit":1`, `{"limit":1} null`, `{"limit":1} {}`,
	} {
		t.Run(invalid, func(t *testing.T) {
			requireJSONError(t, e.putHistoryRetention(t, id, c, invalid), http.StatusBadRequest)
			e.requireHistoryRetention(t, id, c, 1000)
			if got := e.history(t, id, c); !reflect.DeepEqual(got, before) {
				t.Fatalf("invalid limit changed history to %+v", got)
			}
		})
	}
	requireStatus(t, e.putHistoryRetention(t, id, c, fmt.Sprintf(`{"limit":1,"expectedAccount":%q}`, account)), http.StatusNoContent)
	e.requireHistoryRetention(t, id, c, 1)
}
