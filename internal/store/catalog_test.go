package store_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/wiloon/tomeshelf/internal/store"
)

func TestSharedCatalogAndBookshelfMemberships(t *testing.T) {
	ctx := context.Background()
	st, path := openStore(t)
	if _, err := st.CreateAdmin(ctx, "ada", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateMember(ctx, "bob", "hash"); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mustExec(t, db, `INSERT INTO catalog_books (id,title,authors) VALUES (?, 'Shared', '[]')`, shaShared)
	for _, user := range []string{"ada", "bob"} {
		books, err := st.Catalog(ctx, user)
		if err != nil || len(books) != 1 {
			t.Fatalf("catalog for %s = %v, %v", user, books, err)
		}
		b := books[0]
		if b.ID != shaShared || b.Title != "Shared" || b.InBookshelf || b.ImportedAt != nil || b.Authors == nil || len(b.Authors) != 0 {
			t.Fatalf("zero-membership book = %+v", b)
		}
	}
	for i, user := range []string{"ada", "bob"} {
		progress := float64(i) / 2
		position := store.ReadingPosition{Href: "one.xhtml", TotalProgression: progress}
		if result, err := st.SaveReadingPosition(ctx, user, shaShared, "same-tab", 2, position); err != nil || result != store.PositionSaved {
			t.Fatalf("save for %s = %v, %v", user, result, err)
		}
	}
	for i, user := range []string{"ada", "bob"} {
		for _, seq := range []int64{1, 2} {
			if result, err := st.SaveReadingPosition(ctx, user, shaShared, "same-tab", seq, store.ReadingPosition{Href: "two.xhtml"}); err != nil || result != store.PositionIgnored {
				t.Fatalf("stale save for %s = %v, %v", user, result, err)
			}
		}
		if got, err := st.ReadingPosition(ctx, user, shaShared); err != nil || got.Href != "one.xhtml" || got.TotalProgression != float64(i)/2 {
			t.Fatalf("position for %s = %+v, %v", user, got, err)
		}
	}
	for _, request := range []struct{ user, id string }{{"missing", shaShared}, {"ada", shaOwn}} {
		if _, err := st.SaveReadingPosition(ctx, request.user, request.id, "same-tab", 2, store.ReadingPosition{}); !errors.Is(err, store.ErrUnknownBook) {
			t.Fatalf("unavailable save = %v", err)
		}
	}

	for id, want := range map[string]bool{shaShared: true, shaOwn: false} {
		if got, err := st.BookFileNamed(ctx, id); err != nil || got != want {
			t.Fatalf("BookFileNamed(%s) = %v, %v; want %v", id, got, err, want)
		}
	}
	for i, user := range []string{"ada", "bob"} {
		st.Now = func() time.Time { return time.Unix(int64(100+i), 0) }
		if _, err := st.AddBook(ctx, user, store.Book{ID: shaShared, Title: "Shared"}); err != nil {
			t.Fatal(err)
		}
		if _, err := st.AddBook(ctx, user, store.Book{ID: shaShared, Title: "Shared"}); !errors.Is(err, store.ErrBookExists) {
			t.Fatalf("duplicate import: %v", err)
		}
	}
	for table, want := range map[string]int{"catalog_books": 1, "bookshelf_memberships": 2} {
		var count int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != want {
			t.Fatalf("%s rows = %d, %v; want %d", table, count, err, want)
		}
	}
	if _, err := st.AddBook(ctx, "missing", store.Book{ID: shaOwn, Title: "Orphan"}); err == nil {
		t.Fatal("import for missing user succeeded")
	}
	if named, err := st.BookFileNamed(ctx, shaOwn); err != nil || named {
		t.Fatalf("failed import left catalog reference: %v, %v", named, err)
	}
}
