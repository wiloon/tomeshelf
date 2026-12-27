package store_test

import (
	"context"
	"reflect"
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
