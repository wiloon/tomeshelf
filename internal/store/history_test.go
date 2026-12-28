package store_test

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/wiloon/tomeshelf/internal/store"
)

func TestLocationHistoryMigrationAndOrdering(t *testing.T) {
	ctx := context.Background()
	path, db := openAtVersion(t, 16)
	mustExec(t, db, "INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'hash')")
	mustExec(t, db, "INSERT INTO catalog_books (id, title, authors) VALUES (?, 'Shared', '[]')", shaShared)
	mustExec(t, db, "INSERT INTO reading_positions (user_id, book_id, href, progression, total_progression) VALUES (1, ?, 'resume.xhtml', 0.5, 0.25)", shaShared)
	st, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if got, err := st.ReadingPosition(ctx, "ada", shaShared); err != nil || got.Href != "resume.xhtml" || got.Progression != 0.5 || got.TotalProgression != 0.25 {
		t.Fatalf("resume after migration = %+v, %v", got, err)
	}
	if got, err := st.ListLocationHistory(ctx, "ada", shaShared); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("history on upgrade = %+v, %v, want an empty list", got, err)
	}
	now := time.Unix(500, 123_000_000).UTC()
	want := []store.LocationHistoryEntry{
		{Locator: store.ReadingPosition{
			Href: "one.xhtml", Progression: 0.25, TotalProgression: 0.125,
			CSSSelector: new(`[data-tomeshelf-block="1"]`), CharacterOffset: new(int64(0)),
			TextBefore: new("before"), TextHighlight: new("first"), TextAfter: new("after"),
			Clicked: &store.ClickedCharacter{
				CSSSelector: new(`[data-tomeshelf-block="2"]`), CharacterOffset: new(int64(7)),
				TextBefore: new("left"), TextHighlight: new("clicked"), TextAfter: new("right"),
			},
		}, Source: "click", AcceptedAt: now},
		{Locator: store.ReadingPosition{Href: "two.xhtml"}, Source: "turn", AcceptedAt: now},
		{Locator: store.ReadingPosition{Href: "one.xhtml"}, Source: "jump", AcceptedAt: now.Add(-time.Minute)},
	}
	for i, entry := range want {
		st.Now = func() time.Time { return entry.AcceptedAt }
		if err := st.AppendLocationHistory(ctx, "ada", shaShared, "tab", int64(i+1), entry.Locator, entry.Source); err != nil {
			t.Fatal(err)
		}
	}
	got, err := st.ListLocationHistory(ctx, "ada", shaShared)
	if err != nil || len(got) != len(want) {
		t.Fatalf("history = %+v, %v", got, err)
	}
	for i, entry := range got {
		if entry.WriteOrder <= 0 || i > 0 && got[i-1].WriteOrder <= entry.WriteOrder {
			t.Fatalf("invalid write order in %+v", got)
		}
		expected := want[len(want)-1-i]
		expected.WriteOrder = entry.WriteOrder
		if !reflect.DeepEqual(entry, expected) {
			t.Fatalf("entry %d = %+v, want %+v", i, entry, expected)
		}
	}
}

func historyStore(t *testing.T) (*store.Store, string) {
	t.Helper()
	st, path := openStore(t)
	if _, err := st.CreateAdmin(t.Context(), "ada", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddBook(t.Context(), "ada", store.Book{ID: shaShared, Title: "Shared"}); err != nil {
		t.Fatal(err)
	}
	return st, path
}

func appendHistory(t *testing.T, st *store.Store, tab string, sequence int64, locator store.ReadingPosition) {
	t.Helper()
	if err := st.AppendLocationHistory(t.Context(), "ada", shaShared, tab, sequence, locator, tab); err != nil {
		t.Fatal(err)
	}
}

func listHistory(t *testing.T, st *store.Store) []store.LocationHistoryEntry {
	t.Helper()
	got, err := st.ListLocationHistory(t.Context(), "ada", shaShared)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestLocationHistoryCoalescesOnlyAdjacentEquivalentLocators(t *testing.T) {
	st, _ := historyStore(t)
	original := store.ReadingPosition{
		Href: "one.xhtml", Progression: 0.2, TotalProgression: 0.1,
		CSSSelector: new("p"), CharacterOffset: new(int64(3)), TextHighlight: new("anchor"),
		Clicked: &store.ClickedCharacter{CSSSelector: new("p"), CharacterOffset: new(int64(5)), TextHighlight: new("clicked")},
	}
	st.Now = func() time.Time { return time.Unix(50, 0) }
	appendHistory(t, st, "first", 1, original)
	before := listHistory(t, st)
	st.Now = func() time.Time { return time.Unix(100, 0) }
	relayout := original
	relayout.Progression, relayout.TotalProgression, relayout.TextHighlight = 0.8, 0.4, new("changed quote")
	appendHistory(t, st, "second", 2, relayout)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before) {
		t.Fatalf("coalescing changed the entry: got %+v, want %+v", got, before)
	}

	clickedElsewhere := relayout
	clickedElsewhere.Clicked = &store.ClickedCharacter{CSSSelector: new("p"), CharacterOffset: new(int64(6))}
	appendHistory(t, st, "first", 2, clickedElsewhere)
	progression := store.ReadingPosition{Href: "image.xhtml", Progression: 0.25}
	for _, sequence := range []int64{2, 1} {
		appendHistory(t, st, "second", sequence, progression)
	}
	if got := listHistory(t, st); len(got) != 2 || !reflect.DeepEqual(got[0].Locator, clickedElsewhere) {
		t.Fatalf("changed clicked character or replay after coalescing: %+v", got)
	}

	appendHistory(t, st, "second", 3, original)
	appendHistory(t, st, "second", 4, progression)
	progression.TotalProgression = 0.4
	appendHistory(t, st, "second", 5, progression)
	progression.Progression = 0.5
	appendHistory(t, st, "second", 6, progression)
	if got := listHistory(t, st); len(got) != 5 || got[0].Locator.Progression != 0.5 ||
		got[1].Locator.Progression != 0.25 || !reflect.DeepEqual(got[2].Locator, original) {
		t.Fatalf("progression-only moves or non-adjacent revisit: %+v", got)
	}

	quote := store.ReadingPosition{Href: "one.xhtml", TextHighlight: new("quote")}
	appendHistory(t, st, "second", 7, quote)
	quote.Progression = 0.75
	appendHistory(t, st, "second", 8, quote)
	quote.TextBefore = new("")
	appendHistory(t, st, "second", 9, quote)
	if got := listHistory(t, st); len(got) != 7 || !reflect.DeepEqual(got[0].Locator, quote) ||
		got[1].Locator.Progression != 0 {
		t.Fatalf("quote-only moves or changed quote context: %+v", got)
	}
}

func failHistoryPrune(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	mustExec(t, db, `CREATE TRIGGER fail_history_prune BEFORE DELETE ON location_history
		BEGIN SELECT RAISE(ABORT, 'injected history prune failure'); END`)
	return db
}

func TestLocationHistoryPruneFailureRollsBackEntryAndSequence(t *testing.T) {
	st, path := historyStore(t)
	ctx := t.Context()
	locator := store.ReadingPosition{Href: "one.xhtml"}
	st.Now = func() time.Time { return time.Unix(100, 0) }
	appendHistory(t, st, "evicted", 1, locator)
	for i := 1; i < 100; i++ {
		locator.Progression = float64(i) / 100
		appendHistory(t, st, "main", int64(i), locator)
	}
	before := listHistory(t, st)
	if len(before) != 100 {
		t.Fatalf("history before pruning has %d entries, want 100", len(before))
	}

	db := failHistoryPrune(t, path)
	st.Now = func() time.Time { return time.Unix(50, 0) }
	locator.Progression = 1
	err := st.AppendLocationHistory(ctx, "ada", shaShared, "main", 100, locator, "main")
	if err == nil || !strings.Contains(err.Error(), "injected history prune failure") {
		t.Fatalf("append error = %v, want prune failure", err)
	}
	if got := listHistory(t, st); !reflect.DeepEqual(got, before) {
		t.Fatal("history changed during the failed append")
	}
	mustExec(t, db, "DROP TRIGGER fail_history_prune")
	appendHistory(t, st, "main", 100, locator)
	got := listHistory(t, st)
	if len(got) != 100 || got[0].Locator.Progression != 1 || !reflect.DeepEqual(got[1:], before[:99]) {
		t.Fatal("retry did not keep exactly the latest 100 moves by write order")
	}
	appendHistory(t, st, "evicted", 1, store.ReadingPosition{Href: "stale.xhtml"})
	if after := listHistory(t, st); !reflect.DeepEqual(after, got) {
		t.Fatal("replayed sequence changed history after its entry was evicted")
	}
}

func TestLocationHistoryCatalogLifecycleAndIsolation(t *testing.T) {
	st, _ := historyStore(t)
	ctx := t.Context()
	if err := st.RemoveMembership(ctx, "ada", shaShared); err != nil {
		t.Fatal(err)
	}
	if got := listHistory(t, st); len(got) != 0 {
		t.Fatalf("available book with no memberships has history: %+v", got)
	}
	setRetention(t, st, 2)
	if _, err := st.CreateMember(ctx, "bob", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddBook(ctx, "ada", store.Book{ID: shaOwn, Title: "Own"}); err != nil {
		t.Fatal(err)
	}
	scopes := []struct{ user, book, href string }{
		{"ada", shaShared, "ada-shared.xhtml"},
		{"bob", shaShared, "bob-shared.xhtml"},
		{"ada", shaOwn, "ada-own.xhtml"},
	}
	for _, scope := range scopes {
		locator := store.ReadingPosition{Href: scope.href}
		if err := st.AppendLocationHistory(ctx, scope.user, scope.book, "tab", 7, locator, "jump"); err != nil {
			t.Fatal(err)
		}
	}
	for _, scope := range scopes {
		got, err := st.ListLocationHistory(ctx, scope.user, scope.book)
		if err != nil || len(got) != 1 || got[0].Locator.Href != scope.href {
			t.Fatalf("history for %s at %s = %+v, %v", scope.user, scope.href, got, err)
		}
	}
	requireRetention(t, st, "bob", shaShared, 100)
	requireRetention(t, st, "ada", shaOwn, 100)
	before := listHistory(t, st)
	if err := st.DeleteCatalogBook(ctx, shaShared); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ListLocationHistory(ctx, "ada", shaShared); !errors.Is(err, store.ErrUnknownBook) {
		t.Fatalf("list removed book = %v, want ErrUnknownBook", err)
	}
	if _, err := st.LocationHistoryRetention(ctx, "ada", shaShared); !errors.Is(err, store.ErrUnknownBook) {
		t.Fatalf("get removed book's limit = %v, want ErrUnknownBook", err)
	}
	if err := st.SetLocationHistoryRetention(ctx, "ada", shaShared, 1); !errors.Is(err, store.ErrUnknownBook) {
		t.Fatalf("set removed book's limit = %v, want ErrUnknownBook", err)
	}
	changed := store.ReadingPosition{Href: "changed.xhtml"}
	if err := st.AppendLocationHistory(ctx, "ada", shaShared, "tab", 8, changed, "jump"); !errors.Is(err, store.ErrUnknownBook) {
		t.Fatalf("append to removed book = %v, want ErrUnknownBook", err)
	}
	if _, err := st.AddBook(ctx, "ada", store.Book{ID: shaShared, Title: "Reimported"}); err != nil {
		t.Fatal(err)
	}
	requireRetention(t, st, "ada", shaShared, 2)
	appendHistory(t, st, "tab", 7, changed)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before) {
		t.Fatalf("history after reimport and replay = %+v, want %+v", got, before)
	}
	appendHistory(t, st, "tab", 8, changed)
	if got := listHistory(t, st); len(got) != 2 || got[0].Locator.Href != changed.Href {
		t.Fatalf("sequence rejected during removal did not succeed after reimport: %+v", got)
	}
}
