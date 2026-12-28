package store_test

import (
	"fmt"
	"path/filepath"
	"sync"
	"testing"

	"github.com/wiloon/tomeshelf/internal/store"
	"github.com/wiloon/tomeshelf/internal/store/dbq"
)

func TestConcurrentExcerptSavesShareOneRow(t *testing.T) {
	ctx := t.Context()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "tomeshelf.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if _, err := st.CreateAdmin(ctx, "ada", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddBook(ctx, "ada", store.Book{ID: shaOwn, Title: "Book"}); err != nil {
		t.Fatal(err)
	}

	content := store.ExcerptContent{
		Href: "text/a.xhtml", Text: "text", Range: store.ExcerptRange{
			Start: store.ExcerptEndpoint{Block: 1}, End: store.ExcerptEndpoint{Block: 1, Offset: 4},
		},
	}
	const saves = 8
	var wg sync.WaitGroup
	start := make(chan struct{})
	results := make(chan store.SaveReadingExcerptResult, saves)
	for i := range saves {
		wg.Go(func() {
			<-start
			result, err := st.CreateReadingExcerpt(ctx, "ada", shaOwn, fmt.Sprint(i), content, func() error { return nil })
			if err != nil {
				t.Error(err)
				return
			}
			results <- result
		})
	}
	close(start)
	wg.Wait()
	close(results)
	rows, err := st.ListReadingExcerpts(ctx, "ada", shaOwn)
	if err != nil || len(rows) != 1 {
		t.Fatalf("concurrent saves left %d rows, err = %v, want one row", len(rows), err)
	}
	created := 0
	for result := range results {
		if result.ReadingExcerpt != rows[0] {
			t.Errorf("concurrent save returned %+v, want %+v", result.ReadingExcerpt, rows[0])
		}
		if result.Created {
			created++
		}
	}
	if created != 1 {
		t.Errorf("%d concurrent saves reported creation, want one", created)
	}

	if _, err := st.AddBook(ctx, "ada", store.Book{ID: shaShared, Title: "Second book"}); err != nil {
		t.Fatal(err)
	}
	second, err := st.CreateReadingExcerpt(ctx, "ada", shaShared, "second-book", content, func() error { return nil })
	if err != nil || !second.Created || second.ID == rows[0].ID {
		t.Fatalf("same range in a different book = %+v, err = %v, want a new excerpt", second, err)
	}
}

func TestExcerptMigrationMergesAbsentBooksAndPreservesLegacySaves(t *testing.T) {
	path, db := openAtVersion(t, 20)
	ctx := t.Context()
	mustExec(t, db, "INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'h'), (2, 'bob', 'h')")
	const span = `{"start":{"block":1,"offset":0},"end":{"block":1,"offset":4}}`
	mustExec(t, db, `INSERT INTO reading_excerpts (id, user_id, book_id, idempotency_key, href, text, text_range, created_at) VALUES
		(1, 1, ?, 'later', 'text/%61.xhtml?query=1', 'later', ?, 2000),
		(2, 1, ?, 'earliest', 'text/a.xhtml', 'keep', ?, 1000),
		(3, 1, ?, 'tie', '/text/dir/../a.xhtml#here', 'tie', ?, 1000),
		(4, 2, ?, 'tie', 'text/a.xhtml', 'other account', ?, 1000),
		(5, 1, ?, 'other-book', 'text/a.xhtml', 'other book', ?, 1000)`,
		shaOwn, span, shaOwn, span, shaOwn, span, shaOwn, span, shaShared, span)

	st, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for _, book := range []string{shaOwn, shaShared} {
		if _, err := st.AddBook(ctx, "ada", store.Book{ID: book, Title: "Book"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, check := range []struct {
		user, book, content string
		id                  int64
	}{
		{"ada", shaOwn, "keep", 2},
		{"bob", shaOwn, "other account", 4},
		{"ada", shaShared, "other book", 5},
	} {
		rows, err := st.ListReadingExcerpts(ctx, check.user, check.book)
		if err != nil || len(rows) != 1 || rows[0].ID != check.id || rows[0].Text != check.content ||
			rows[0].CreatedAt.UnixMilli() != 1000 {
			t.Fatalf("migrated %s/%s = %+v, err = %v", check.user, check.book, rows, err)
		}
	}

	legacyMigrationStartup(t, db, "00021")
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	legacy, err := dbq.New(db).InsertReadingExcerpt(ctx, dbq.InsertReadingExcerptParams{
		Username: "ada", BookID: shaOwn, IdempotencyKey: "previous-release", Href: "text/a.xhtml",
		Text: "keep", TextRange: span, CreatedAt: 3000,
	})
	if err != nil || legacy.ID <= 5 {
		t.Fatalf("previous-release insert = %+v, err = %v", legacy, err)
	}
}
