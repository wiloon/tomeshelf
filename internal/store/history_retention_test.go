package store_test

import (
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/wiloon/tomeshelf/internal/store"
)

func requireRetention(t *testing.T, st *store.Store, user, book string, want int64) {
	t.Helper()
	if got, err := st.LocationHistoryRetention(t.Context(), user, book); err != nil || got != want {
		t.Fatalf("retention for %s/%s = %d, %v, want %d", user, book, got, err, want)
	}
}

func setRetention(t *testing.T, st *store.Store, limit int64) {
	t.Helper()
	if err := st.SetLocationHistoryRetention(t.Context(), "ada", shaShared, limit); err != nil {
		t.Fatal(err)
	}
}

func TestLocationHistoryRetentionMigrationKeepsExistingHistory(t *testing.T) {
	path, db := openAtVersion(t, 17)
	mustExec(t, db, "INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'hash')")
	mustExec(t, db, "INSERT INTO catalog_books (id, title, authors) VALUES (?, 'Shared', '[]')", shaShared)
	mustExec(t, db, "INSERT INTO location_history (user_id, book_id, locator, source, accepted_at) VALUES (1, ?, ?, 'click', 1000)",
		shaShared, `{"Href":"one.xhtml"}`)
	mustExec(t, db, "INSERT INTO location_history_tabs (user_id, book_id, tab_id, highest_sequence) VALUES (1, ?, 'tab', 3)", shaShared)
	st, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	requireRetention(t, st, "ada", shaShared, 100)
	appendHistory(t, st, "tab", 3, store.ReadingPosition{Href: "stale.xhtml"})
	if got := listHistory(t, st); len(got) != 1 || got[0].Locator.Href != "one.xhtml" || got[0].Source != "click" {
		t.Fatalf("history after migration and replay = %+v, want the original click", got)
	}
}

func TestLocationHistoryRetentionPrunesByWriteOrder(t *testing.T) {
	st, _ := historyStore(t)
	requireRetention(t, st, "ada", shaShared, 100)
	setRetention(t, st, 1000)
	requireRetention(t, st, "ada", shaShared, 1000)
	for i := int64(1); i <= 103; i++ {
		st.Now = func() time.Time { return time.Unix(200-i, 0) }
		appendHistory(t, st, "tab", i, store.ReadingPosition{Href: "one.xhtml", Progression: float64(i) / 103})
	}
	before := listHistory(t, st)
	if len(before) != 103 {
		t.Fatalf("custom retention kept %d entries, want 103", len(before))
	}
	setRetention(t, st, 2)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before[:2]) {
		t.Fatal("lowering retention did not keep the newest two entries by write order")
	}
	setRetention(t, st, 1)
	requireRetention(t, st, "ada", shaShared, 1)
	setRetention(t, st, 1000)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before[:1]) {
		t.Fatal("increasing retention restored evicted entries")
	}
	appendHistory(t, st, "tab", 104, store.ReadingPosition{Href: "two.xhtml"})
	if got := listHistory(t, st); len(got) != 2 || got[0].Locator.Href != "two.xhtml" || !reflect.DeepEqual(got[1], before[0]) {
		t.Fatalf("future append under increased retention = %+v", got)
	}
}

func TestLocationHistoryRetentionRejectsOutOfRangeLimits(t *testing.T) {
	st, _ := historyStore(t)
	setRetention(t, st, 2)
	appendHistory(t, st, "tab", 1, store.ReadingPosition{Href: "one.xhtml"})
	appendHistory(t, st, "tab", 2, store.ReadingPosition{Href: "two.xhtml"})
	before := listHistory(t, st)
	for _, invalid := range []int64{0, 1001} {
		if err := st.SetLocationHistoryRetention(t.Context(), "ada", shaShared, invalid); !errors.Is(err, store.ErrBadHistoryRetention) {
			t.Fatalf("setting retention to %d returned %v", invalid, err)
		}
	}
	requireRetention(t, st, "ada", shaShared, 2)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before) {
		t.Fatal("an invalid limit changed history")
	}
}

func TestLocationHistoryRetentionPruneFailureRollsBackOverride(t *testing.T) {
	st, path := historyStore(t)
	setRetention(t, st, 3)
	appendHistory(t, st, "tab", 1, store.ReadingPosition{Href: "one.xhtml"})
	appendHistory(t, st, "tab", 2, store.ReadingPosition{Href: "two.xhtml"})
	before := listHistory(t, st)
	failHistoryPrune(t, path)
	err := st.SetLocationHistoryRetention(t.Context(), "ada", shaShared, 1)
	if err == nil || !strings.Contains(err.Error(), "injected history prune failure") {
		t.Errorf("update error = %v, want prune failure", err)
	}
	requireRetention(t, st, "ada", shaShared, 3)
	if got := listHistory(t, st); !reflect.DeepEqual(got, before) {
		t.Fatal("failed update changed history")
	}
}

func TestLocationHistoryRetentionConcurrentDecreaseAndAppend(t *testing.T) {
	st, _ := historyStore(t)
	ctx := t.Context()
	setRetention(t, st, 1000)
	appendHistory(t, st, "tab", 1, store.ReadingPosition{Href: "1.xhtml"})

	start := make(chan struct{})
	results := make(chan error, 2)
	go func() {
		<-start
		for i := int64(2); i <= 20; i++ {
			locator := store.ReadingPosition{Href: fmt.Sprintf("%d.xhtml", i)}
			if err := st.AppendLocationHistory(ctx, "ada", shaShared, "tab", i, locator, "scroll"); err != nil {
				results <- err
				return
			}
		}
		results <- nil
	}()
	go func() {
		<-start
		results <- st.SetLocationHistoryRetention(ctx, "ada", shaShared, 2)
	}()
	close(start)
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	requireRetention(t, st, "ada", shaShared, 2)
	if got := listHistory(t, st); len(got) != 2 || got[0].Locator.Href != "20.xhtml" || got[1].Locator.Href != "19.xhtml" {
		t.Fatalf("history after concurrent update and appends = %+v", got)
	}
}
